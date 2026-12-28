import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { BackgroundTaskSummary } from "@squared-of-pi/shared";
import { RunManager, type RunnableSession } from "../src/run-manager.js";
import { resolveSafeTaskCwd, TaskManager } from "../src/task-manager.js";

class MockWakeupSession implements RunnableSession {
  readonly sessionId: string;
  readonly model = { provider: "test", id: "mock" };
  readonly messages: unknown[] = [];
  readonly prompts: string[] = [];
  readonly followUps: string[] = [];
  private listeners = new Set<(e: AgentSessionEvent) => void>();
  private resolvePrompt: (() => void) | null = null;

  constructor(sessionId: string) {
    this.sessionId = sessionId;
  }

  subscribe(listener: (e: AgentSessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  prompt(text: string): Promise<void> {
    this.prompts.push(text);
    return new Promise<void>((resolve) => {
      this.resolvePrompt = resolve;
    });
  }

  async followUp(text: string): Promise<void> {
    this.followUps.push(text);
  }

  finish(): void {
    this.resolvePrompt?.();
    this.resolvePrompt = null;
  }

  async abort(): Promise<void> {
    this.finish();
  }
}

describe("TaskManager & Reactive Wakeup Mailbox", () => {
  it("runs a background command, writes log, transitions running -> completed, and fires onComplete", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-task-ok-"));
    const manager = new TaskManager({
      getLogRootDir: () => tmpRoot,
      onTaskUpdate: () => {},
    });

    try {
      let completedSummary: BackgroundTaskSummary | null = null;
      let completedTail = "";
      let resolveDone!: () => void;
      const donePromise = new Promise<void>((r) => {
        resolveDone = r;
      });

      const started = manager.startTask({
        sessionId: "sess-1",
        command: "echo hello-from-bg && exit 0",
        baseCwd: tmpRoot,
        label: "Echo test",
        onComplete: (summary, tail) => {
          completedSummary = summary;
          completedTail = tail;
          resolveDone();
        },
      });

      assert.equal(started.status, "running");
      assert.equal(started.label, "Echo test");

      await donePromise;

      const finalSummary = completedSummary as BackgroundTaskSummary | null;
      assert.ok(finalSummary);
      assert.equal(finalSummary.status, "completed");
      assert.equal(finalSummary.exitCode, 0);
      assert.match(completedTail, /hello-from-bg/);

      const logs = manager.getTaskLogs(started.id);
      assert.ok(logs);
      assert.equal(logs.status, "completed");
      assert.match(logs.content, /hello-from-bg/);
      assert.ok(logs.totalBytes > 0);
    } finally {
      manager.killAllTasks();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("marks a failing command as failed with exact exitCode", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-task-fail-"));
    const manager = new TaskManager({
      getLogRootDir: () => tmpRoot,
      onTaskUpdate: () => {},
    });

    try {
      let completedSummary: BackgroundTaskSummary | null = null;
      let resolveDone!: () => void;
      const donePromise = new Promise<void>((r) => {
        resolveDone = r;
      });

      manager.startTask({
        sessionId: "sess-2",
        command: "echo boom >&2 && exit 2",
        baseCwd: tmpRoot,
        onComplete: (summary) => {
          completedSummary = summary;
          resolveDone();
        },
      });

      await donePromise;

      const finalSummary = completedSummary as BackgroundTaskSummary | null;
      assert.ok(finalSummary);
      assert.equal(finalSummary.status, "failed");
      assert.equal(finalSummary.exitCode, 2);
    } finally {
      manager.killAllTasks();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("killTask terminates a long-running process group cleanly and does NOT fire onComplete", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-task-kill-"));
    const manager = new TaskManager({
      getLogRootDir: () => tmpRoot,
      onTaskUpdate: () => {},
    });

    try {
      let onCompleteFired = false;
      const started = manager.startTask({
        sessionId: "sess-3",
        command: "sleep 30",
        baseCwd: tmpRoot,
        onComplete: () => {
          onCompleteFired = true;
        },
      });

      assert.equal(started.status, "running");
      const killed = manager.killTask(started.id);
      assert.equal(killed, true);
      assert.equal(manager.getTask(started.id)?.status, "killed");

      // Wait briefly to confirm process exits and onComplete never fires
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(onCompleteFired, false);
      assert.equal(manager.getTask(started.id)?.status, "killed");
    } finally {
      manager.killAllTasks();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("runManager.notifySession wakes an idle session and queues followUp on an active session", async () => {
    const rm = new RunManager();
    const session = new MockWakeupSession("sess-wakeup");

    // 1. Idle session -> wakes up automatically via startRun()
    const res1 = await rm.notifySession(
      "sess-wakeup",
      "[Background Task Finished] build ok",
      async () => session,
    );
    assert.equal(res1, "woke");
    assert.equal(rm.isSessionRunning("sess-wakeup"), true);
    assert.deepEqual(session.prompts, ["[Background Task Finished] build ok"]);

    // 2. Active running session -> queues via session.followUp()
    const res2 = await rm.notifySession(
      "sess-wakeup",
      "[Background Task Finished] test ok",
      async () => session,
    );
    assert.equal(res2, "queued");
    assert.deepEqual(session.followUps, ["[Background Task Finished] test ok"]);

    session.finish();
    await rm.waitForRun("sess-wakeup");

    // 3. Missing session -> returns "skipped"
    const res3 = await rm.notifySession(
      "sess-missing",
      "hello",
      async () => null,
    );
    assert.equal(res3, "skipped");
  });

  it("rejects path traversal and escapes outside baseCwd", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-task-cwd-"));
    const childDir = path.join(tmpRoot, "sub");
    fs.mkdirSync(childDir, { recursive: true });

    try {
      assert.equal(
        resolveSafeTaskCwd(tmpRoot, "sub"),
        fs.realpathSync(childDir),
      );
      assert.throws(
        () => resolveSafeTaskCwd(childDir, ".."),
        /escapes workspace root/,
      );
      assert.throws(
        () => resolveSafeTaskCwd(childDir, "/tmp"),
        /escapes workspace root/,
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("markTaskAcknowledgedIfTerminal marks only terminal tasks as acknowledged", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-task-ack-"));
    const manager = new TaskManager({
      getLogRootDir: () => tmpRoot,
      onTaskUpdate: () => {},
    });

    try {
      let resolveDone!: () => void;
      const donePromise = new Promise<void>((r) => {
        resolveDone = r;
      });
      const started = manager.startTask({
        sessionId: "sess-ack",
        command: "echo ok",
        baseCwd: tmpRoot,
        onComplete: () => resolveDone(),
      });

      // While running, marking acknowledged is a no-op
      manager.markTaskAcknowledgedIfTerminal(started.id);
      assert.equal(manager.isTaskAcknowledged(started.id), false);

      await donePromise;
      // Once terminal, markTaskAcknowledgedIfTerminal sets acknowledged=true
      manager.markTaskAcknowledgedIfTerminal(started.id);
      assert.equal(manager.isTaskAcknowledged(started.id), true);
    } finally {
      manager.killAllTasks();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
