import fs from "node:fs";
import path from "node:path";
import type {
  StartSwarmRequest,
  SubagentRole,
  SwarmApprovalRequest,
  SwarmBoardMessage,
  SwarmDetail,
  SwarmMemberSummary,
  SwarmStageState,
  SwarmStageStatus,
  SwarmStatus,
  SwarmSummary,
} from "@squared-of-pi/shared";
import {
  type RunnableSession,
  runManager,
  type StartRunOptions,
} from "../run-manager.js";
import {
  DEFAULT_SUBAGENT_MAX_TURNS,
  isValidSubagentRole,
  MAX_SUBAGENT_MAX_TURNS,
} from "../subagent-manager.js";
import { taskManager } from "../task-manager.js";
import { loadWorkflowPlugin } from "./workflow-loader.js";

export const SWARM_CUSTOM_ENTRY_TYPE = "squared_of_pi:swarm";
export const ORCHESTRATOR_MAX_TURNS = 80;
const RESERVED_WORKER_NAMES = new Set([
  "coordinator",
  "orchestrator",
  "all",
  "user",
  "system",
]);
const WORKER_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,23}$/;

export interface SwarmSessionContext {
  swarmId: string;
  memberName: string;
  role: "orchestrator" | SubagentRole;
  workflowId: string;
  workflowInstructions?: string;
  workflowRolePrompt?: string;
}

export interface SwarmMemberLookup {
  swarmId: string;
  memberName: string;
  role: "orchestrator" | SubagentRole;
  swarmTitle: string;
  workflowId: string;
  parentSessionId?: string;
}

interface PersistedSwarmMember {
  name: string;
  role: "orchestrator" | SubagentRole;
  sessionId: string;
  model: string | null;
  killed: boolean;
}

interface PersistedSwarmState {
  id: string;
  title: string;
  workflowId: string;
  parentSessionId?: string;
  status: SwarmStatus;
  autoApprove: boolean;
  projects: string[];
  spec: string;
  stages: SwarmStageState[];
  members: PersistedSwarmMember[];
  pendingApproval?: SwarmApprovalRequest;
  finalSummary?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

interface SwarmRecord {
  state: PersistedSwarmState;
  messages: SwarmBoardMessage[];
}

export interface AddSwarmWorkerParams {
  name: string;
  role: SubagentRole;
  brief: string;
  projects?: string[];
  model?: string;
  maxTurns?: number;
}

export interface SwarmManagerHooks {
  getSwarmsRootDir: () => string;
  getActiveWorkspaceProjects: () => string[];
  getSessionProjects: (sessionId: string) => string[];
  getSession: (sessionId: string) => Promise<RunnableSession | null>;
  deleteSession: (sessionId: string) => Promise<boolean>;
  createSwarmMemberSession: (options: {
    context: SwarmSessionContext;
    projects: string[];
    model?: { provider: string; modelId: string };
    parentSessionId?: string;
  }) => Promise<RunnableSession>;
  notifySession?: (
    sessionId: string,
    notificationText: string,
    resolveSession: () => Promise<RunnableSession | null>,
    options?: StartRunOptions,
  ) => Promise<"woke" | "queued" | "skipped">;
  startMemberRun?: (
    session: RunnableSession,
    prompt: string,
    options?: StartRunOptions,
  ) => string;
  abortMemberRun?: (sessionId: string) => Promise<boolean>;
  getMemberRunSummary?: (
    sessionId: string,
  ) => ReturnType<typeof runManager.getRunSummary>;
  emitGlobalSwarmUpdate?: (swarm: SwarmSummary) => void;
}

function computeCommonAncestor(dirs: readonly string[]): string {
  const resolved = dirs.map((d) => path.resolve(d));
  if (resolved.length === 0) return path.sep;
  if (resolved.length === 1) return resolved[0]!;
  const splitAll = resolved.map((d) => d.split(path.sep));
  const minLen = Math.min(...splitAll.map((parts) => parts.length));
  const common: string[] = [];
  for (let i = 0; i < minLen; i++) {
    const seg = splitAll[0]![i];
    if (splitAll.every((parts) => parts[i] === seg)) {
      common.push(seg!);
    } else {
      break;
    }
  }
  const joined = common.join(path.sep);
  return joined || path.sep;
}

function assertExistingDirectory(
  resolvedPath: string,
  rawInput: string,
  baseProjects: readonly string[],
): string {
  if (
    !fs.existsSync(resolvedPath) ||
    !fs.statSync(resolvedPath).isDirectory()
  ) {
    const available =
      baseProjects.length > 0 ? baseProjects.join(", ") : "(none)";
    throw new Error(
      `Invalid project path "${rawInput}" (resolved to "${resolvedPath}", directory does not exist). Available workspace projects: ${available}`,
    );
  }
  return resolvedPath;
}

/**
 * Resolve & validate requested Swarm project paths against `baseProjects`
 * (NEVER falling back to `apps/server`'s `process.cwd()`).
 */
export function resolveSwarmProjects(
  requested: string[] | undefined,
  baseProjects: readonly string[],
): string[] {
  const normalizedBase = Array.from(
    new Set(
      baseProjects
        .filter((p) => typeof p === "string" && p.trim().length > 0)
        .map((p) => path.resolve(p.trim())),
    ),
  );

  const cleanedReq = (requested ?? [])
    .map((r) => (typeof r === "string" ? r.trim() : ""))
    .filter((r) => r.length > 0);

  if (cleanedReq.length === 0) {
    if (normalizedBase.length === 0) {
      throw new Error("No valid workspace projects available for Swarm");
    }
    return normalizedBase.map((p) =>
      assertExistingDirectory(p, p, normalizedBase),
    );
  }

  const workspaceRoot =
    normalizedBase.length > 1
      ? computeCommonAncestor(normalizedBase)
      : normalizedBase.length === 1
        ? normalizedBase[0]!
        : null;

  const out: string[] = [];
  const seen = new Set<string>();

  for (const raw of cleanedReq) {
    let resolved: string | null = null;

    if (path.isAbsolute(raw)) {
      resolved = path.resolve(raw);
    } else {
      const normRel = raw
        .replaceAll("\\", "/")
        .replace(/^\.\//, "")
        .replace(/\/+$/, "");

      // 1) Exact basename or trailing path segment match against baseProjects (case-sensitive first)
      const exactMatch = normalizedBase.find((bp) => {
        const bpUnix = bp.split(path.sep).join("/");
        return (
          path.basename(bp) === normRel || bpUnix.endsWith(`/${normRel}`)
        );
      });
      if (exactMatch) {
        resolved = exactMatch;
      } else {
        // Case-insensitive fallback against baseProjects
        const lowerRel = normRel.toLowerCase();
        const ciMatch = normalizedBase.find((bp) => {
          const bpUnix = bp.split(path.sep).join("/").toLowerCase();
          return (
            path.basename(bp).toLowerCase() === lowerRel ||
            bpUnix.endsWith(`/${lowerRel}`)
          );
        });
        if (ciMatch) {
          resolved = ciMatch;
        } else if (workspaceRoot) {
          // 2) Resolve relative to workspace common ancestor (NEVER process.cwd())
          const candidateInRoot = path.resolve(workspaceRoot, normRel);
          if (
            fs.existsSync(candidateInRoot) &&
            fs.statSync(candidateInRoot).isDirectory()
          ) {
            resolved = candidateInRoot;
          } else {
            // Also check parent of single-project root (e.g. "saas/Trading" or sibling)
            const candidateInParent = path.resolve(
              path.dirname(workspaceRoot),
              normRel,
            );
            if (
              fs.existsSync(candidateInParent) &&
              fs.statSync(candidateInParent).isDirectory() &&
              normalizedBase.some(
                (bp) =>
                  candidateInParent === bp ||
                  candidateInParent.startsWith(bp + path.sep),
              )
            ) {
              resolved = candidateInParent;
            } else {
              resolved = candidateInRoot;
            }
          }
        }
      }
    }

    if (!resolved) {
      const available =
        normalizedBase.length > 0 ? normalizedBase.join(", ") : "(none)";
      throw new Error(
        `Cannot resolve relative project path "${raw}" without a base workspace. Available workspace projects: ${available}`,
      );
    }

    const validated = assertExistingDirectory(resolved, raw, normalizedBase);
    if (!seen.has(validated)) {
      seen.add(validated);
      out.push(validated);
    }
  }

  return out;
}

export function extractSwarmMetadataFromEntries(
  entries: ReadonlyArray<unknown>,
): {
  swarmId: string;
  memberName: string;
  role: "orchestrator" | SubagentRole;
  workflowId: string;
} | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const raw = entries[i] as Record<string, unknown> | undefined;
    if (
      raw &&
      raw.type === "custom" &&
      raw.customType === SWARM_CUSTOM_ENTRY_TYPE &&
      raw.data &&
      typeof raw.data === "object"
    ) {
      const d = raw.data as Record<string, unknown>;
      const role = d.role;
      if (
        typeof d.swarmId === "string" &&
        d.swarmId.trim() &&
        typeof d.memberName === "string" &&
        d.memberName.trim() &&
        (role === "orchestrator" || isValidSubagentRole(role))
      ) {
        return {
          swarmId: d.swarmId.trim(),
          memberName: d.memberName.trim(),
          role,
          workflowId:
            typeof d.workflowId === "string" && d.workflowId.trim()
              ? d.workflowId.trim()
              : "generic",
        };
      }
    }
  }
  return null;
}

/**
 * Extract unique lowercase `@name` mentions from board text.
 * - Strips fenced code blocks and inline code spans so annotations (`@Description`, `@Test`)
 *   and scoped packages inside code are never treated as mentions.
 * - Rejects npm scoped packages (`@scope/pkg`) via negative lookahead `(?![/])`.
 * - If `validTargets` is provided, keeps only tokens present in `validTargets`.
 */
export function parseBoardMentions(
  text: string,
  validTargets?: ReadonlySet<string>,
): string[] {
  const stripped = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]+`/g, " ");
  const seen = new Set<string>();
  const re = /(?:^|[\s([{"'`:;,])@([a-z0-9][a-z0-9_-]{0,23})(?![/\w-])/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(stripped)) !== null) {
    const token = match[1]?.toLowerCase();
    if (!token) continue;
    if (validTargets && !validTargets.has(token)) continue;
    seen.add(token);
  }
  return Array.from(seen);
}

function parseOptionalModelSpec(
  spec?: string,
): { provider: string; modelId: string } | undefined {
  const trimmed = spec?.trim();
  if (!trimmed) return undefined;
  const slashIdx = trimmed.indexOf("/");
  if (slashIdx <= 0 || slashIdx === trimmed.length - 1) {
    throw new Error(
      `Invalid model format "${spec}". Expected "provider/modelId".`,
    );
  }
  return {
    provider: trimmed.slice(0, slashIdx).trim(),
    modelId: trimmed.slice(slashIdx + 1).trim(),
  };
}

function clampTurns(
  value?: number,
  fallback = DEFAULT_SUBAGENT_MAX_TURNS,
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(Math.floor(value), MAX_SUBAGENT_MAX_TURNS));
}

export class SwarmManager {
  private readonly swarms = new Map<string, SwarmRecord>();
  private hooks: SwarmManagerHooks | null = null;

  configureHooks(hooks: SwarmManagerHooks): void {
    this.hooks = hooks;
    this.loadPersistedSwarms();
  }

  private requireHooks(): SwarmManagerHooks {
    if (!this.hooks) {
      throw new Error("SwarmManager hooks not configured");
    }
    return this.hooks;
  }

  private getSwarmDir(swarmId: string): string {
    return path.join(this.requireHooks().getSwarmsRootDir(), swarmId);
  }

  private loadPersistedSwarms(): void {
    this.swarms.clear();
    const rootDir = this.requireHooks().getSwarmsRootDir();
    if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
      return;
    }

    for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(rootDir, entry.name);
      const statePath = path.join(dir, "state.json");
      const boardPath = path.join(dir, "board.jsonl");
      if (!fs.existsSync(statePath)) continue;

      try {
        const state = JSON.parse(
          fs.readFileSync(statePath, "utf8"),
        ) as PersistedSwarmState;
        if (!state || typeof state.id !== "string") continue;

        const messages: SwarmBoardMessage[] = [];
        if (fs.existsSync(boardPath)) {
          const lines = fs
            .readFileSync(boardPath, "utf8")
            .split("\n")
            .filter((l) => l.trim().length > 0);
          for (const line of lines) {
            try {
              const parsed = JSON.parse(line) as SwarmBoardMessage;
              if (parsed && typeof parsed.seq === "number") {
                messages.push(parsed);
              }
            } catch {
              // Skip malformed board line
            }
          }
        }

        const record: SwarmRecord = { state, messages };

        // Startup orphan recovery: any persisted "running" swarm has no live
        // in-memory runs after restart -> mark "failed" cleanly so user can Resume.
        // Keep "waiting_approval" intact so pending approvals survive restarts.
        if (state.status === "running") {
          state.status = "failed";
          state.error =
            "服务重启或成员运行已中断，未正常完成（可点击「继续」恢复）";
          state.updatedAt = new Date().toISOString();
          this.saveState(record);
        }

        this.swarms.set(state.id, record);
      } catch {
        // Skip corrupt swarm directory
      }
    }
  }

  private saveState(record: SwarmRecord): void {
    const dir = this.getSwarmDir(record.state.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "state.json"),
      `${JSON.stringify(record.state, null, 2)}\n`,
      "utf8",
    );
  }

  private appendBoardMessageToDisk(
    swarmId: string,
    message: SwarmBoardMessage,
  ): void {
    const dir = this.getSwarmDir(swarmId);
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(
      path.join(dir, "board.jsonl"),
      `${JSON.stringify(message)}\n`,
      "utf8",
    );
  }

  private getRecordOrThrow(swarmId: string): SwarmRecord {
    const record = this.swarms.get(swarmId);
    if (!record) {
      throw new Error(`Swarm not found: ${swarmId}`);
    }
    return record;
  }

  private emitUpdate(record: SwarmRecord): void {
    const summary = this.toSummary(record);
    const hooks = this.hooks;
    if (hooks?.emitGlobalSwarmUpdate) {
      hooks.emitGlobalSwarmUpdate(summary);
    } else {
      runManager.emitGlobalEvent({ type: "swarm_update", swarm: summary });
    }
  }

  private toMemberSummary(m: PersistedSwarmMember): SwarmMemberSummary {
    const getSummary =
      this.hooks?.getMemberRunSummary ??
      ((sid: string) => runManager.getRunSummary(sid));
    const runState = m.killed ? undefined : getSummary(m.sessionId);
    return {
      name: m.name,
      role: m.role,
      sessionId: m.sessionId,
      model: m.model,
      status: m.killed ? "killed" : (runState?.status ?? "idle"),
      ...(runState?.phase ? { phase: runState.phase } : {}),
      ...(runState?.detail ? { detail: runState.detail } : {}),
    };
  }

  private toSummary(record: SwarmRecord): SwarmSummary {
    const { state, messages } = record;
    const activeStage =
      state.stages.find((s) => s.status === "in_progress") ??
      state.stages.find((s) => s.status === "failed") ??
      [...state.stages].reverse().find((s) => s.status === "done");

    return {
      id: state.id,
      title: state.title,
      workflowId: state.workflowId,
      ...(state.parentSessionId
        ? { parentSessionId: state.parentSessionId }
        : {}),
      status: state.status,
      autoApprove: state.autoApprove,
      projects: [...state.projects],
      memberCount: state.members.filter((m) => !m.killed).length,
      messageCount: messages.length,
      ...(activeStage ? { currentStage: activeStage.id } : {}),
      ...(state.pendingApproval
        ? { pendingApproval: { ...state.pendingApproval } }
        : {}),
      ...(state.error ? { error: state.error } : {}),
      createdAt: state.createdAt,
      updatedAt: state.updatedAt,
    };
  }

  private getCurrentBoardSeq(record: SwarmRecord): number {
    return record.messages.length > 0
      ? record.messages[record.messages.length - 1]!.seq
      : 0;
  }

  private buildMemberRunOptions(
    swarmId: string,
    memberName: string,
    maxTurns: number,
    baselineSeq: number,
  ): StartRunOptions {
    return {
      maxTurns,
      onFinished: (result) => {
        const record = this.swarms.get(swarmId);
        if (!record || record.state.status !== "running") return;

        if (memberName !== "orchestrator") {
          const member = record.state.members.find(
            (m) => m.name === memberName,
          );
          // Bug 1A: never post [worker_stopped] after killWorker()
          if (!member || member.killed) {
            return;
          }

          const abnormal =
            result.maxTurnsReached ||
            result.status === "error" ||
            (result.status === "aborted" && !result.manualAbort);

          // Bug 1B: worker legitimately ended its turn waiting on its background task
          const hasRunningBgTask = taskManager
            .listTasks(result.sessionId)
            .some((t) => t.status === "running");
          if (!abnormal && hasRunningBgTask) {
            return;
          }

          const postedSinceBaseline = record.messages.some(
            (m) => m.seq > baselineSeq && m.from === memberName,
          );

          if (abnormal || !postedSinceBaseline) {
            const reason =
              result.error ||
              (result.status === "done"
                ? "exited without posting to board"
                : `stopped (${result.status})`);
            // Bug 1C: no `@` before memberName + skipNotify so stopped worker never self-resurrects
            void this.postMessage(
              swarmId,
              "system",
              `@orchestrator [worker_stopped] Worker ${memberName} ended (status=${result.status}, reason=${reason}).`,
              { skipNotify: [memberName] },
            ).catch(() => {});
          }
          return;
        }

        // Orchestrator finished while swarm is still "running"
        const getSummary =
          this.hooks?.getMemberRunSummary ??
          ((sid: string) => runManager.getRunSummary(sid));
        const anyWorkerRunning = record.state.members.some(
          (m) =>
            m.name !== "orchestrator" &&
            !m.killed &&
            getSummary(m.sessionId)?.status === "running",
        );
        const anyBgTaskRunning = record.state.members.some(
          (m) =>
            !m.killed &&
            taskManager
              .listTasks(m.sessionId)
              .some((t) => t.status === "running"),
        );

        const abnormal =
          result.maxTurnsReached ||
          result.status === "error" ||
          (result.status === "aborted" && !result.manualAbort);
        const silentExit =
          result.status === "done" && !anyWorkerRunning && !anyBgTaskRunning;

        if (abnormal || silentExit) {
          const errorMsg =
            result.error ||
            (result.status === "done"
              ? "Orchestrator exited without calling swarm_complete"
              : `Orchestrator stopped (${result.status})`);

          record.state.status = "failed";
          record.state.error = errorMsg;
          record.state.updatedAt = new Date().toISOString();
          this.saveState(record);
          this.emitUpdate(record);

          void this.postMessage(
            swarmId,
            "system",
            `[swarm_failed] ${errorMsg}`,
            { skipNotify: ["orchestrator"] },
          ).catch(() => {});

          if (record.state.parentSessionId && this.hooks) {
            const parentId = record.state.parentSessionId;
            const hooks = this.hooks;
            const notify =
              hooks.notifySession ??
              ((sid, notice, resolve, opts) =>
                runManager.notifySession(sid, notice, resolve, opts));
            const parentNotice = [
              `[Swarm Failed] ${record.state.title} (id=${swarmId}, workflow=${record.state.workflowId})`,
              `Reason: ${errorMsg}`,
              "The Swarm stopped before completion. You can inspect the Swarm board or click Resume in the Swarm panel.",
            ].join("\n\n");
            void notify(parentId, parentNotice, () =>
              hooks.getSession(parentId),
            ).catch(() => {});
          }
        }
      },
    };
  }

  isSessionKilled(sessionId: string): boolean {
    for (const record of this.swarms.values()) {
      const member = record.state.members.find(
        (m) => m.sessionId === sessionId,
      );
      if (member?.killed) return true;
    }
    return false;
  }

  getMemberMetadataBySessionId(
    sessionId: string,
  ): SwarmMemberLookup | undefined {
    for (const record of this.swarms.values()) {
      const member = record.state.members.find(
        (m) => m.sessionId === sessionId,
      );
      if (member) {
        return {
          swarmId: record.state.id,
          memberName: member.name,
          role: member.role,
          swarmTitle: record.state.title,
          workflowId: record.state.workflowId,
          ...(record.state.parentSessionId
            ? { parentSessionId: record.state.parentSessionId }
            : {}),
        };
      }
    }
    return undefined;
  }

  listSwarms(): SwarmSummary[] {
    return Array.from(this.swarms.values())
      .map((r) => this.toSummary(r))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getSwarmDetail(swarmId: string): SwarmDetail | null {
    const record = this.swarms.get(swarmId);
    if (!record) return null;
    return {
      swarm: this.toSummary(record),
      stages: record.state.stages.map((s) => ({ ...s })),
      members: record.state.members.map((m) => this.toMemberSummary(m)),
      messages: record.messages.map((m) => ({
        ...m,
        mentions: [...m.mentions],
      })),
      spec: record.state.spec,
      ...(record.state.finalSummary
        ? { finalSummary: record.state.finalSummary }
        : {}),
    };
  }

  readBoard(
    swarmId: string,
    options?: { since?: number; limit?: number },
  ): SwarmBoardMessage[] {
    const record = this.getRecordOrThrow(swarmId);
    const limit = Math.max(1, Math.min(options?.limit ?? 30, 200));
    if (options?.since !== undefined) {
      return record.messages
        .filter((m) => m.seq > options.since!)
        .slice(0, limit);
    }
    return record.messages.slice(-limit);
  }

  async startSwarm(req: StartSwarmRequest): Promise<SwarmDetail> {
    const hooks = this.requireHooks();
    const title = req.title.trim();
    const spec = req.spec.trim();
    if (!title) throw new Error("title is required");
    if (!spec) throw new Error("spec is required");

    const plugin = loadWorkflowPlugin(req.workflowId);
    if (!plugin) {
      throw new Error(`Unknown workflow plugin: ${req.workflowId}`);
    }

    const baseProjects = req.parentSessionId
      ? hooks.getSessionProjects(req.parentSessionId)
      : hooks.getActiveWorkspaceProjects();
    const resolvedProjects = resolveSwarmProjects(req.projects, baseProjects);

    const now = new Date().toISOString();
    const swarmId = `swarm-${Math.random().toString(36).slice(2, 10)}`;
    const stages: SwarmStageState[] = plugin.summary.stages.map((s) => ({
      id: s.id,
      label: s.label,
      status: "pending",
    }));

    const record: SwarmRecord = {
      state: {
        id: swarmId,
        title,
        workflowId: plugin.summary.id,
        ...(req.parentSessionId ? { parentSessionId: req.parentSessionId } : {}),
        status: "running",
        autoApprove: Boolean(req.autoApprove),
        projects: resolvedProjects,
        spec,
        stages,
        members: [],
        createdAt: now,
        updatedAt: now,
      },
      messages: [],
    };

    this.swarms.set(swarmId, record);
    this.saveState(record);

    // Post #1 spec message on board
    const specMsg: SwarmBoardMessage = {
      seq: 1,
      from: "user",
      text: `[Spec] ${title}\n\n${spec}`,
      mentions: ["orchestrator"],
      timestamp: now,
    };
    record.messages.push(specMsg);
    this.appendBoardMessageToDisk(swarmId, specMsg);

    const modelSpec = parseOptionalModelSpec(req.model);
    const orchestratorSession = await hooks.createSwarmMemberSession({
      context: {
        swarmId,
        memberName: "orchestrator",
        role: "orchestrator",
        workflowId: plugin.summary.id,
        workflowInstructions: plugin.instructions,
        ...(plugin.rolePrompts.orchestrator
          ? { workflowRolePrompt: plugin.rolePrompts.orchestrator }
          : {}),
      },
      projects: record.state.projects,
      model: modelSpec,
      parentSessionId: req.parentSessionId,
    });

    record.state.members.push({
      name: "orchestrator",
      role: "orchestrator",
      sessionId: orchestratorSession.sessionId,
      model: orchestratorSession.model
        ? `${orchestratorSession.model.provider}/${orchestratorSession.model.id}`
        : null,
      killed: false,
    });
    record.state.updatedAt = new Date().toISOString();
    this.saveState(record);
    this.emitUpdate(record);

    const initialPrompt = [
      `You are the orchestrator for Swarm "${title}" (swarmId=${swarmId}, workflow=${plugin.summary.id}, autoApprove=${record.state.autoApprove}).`,
      `Spec (Board #1):\n${spec}`,
      "Begin executing the workflow now. Use `swarm_update_stage`, `swarm_add_worker`, `swarm_post_message`, `swarm_request_approval`, and `swarm_complete`.",
    ].join("\n\n");

    const startMemberRun =
      hooks.startMemberRun ?? ((s, p, o) => runManager.startRun(s, p, o));
    startMemberRun(
      orchestratorSession,
      initialPrompt,
      this.buildMemberRunOptions(
        swarmId,
        "orchestrator",
        ORCHESTRATOR_MAX_TURNS,
        specMsg.seq,
      ),
    );

    return this.getSwarmDetail(swarmId)!;
  }

  async addWorker(
    swarmId: string,
    params: AddSwarmWorkerParams,
  ): Promise<SwarmMemberSummary> {
    const hooks = this.requireHooks();
    const record = this.getRecordOrThrow(swarmId);

    if (
      record.state.status === "completed" ||
      record.state.status === "cancelled"
    ) {
      throw new Error(`Swarm ${swarmId} is already ${record.state.status}`);
    }

    const name = params.name.trim().toLowerCase();
    if (!WORKER_NAME_RE.test(name) || RESERVED_WORKER_NAMES.has(name)) {
      throw new Error(
        `Invalid worker name "${params.name}". Must be lowercase alphanumeric/hyphen/underscore (1-24 chars) and not reserved.`,
      );
    }
    if (record.state.members.some((m) => m.name === name && !m.killed)) {
      throw new Error(`Worker "${name}" already exists in swarm ${swarmId}`);
    }
    if (!isValidSubagentRole(params.role)) {
      throw new Error(
        `Invalid worker role "${String(params.role)}". Must be coder, verifier, or research.`,
      );
    }
    const brief = params.brief.trim();
    if (!brief) throw new Error("brief is required");

    const projects = resolveSwarmProjects(
      params.projects,
      record.state.projects,
    );

    const plugin = loadWorkflowPlugin(record.state.workflowId);
    const workflowRolePrompt = plugin?.rolePrompts[params.role];

    const workerSession = await hooks.createSwarmMemberSession({
      context: {
        swarmId,
        memberName: name,
        role: params.role,
        workflowId: record.state.workflowId,
        ...(workflowRolePrompt ? { workflowRolePrompt } : {}),
      },
      projects,
      model: parseOptionalModelSpec(params.model),
    });

    const member: PersistedSwarmMember = {
      name,
      role: params.role,
      sessionId: workerSession.sessionId,
      model: workerSession.model
        ? `${workerSession.model.provider}/${workerSession.model.id}`
        : null,
      killed: false,
    };
    record.state.members.push(member);
    record.state.updatedAt = new Date().toISOString();
    this.saveState(record);

    // Post assignment on board (skip duplicate wakeup for the newly started worker)
    const msg = await this.postMessage(
      swarmId,
      "orchestrator",
      `@${name} ${brief}`,
      { skipNotify: [name] },
    );

    const workerPrompt = [
      `You are Swarm worker "@${name}" (role=${params.role}) in Swarm "${record.state.title}" (swarmId=${swarmId}).`,
      `Assignment (Board #${msg.seq}):\n${brief}`,
      "Use `swarm_post_message` with `@orchestrator` (or a peer's `@name`) to report your results or hand off work. Use `swarm_read_board` to read earlier board context if needed.",
    ].join("\n\n");

    const maxTurns = clampTurns(params.maxTurns, DEFAULT_SUBAGENT_MAX_TURNS);
    const startMemberRun =
      hooks.startMemberRun ?? ((s, p, o) => runManager.startRun(s, p, o));
    startMemberRun(
      workerSession,
      workerPrompt,
      this.buildMemberRunOptions(swarmId, name, maxTurns, msg.seq),
    );

    this.emitUpdate(record);
    return this.toMemberSummary(member);
  }

  async postMessage(
    swarmId: string,
    from: string,
    text: string,
    options?: { skipNotify?: readonly string[] },
  ): Promise<SwarmBoardMessage> {
    const hooks = this.requireHooks();
    const record = this.getRecordOrThrow(swarmId);
    const cleanText = text.trim();
    if (!cleanText) throw new Error("text is required");

    const cleanFrom = from.trim().toLowerCase() || "user";
    const validTargets = new Set<string>([
      "all",
      "user",
      "orchestrator",
      ...record.state.members.map((m) => m.name),
    ]);
    const mentions = parseBoardMentions(cleanText, validTargets);
    const seq = this.getCurrentBoardSeq(record) + 1;
    const timestamp = new Date().toISOString();

    const message: SwarmBoardMessage = {
      seq,
      from: cleanFrom,
      text: cleanText,
      mentions,
      timestamp,
    };

    record.messages.push(message);
    record.state.updatedAt = timestamp;
    this.appendBoardMessageToDisk(swarmId, message);
    this.saveState(record);
    this.emitUpdate(record);

    // Wake mentioned active members (never wake sender, killed members, or skipNotify)
    const skipSet = new Set(
      (options?.skipNotify ?? []).map((n) => n.toLowerCase()),
    );
    const wakeAll = mentions.includes("all");
    const mentionSet = new Set(mentions);

    const targets = record.state.members.filter((m) => {
      if (m.killed) return false;
      if (m.name === cleanFrom) return false;
      if (skipSet.has(m.name)) return false;
      return wakeAll || mentionSet.has(m.name);
    });

    const notify =
      hooks.notifySession ??
      ((sid, notice, resolve, opts) =>
        runManager.notifySession(sid, notice, resolve, opts));

    for (const target of targets) {
      const notice = [
        `[Swarm Board #${message.seq}] from @${cleanFrom}:`,
        cleanText,
        `Reply via \`swarm_post_message\` mentioning @${cleanFrom} (or the next peer) when done.`,
      ].join("\n");
      const maxTurns =
        target.name === "orchestrator"
          ? ORCHESTRATOR_MAX_TURNS
          : DEFAULT_SUBAGENT_MAX_TURNS;
      const runOpts = this.buildMemberRunOptions(
        swarmId,
        target.name,
        maxTurns,
        message.seq,
      );
      void notify(
        target.sessionId,
        notice,
        () => hooks.getSession(target.sessionId),
        runOpts,
      ).catch((err) => {
        console.error(
          `[swarm-wakeup] failed to notify @${target.name} (${target.sessionId}):`,
          err,
        );
      });
    }

    return message;
  }

  async resumeSwarm(swarmId: string, message?: string): Promise<SwarmDetail> {
    const record = this.getRecordOrThrow(swarmId);
    if (
      record.state.status !== "failed" &&
      record.state.status !== "cancelled"
    ) {
      throw new Error(
        `Swarm ${swarmId} cannot be resumed from status "${record.state.status}"`,
      );
    }

    const orchestrator = record.state.members.find(
      (m) => m.name === "orchestrator" && !m.killed,
    );
    if (!orchestrator) {
      throw new Error(`Swarm ${swarmId} has no active orchestrator to resume`);
    }

    record.state.status = "running";
    record.state.error = undefined;
    record.state.updatedAt = new Date().toISOString();
    this.saveState(record);
    this.emitUpdate(record);

    const promptText =
      message?.trim() ||
      "请继续推进此蜂群任务：先查看消息板与当前工作区状态，再继续未完成阶段。";
    await this.postMessage(swarmId, "user", `@orchestrator ${promptText}`);

    return this.getSwarmDetail(swarmId)!;
  }

  updateStage(
    swarmId: string,
    stageId: string,
    status: SwarmStageStatus,
    note?: string,
  ): SwarmStageState {
    const record = this.getRecordOrThrow(swarmId);
    const cleanId = stageId.trim();
    let stage = record.state.stages.find((s) => s.id === cleanId);
    const now = new Date().toISOString();

    if (!stage) {
      stage = { id: cleanId, label: cleanId, status };
      record.state.stages.push(stage);
    } else {
      stage.status = status;
    }
    if (note !== undefined) {
      stage.note = note.trim() || undefined;
    }
    stage.updatedAt = now;
    record.state.updatedAt = now;

    this.saveState(record);
    this.emitUpdate(record);
    return { ...stage };
  }

  async requestApproval(
    swarmId: string,
    params: { stageId?: string; title: string; summary: string },
  ): Promise<{
    approved: boolean;
    autoApproved: boolean;
    approvalId?: string;
  }> {
    const record = this.getRecordOrThrow(swarmId);
    const title = params.title.trim();
    const summary = params.summary.trim();
    if (!title) throw new Error("title is required");
    if (!summary) throw new Error("summary is required");

    if (record.state.autoApprove) {
      if (params.stageId) {
        this.updateStage(
          swarmId,
          params.stageId,
          "done",
          "autoApprove=true 自动放行",
        );
      }
      await this.postMessage(
        swarmId,
        "system",
        `[auto-approved] ${title}: ${summary}`,
        { skipNotify: ["orchestrator"] },
      );
      return { approved: true, autoApproved: true };
    }

    const now = new Date().toISOString();
    const approval: SwarmApprovalRequest = {
      id: `appr-${Math.random().toString(36).slice(2, 8)}`,
      ...(params.stageId?.trim() ? { stageId: params.stageId.trim() } : {}),
      title,
      summary,
      requestedAt: now,
    };

    record.state.status = "waiting_approval";
    record.state.pendingApproval = approval;
    record.state.updatedAt = now;
    if (approval.stageId) {
      const stage = record.state.stages.find((s) => s.id === approval.stageId);
      if (stage) {
        stage.status = "in_progress";
        stage.note = `等待人工审批: ${title}`;
        stage.updatedAt = now;
      }
    }
    this.saveState(record);
    this.emitUpdate(record);

    await this.postMessage(
      swarmId,
      "system",
      `[approval_requested] ${title}\n${summary}`,
      { skipNotify: ["orchestrator"] },
    );

    return {
      approved: false,
      autoApproved: false,
      approvalId: approval.id,
    };
  }

  async resolveApproval(
    swarmId: string,
    decision: "approved" | "rejected",
    comment?: string,
  ): Promise<SwarmDetail> {
    const record = this.getRecordOrThrow(swarmId);
    const pending = record.state.pendingApproval;
    if (record.state.status !== "waiting_approval" || !pending) {
      throw new Error(`Swarm ${swarmId} has no pending approval`);
    }

    const now = new Date().toISOString();
    record.state.pendingApproval = undefined;
    record.state.status = "running";
    record.state.updatedAt = now;

    if (pending.stageId) {
      const stage = record.state.stages.find((s) => s.id === pending.stageId);
      if (stage) {
        stage.status = decision === "approved" ? "done" : "in_progress";
        stage.note =
          decision === "approved"
            ? `已批准${comment?.trim() ? `: ${comment.trim()}` : ""}`
            : `已驳回${comment?.trim() ? `: ${comment.trim()}` : ""}`;
        stage.updatedAt = now;
      }
    }

    this.saveState(record);
    this.emitUpdate(record);

    const feedback = comment?.trim() ? `\n备注: ${comment.trim()}` : "";
    await this.postMessage(
      swarmId,
      "user",
      `@orchestrator [approval: ${decision}] ${pending.title}${feedback}`,
    );

    return this.getSwarmDetail(swarmId)!;
  }

  async completeSwarm(
    swarmId: string,
    summary: string,
  ): Promise<SwarmSummary> {
    const hooks = this.requireHooks();
    const record = this.getRecordOrThrow(swarmId);
    const cleanSummary = summary.trim();
    if (!cleanSummary) throw new Error("summary is required");

    const now = new Date().toISOString();
    record.state.status = "completed";
    record.state.pendingApproval = undefined;
    record.state.error = undefined;
    record.state.finalSummary = cleanSummary;
    record.state.updatedAt = now;
    this.saveState(record);
    this.emitUpdate(record);

    await this.postMessage(
      swarmId,
      "orchestrator",
      `[swarm_completed]\n${cleanSummary}`,
      { skipNotify: ["orchestrator"] },
    );

    if (record.state.parentSessionId) {
      const parentId = record.state.parentSessionId;
      const notify =
        hooks.notifySession ??
        ((sid, notice, resolve, opts) =>
          runManager.notifySession(sid, notice, resolve, opts));
      const parentNotice = [
        `[Swarm Completed] ${record.state.title} (id=${swarmId}, workflow=${record.state.workflowId})`,
        cleanSummary,
        "Please summarize this completed Swarm outcome clearly for the user.",
      ].join("\n\n");
      void notify(parentId, parentNotice, () => hooks.getSession(parentId)).catch(
        (err) => {
          console.error(
            `[swarm-wakeup] failed to notify parent session ${parentId}:`,
            err,
          );
        },
      );
    }

    return this.toSummary(record);
  }

  async killWorker(swarmId: string, name: string): Promise<boolean> {
    const hooks = this.requireHooks();
    const record = this.getRecordOrThrow(swarmId);
    const cleanName = name.trim().toLowerCase();
    if (cleanName === "orchestrator") {
      throw new Error("Cannot kill orchestrator; use cancelSwarm instead");
    }

    const member = record.state.members.find(
      (m) => m.name === cleanName && !m.killed,
    );
    if (!member) return false;

    member.killed = true;
    record.state.updatedAt = new Date().toISOString();
    taskManager.killSessionTasks(member.sessionId);
    const abortRun =
      hooks.abortMemberRun ?? ((sid) => runManager.abortSessionRun(sid));
    await abortRun(member.sessionId);

    this.saveState(record);
    this.emitUpdate(record);
    return true;
  }

  async cancelSwarm(swarmId: string): Promise<SwarmDetail> {
    const hooks = this.requireHooks();
    const record = this.getRecordOrThrow(swarmId);
    const abortRun =
      hooks.abortMemberRun ?? ((sid) => runManager.abortSessionRun(sid));

    for (const member of record.state.members) {
      taskManager.killSessionTasks(member.sessionId);
      await abortRun(member.sessionId);
    }

    record.state.status = "cancelled";
    record.state.pendingApproval = undefined;
    record.state.updatedAt = new Date().toISOString();
    this.saveState(record);
    this.emitUpdate(record);
    return this.getSwarmDetail(swarmId)!;
  }

  async deleteSwarm(swarmId: string): Promise<boolean> {
    const hooks = this.requireHooks();
    const record = this.swarms.get(swarmId);
    if (!record) return false;

    await this.cancelSwarm(swarmId);
    for (const member of record.state.members) {
      await hooks.deleteSession(member.sessionId);
    }

    this.swarms.delete(swarmId);
    const dir = this.getSwarmDir(swarmId);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    return true;
  }
}

export const swarmManager = new SwarmManager();
