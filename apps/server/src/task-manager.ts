import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type {
  BackgroundTaskLogsResponse,
  BackgroundTaskStatus,
  BackgroundTaskSummary,
} from "@squared-of-pi/shared";
import { runManager } from "./run-manager.js";

const DEFAULT_TAIL_CHARS = 8000;
const MAX_TAIL_CHARS = 64_000;
const KILL_GRACE_MS = 3_000;

export interface StartBackgroundTaskOptions {
  sessionId: string;
  command: string;
  cwd?: string;
  baseCwd: string;
  isDaemon?: boolean;
  label?: string;
  onComplete?: (summary: BackgroundTaskSummary, tailLog: string) => void;
}

interface ManagedTask {
  summary: BackgroundTaskSummary;
  child: ChildProcess | null;
  logStream: fs.WriteStream | null;
  killTimer: ReturnType<typeof setTimeout> | null;
  settled: boolean;
  acknowledgedFinal: boolean;
  seq: number;
}

/**
 * Resolve `targetCwd` (relative to `baseCwd` or absolute) and strictly verify
 * via `fs.realpathSync` that it stays inside `baseCwd` (blocks `..` & symlink escapes).
 */
export function resolveSafeTaskCwd(baseCwd: string, targetCwd?: string): string {
  const realBase = fs.realpathSync(path.resolve(baseCwd));
  if (!targetCwd || !targetCwd.trim() || targetCwd.trim() === ".") {
    return realBase;
  }

  const candidate = path.isAbsolute(targetCwd)
    ? path.resolve(targetCwd)
    : path.resolve(realBase, targetCwd);

  if (!fs.existsSync(candidate)) {
    throw new Error(`Working directory does not exist: ${targetCwd}`);
  }

  const realTarget = fs.realpathSync(candidate);
  const isInside =
    realTarget === realBase || realTarget.startsWith(realBase + path.sep);
  if (!isInside) {
    throw new Error(
      `Working directory escapes workspace root: ${targetCwd}`,
    );
  }
  if (!fs.statSync(realTarget).isDirectory()) {
    throw new Error(`Working directory is not a directory: ${targetCwd}`);
  }
  return realTarget;
}

function readTailFromFile(
  filePath: string,
  tailChars: number,
): { content: string; totalBytes: number } {
  if (!fs.existsSync(filePath)) {
    return { content: "", totalBytes: 0 };
  }
  const stat = fs.statSync(filePath);
  const totalBytes = stat.size;
  if (totalBytes === 0) {
    return { content: "", totalBytes: 0 };
  }

  const safeTail = Math.max(1, Math.min(tailChars, MAX_TAIL_CHARS));
  // UTF-8 max 4 bytes/char; read bounded tail slice to avoid OOM on huge logs
  const readBytes = Math.min(totalBytes, Math.max(safeTail * 4, 32_768));
  const offset = totalBytes - readBytes;

  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(readBytes);
    const bytesRead = fs.readSync(fd, buf, 0, readBytes, offset);
    const decoded = buf.subarray(0, bytesRead).toString("utf8");
    const content =
      decoded.length > safeTail ? decoded.slice(decoded.length - safeTail) : decoded;
    return { content, totalBytes };
  } finally {
    fs.closeSync(fd);
  }
}

export class TaskManager {
  private readonly tasks = new Map<string, ManagedTask>();
  private seqCounter = 0;
  private getLogRootDir: () => string;
  private onTaskUpdate: (task: BackgroundTaskSummary) => void;

  constructor(options?: {
    getLogRootDir?: () => string;
    onTaskUpdate?: (task: BackgroundTaskSummary) => void;
  }) {
    this.getLogRootDir =
      options?.getLogRootDir ??
      (() => path.resolve(process.cwd(), ".pi-sessions"));
    this.onTaskUpdate =
      options?.onTaskUpdate ??
      ((task) => {
        runManager.emitGlobalEvent({ type: "task_update", task });
      });
  }

  configureLogRootDir(getter: () => string): void {
    this.getLogRootDir = getter;
  }

  startTask(options: StartBackgroundTaskOptions): BackgroundTaskSummary {
    const command = options.command.trim();
    if (!command) {
      throw new Error("command is required");
    }

    const resolvedCwd = resolveSafeTaskCwd(options.baseCwd, options.cwd);
    const id = `task-${Math.random().toString(36).slice(2, 10)}`;
    const logsDir = path.join(this.getLogRootDir(), "tasks");
    fs.mkdirSync(logsDir, { recursive: true });
    const logPath = path.join(logsDir, `${id}.log`);

    const logStream = fs.createWriteStream(logPath, { flags: "a" });
    logStream.on("error", () => {
      // Ignore write errors if log directory was cleaned up during tests
    });

    const summary: BackgroundTaskSummary = {
      id,
      sessionId: options.sessionId,
      ...(options.label?.trim() ? { label: options.label.trim() } : {}),
      command,
      cwd: resolvedCwd,
      isDaemon: Boolean(options.isDaemon),
      status: "running",
      exitCode: null,
      startedAt: new Date().toISOString(),
      logPath,
    };

    const child = spawn("bash", ["-lc", command], {
      cwd: resolvedCwd,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const managed: ManagedTask = {
      summary,
      child,
      logStream,
      killTimer: null,
      settled: false,
      acknowledgedFinal: false,
      seq: ++this.seqCounter,
    };

    this.tasks.set(id, managed);
    this.emitUpdate(summary);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (!logStream.destroyed) {
        logStream.write(chunk);
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (!logStream.destroyed) {
        logStream.write(chunk);
      }
    });

    const finalize = (code: number | null, spawnError?: Error) => {
      if (managed.settled) return;
      managed.settled = true;

      if (managed.killTimer !== null) {
        clearTimeout(managed.killTimer);
        managed.killTimer = null;
      }
      managed.child = null;

      if (spawnError && !logStream.destroyed) {
        logStream.write(`\n[spawn error] ${spawnError.message}\n`);
      }

      const wasKilled = managed.summary.status === "killed";
      const finishAfterFlush = () => {
        managed.logStream = null;
        if (!wasKilled) {
          managed.summary.status =
            !spawnError && code === 0 ? "completed" : "failed";
          managed.summary.exitCode = typeof code === "number" ? code : -1;
          managed.summary.finishedAt = new Date().toISOString();
          const snapshot = { ...managed.summary };
          this.emitUpdate(snapshot);

          if (options.onComplete && !managed.acknowledgedFinal) {
            const { content } = readTailFromFile(logPath, DEFAULT_TAIL_CHARS);
            try {
              options.onComplete(snapshot, content);
            } catch {
              // Never crash on completion hook error
            }
          }
        } else {
          managed.summary.exitCode = typeof code === "number" ? code : null;
          managed.summary.finishedAt =
            managed.summary.finishedAt ?? new Date().toISOString();
          this.emitUpdate({ ...managed.summary });
        }
      };

      if (!logStream.destroyed) {
        logStream.end(finishAfterFlush);
      } else {
        finishAfterFlush();
      }
    };

    child.on("error", (err) => {
      finalize(-1, err);
    });
    child.on("close", (code) => {
      finalize(code);
    });

    return { ...summary };
  }

  getTask(taskId: string): BackgroundTaskSummary | null {
    const managed = this.tasks.get(taskId);
    return managed ? { ...managed.summary } : null;
  }

  markTaskAcknowledgedIfTerminal(taskId: string): void {
    const managed = this.tasks.get(taskId);
    if (managed && managed.summary.status !== "running") {
      managed.acknowledgedFinal = true;
    }
  }

  isTaskAcknowledged(taskId: string): boolean {
    return Boolean(this.tasks.get(taskId)?.acknowledgedFinal);
  }

  listTasks(sessionId?: string): BackgroundTaskSummary[] {
    const list: ManagedTask[] = [];
    for (const managed of this.tasks.values()) {
      if (sessionId && managed.summary.sessionId !== sessionId) continue;
      list.push(managed);
    }
    list.sort((a, b) => {
      const timeCmp = b.summary.startedAt.localeCompare(a.summary.startedAt);
      if (timeCmp !== 0) return timeCmp;
      return b.seq - a.seq;
    });
    return list.map((m) => ({ ...m.summary }));
  }

  getTaskLogs(
    taskId: string,
    tailChars = DEFAULT_TAIL_CHARS,
  ): BackgroundTaskLogsResponse | null {
    const managed = this.tasks.get(taskId);
    if (!managed) return null;
    const { content, totalBytes } = readTailFromFile(
      managed.summary.logPath,
      tailChars,
    );
    return {
      taskId: managed.summary.id,
      status: managed.summary.status,
      content,
      totalBytes,
    };
  }

  killTask(taskId: string): boolean {
    const managed = this.tasks.get(taskId);
    if (!managed || managed.summary.status !== "running") {
      return false;
    }

    managed.summary.status = "killed";
    managed.summary.finishedAt = new Date().toISOString();
    this.emitUpdate({ ...managed.summary });

    const child = managed.child;
    const pid = child?.pid;

    if (pid) {
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        try {
          child?.kill("SIGTERM");
        } catch {
          // Process may have already exited
        }
      }

      managed.killTimer = setTimeout(() => {
        managed.killTimer = null;
        if (!managed.settled && pid) {
          try {
            process.kill(-pid, "SIGKILL");
          } catch {
            try {
              child?.kill("SIGKILL");
            } catch {
              // Already gone
            }
          }
        }
      }, KILL_GRACE_MS);
      managed.killTimer.unref?.();
    } else if (child) {
      try {
        child.kill("SIGTERM");
      } catch {
        // Already gone
      }
    }

    return true;
  }

  killSessionTasks(sessionId: string): number {
    let killed = 0;
    for (const managed of this.tasks.values()) {
      if (
        managed.summary.sessionId === sessionId &&
        managed.summary.status === "running"
      ) {
        if (this.killTask(managed.summary.id)) {
          killed += 1;
        }
      }
    }
    return killed;
  }

  killAllTasks(): number {
    let killed = 0;
    for (const managed of this.tasks.values()) {
      if (managed.summary.status === "running") {
        if (this.killTask(managed.summary.id)) {
          killed += 1;
        }
      }
    }
    return killed;
  }

  private emitUpdate(task: BackgroundTaskSummary): void {
    try {
      this.onTaskUpdate(task);
    } catch {
      // Never crash task lifecycle on listener error
    }
  }
}

export const taskManager = new TaskManager();
