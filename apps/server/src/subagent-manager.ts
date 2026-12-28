import fs from "node:fs";
import path from "node:path";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type {
  ChatMessage,
  SubagentRole,
  SubagentSummary,
} from "@squared-of-pi/shared";
import { type RunFinishResult, runManager } from "./run-manager.js";
import { taskManager } from "./task-manager.js";

export const SUBAGENT_CUSTOM_ENTRY_TYPE = "squared_of_pi:subagent";
export const DEFAULT_SUBAGENT_MAX_TURNS = 25;
export const MAX_SUBAGENT_MAX_TURNS = 60;
const MAX_REPORT_CHARS = 6_000;

export interface SubagentMetadata {
  parentSessionId: string;
  role: SubagentRole;
  title: string;
  depth: number;
}

export interface RoleToolPolicy {
  tools?: string[];
  excludeTools: string[];
  enableMcp: boolean;
  includeBackgroundTaskTools: boolean;
}

const VALID_ROLES: readonly SubagentRole[] = ["research", "coder", "verifier"];

export function isValidSubagentRole(value: unknown): value is SubagentRole {
  return (
    typeof value === "string" &&
    (VALID_ROLES as readonly string[]).includes(value)
  );
}

/**
 * Strictly enforce tool boundaries per subagent role.
 * All subagents (depth >= 1) are also barred from spawning further subagents.
 */
export function getRoleToolPolicy(
  role: SubagentRole,
  customToolNames: readonly string[],
): RoleToolPolicy {
  const noSubagentTools = [
    "spawn_subagent",
    "message_subagent",
    "manage_subagents",
  ];

  if (role === "research") {
    return {
      tools: ["read", "grep", "find", "ls", ...customToolNames],
      excludeTools: [
        "bash",
        "edit",
        "write",
        "run_background_task",
        "manage_background_task",
        ...noSubagentTools,
      ],
      enableMcp: false,
      includeBackgroundTaskTools: false,
    };
  }

  if (role === "verifier") {
    return {
      tools: ["read", "bash", "grep", "find", "ls", ...customToolNames],
      excludeTools: ["edit", "write", ...noSubagentTools],
      enableMcp: false,
      includeBackgroundTaskTools: false,
    };
  }

  // role === "coder"
  return {
    tools: undefined,
    excludeTools: [...noSubagentTools],
    enableMcp: true,
    includeBackgroundTaskTools: true,
  };
}

export function getRolePromptAddendum(
  role: SubagentRole,
  title: string,
): string {
  switch (role) {
    case "research":
      return [
        `<subagent_role role="research" title="${title}">`,
        "You are a strictly read-only research subagent delegated by a parent session.",
        "- Do NOT attempt to modify files or run shell commands.",
        "- Return concise, evidence-based findings with exact `file:line` anchors so the parent agent can act immediately.",
        "</subagent_role>",
      ].join("\n");
    case "verifier":
      return [
        `<subagent_role role="verifier" title="${title}">`,
        "You are an independent verification subagent delegated by a parent session.",
        "- Do NOT modify source files (`edit` and `write` are intentionally disabled).",
        "- Inspect git diffs, run tests/typechecks/builds via `bash`, and report concrete pass/fail findings with exact command outputs and `file:line` references.",
        "</subagent_role>",
      ].join("\n");
    case "coder":
      return [
        `<subagent_role role="coder" title="${title}">`,
        "You are a focused implementation subagent delegated by a parent session.",
        "- Make minimal, targeted changes within your assigned scope and verify them with tests/checks before reporting back.",
        "- Report concise summary of modified files and verification output.",
        "</subagent_role>",
      ].join("\n");
  }
}

export function extractSubagentMetadataFromEntries(
  entries: ReadonlyArray<unknown>,
): SubagentMetadata | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const raw = entries[i] as Record<string, unknown> | undefined;
    if (
      raw &&
      raw.type === "custom" &&
      raw.customType === SUBAGENT_CUSTOM_ENTRY_TYPE &&
      raw.data &&
      typeof raw.data === "object"
    ) {
      const d = raw.data as Record<string, unknown>;
      if (
        typeof d.parentSessionId === "string" &&
        d.parentSessionId.trim() &&
        isValidSubagentRole(d.role) &&
        typeof d.title === "string"
      ) {
        return {
          parentSessionId: d.parentSessionId.trim(),
          role: d.role,
          title: d.title.trim() || d.role,
          depth: typeof d.depth === "number" && d.depth >= 1 ? d.depth : 1,
        };
      }
    }
  }
  return null;
}

/**
 * Resolve optional subproject scoping for a subagent. Every requested entry
 * must resolve inside `parentCwd` (either matching a parent project's basename
 * or resolving as a relative directory within `parentCwd`).
 */
export function resolveSubagentProjects(
  parentCwd: string,
  parentProjects: readonly string[],
  requestedProjects?: readonly string[],
): string[] {
  if (!requestedProjects || requestedProjects.length === 0) {
    return [...parentProjects];
  }

  const realParentCwd = fs.realpathSync(path.resolve(parentCwd));
  const byBasename = new Map<string, string>();
  for (const proj of parentProjects) {
    byBasename.set(path.basename(proj), proj);
  }

  const resolved: string[] = [];
  const seen = new Set<string>();

  for (const raw of requestedProjects) {
    const trimmed = raw.trim();
    if (!trimmed) continue;

    let candidate: string;
    if (byBasename.has(trimmed)) {
      candidate = byBasename.get(trimmed)!;
    } else if (path.isAbsolute(trimmed)) {
      candidate = path.resolve(trimmed);
    } else {
      candidate = path.resolve(realParentCwd, trimmed);
    }

    if (!fs.existsSync(candidate)) {
      throw new Error(`Subagent project does not exist: ${trimmed}`);
    }
    const realCandidate = fs.realpathSync(candidate);
    const isInside =
      realCandidate === realParentCwd ||
      realCandidate.startsWith(realParentCwd + path.sep);
    if (!isInside) {
      throw new Error(
        `Subagent project escapes parent workspace: ${trimmed}`,
      );
    }
    if (!fs.statSync(realCandidate).isDirectory()) {
      throw new Error(`Subagent project is not a directory: ${trimmed}`);
    }

    if (!seen.has(realCandidate)) {
      seen.add(realCandidate);
      resolved.push(realCandidate);
    }
  }

  if (resolved.length === 0) {
    return [...parentProjects];
  }
  return resolved;
}

export interface SpawnSubagentParams {
  role: SubagentRole;
  title: string;
  prompt: string;
  projects?: string[];
  model?: string;
  maxTurns?: number;
}

export interface SpawnSubagentResult {
  subagentId: string;
  role: SubagentRole;
  title: string;
  model: string | null;
  status: "running";
}

export interface SubagentManagerHooks {
  getSession: (sessionId: string) => Promise<AgentSession | null>;
  getSessionProjects: (sessionId: string) => string[];
  getSessionMeta: (sessionId: string) => SubagentMetadata | undefined;
  listChildSessionIds: (parentSessionId: string) => Promise<string[]>;
  extractMessages: (session: AgentSession) => ChatMessage[];
  createSubagentSession: (options: {
    meta: SubagentMetadata;
    projects: string[];
    model?: { provider: string; modelId: string };
  }) => Promise<AgentSession>;
}

function parseModelSpec(
  spec: string,
): { provider: string; modelId: string } {
  const trimmed = spec.trim();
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

function clampMaxTurns(value?: number): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_SUBAGENT_MAX_TURNS;
  }
  return Math.max(1, Math.min(Math.floor(value), MAX_SUBAGENT_MAX_TURNS));
}

function formatSubagentCompletionReport(
  meta: SubagentMetadata,
  subagentId: string,
  result: RunFinishResult,
): string {
  const trimmed = result.assistantText.trim();
  const body =
    trimmed.length > MAX_REPORT_CHARS
      ? `${trimmed.slice(0, MAX_REPORT_CHARS)}\n... [truncated]`
      : trimmed;

  const lines = [
    `[Subagent Finished] ${meta.title} (id=${subagentId}, role=${meta.role})`,
    `- Status: ${result.status}${result.maxTurnsReached ? ` (${result.error ?? "maxTurns reached"})` : ""}`,
    `- Tool calls: ${result.toolCount}`,
  ];
  if (result.error && !result.maxTurnsReached) {
    lines.push(`- Error: ${result.error}`);
  }
  if (body) {
    lines.push("- Output:", body);
  } else {
    lines.push("- Output: (no assistant text produced)");
  }
  lines.push(
    "Review the subagent result above and continue synthesizing or acting for the user.",
  );
  return lines.join("\n");
}

export class SubagentManager {
  private hooks: SubagentManagerHooks | null = null;

  configureHooks(hooks: SubagentManagerHooks): void {
    this.hooks = hooks;
  }

  private requireHooks(): SubagentManagerHooks {
    if (!this.hooks) {
      throw new Error("SubagentManager hooks not configured");
    }
    return this.hooks;
  }

  async spawnSubagent(
    parentSessionId: string,
    params: SpawnSubagentParams,
  ): Promise<SpawnSubagentResult> {
    const hooks = this.requireHooks();

    if (!isValidSubagentRole(params.role)) {
      throw new Error(
        `Invalid subagent role "${String(params.role)}". Must be research, coder, or verifier.`,
      );
    }
    const title = params.title.trim();
    const prompt = params.prompt.trim();
    if (!title) throw new Error("title is required");
    if (!prompt) throw new Error("prompt is required");

    const parentMeta = hooks.getSessionMeta(parentSessionId);
    const parentDepth = parentMeta?.depth ?? 0;
    if (parentDepth >= 1) {
      throw new Error(
        "Subagent recursion depth limit reached (depth <= 1): subagents cannot spawn further subagents.",
      );
    }

    const parentSession = await hooks.getSession(parentSessionId);
    if (!parentSession) {
      throw new Error(`Parent session not found: ${parentSessionId}`);
    }

    const parentCwd = parentSession.sessionManager.getCwd();
    const parentProjects = hooks.getSessionProjects(parentSessionId);
    const scopedProjects = resolveSubagentProjects(
      parentCwd,
      parentProjects.length > 0 ? parentProjects : [parentCwd],
      params.projects,
    );

    let targetModel: { provider: string; modelId: string } | undefined;
    if (params.model?.trim()) {
      const parsed = parseModelSpec(params.model);
      const found = parentSession.modelRuntime.getModel(
        parsed.provider,
        parsed.modelId,
      );
      if (!found) {
        throw new Error(`Unknown model: ${parsed.provider}/${parsed.modelId}`);
      }
      const available = await parentSession.modelRuntime.getAvailable();
      const hasCreds = available.some(
        (m) =>
          String(m.provider) === parsed.provider && m.id === parsed.modelId,
      );
      if (!hasCreds) {
        throw new Error(
          `Model has no configured credentials: ${parsed.provider}/${parsed.modelId}`,
        );
      }
      targetModel = parsed;
    } else if (parentSession.model) {
      targetModel = {
        provider: String(parentSession.model.provider),
        modelId: parentSession.model.id,
      };
    }

    const meta: SubagentMetadata = {
      parentSessionId,
      role: params.role,
      title,
      depth: parentDepth + 1,
    };

    const childSession = await hooks.createSubagentSession({
      meta,
      projects: scopedProjects,
      model: targetModel,
    });

    const maxTurns = clampMaxTurns(params.maxTurns);
    this.startChildRun(parentSessionId, childSession, meta, prompt, maxTurns);

    const resolvedModel = childSession.model
      ? `${childSession.model.provider}/${childSession.model.id}`
      : null;

    return {
      subagentId: childSession.sessionId,
      role: meta.role,
      title: meta.title,
      model: resolvedModel,
      status: "running",
    };
  }

  async messageSubagent(
    parentSessionId: string,
    subagentId: string,
    message: string,
  ): Promise<{ subagentId: string; status: "running" }> {
    const hooks = this.requireHooks();
    const cleanMsg = message.trim();
    if (!cleanMsg) throw new Error("message is required");

    const meta = hooks.getSessionMeta(subagentId);
    if (!meta || meta.parentSessionId !== parentSessionId) {
      throw new Error(
        `Subagent ${subagentId} does not belong to parent session ${parentSessionId}`,
      );
    }

    if (runManager.isSessionRunning(subagentId)) {
      throw new Error(
        `Subagent ${subagentId} is currently running; wait for its completion notification before sending a follow-up.`,
      );
    }

    const childSession = await hooks.getSession(subagentId);
    if (!childSession) {
      throw new Error(`Subagent session not found: ${subagentId}`);
    }

    this.startChildRun(
      parentSessionId,
      childSession,
      meta,
      cleanMsg,
      DEFAULT_SUBAGENT_MAX_TURNS,
    );

    return { subagentId, status: "running" };
  }

  async listSubagents(parentSessionId: string): Promise<SubagentSummary[]> {
    const hooks = this.requireHooks();
    const childIds = await hooks.listChildSessionIds(parentSessionId);
    const results: SubagentSummary[] = [];

    for (const id of childIds) {
      const summary = await this.buildSubagentSummary(parentSessionId, id);
      if (summary) results.push(summary);
    }

    return results.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getSubagentStatus(
    parentSessionId: string,
    subagentId: string,
  ): Promise<SubagentSummary> {
    const summary = await this.buildSubagentSummary(
      parentSessionId,
      subagentId,
    );
    if (!summary) {
      throw new Error(
        `Subagent ${subagentId} not found under parent session ${parentSessionId}`,
      );
    }
    return summary;
  }

  async killSubagent(
    parentSessionId: string,
    subagentId: string,
  ): Promise<boolean> {
    const hooks = this.requireHooks();
    const meta = hooks.getSessionMeta(subagentId);
    if (!meta || meta.parentSessionId !== parentSessionId) {
      throw new Error(
        `Subagent ${subagentId} does not belong to parent session ${parentSessionId}`,
      );
    }
    taskManager.killSessionTasks(subagentId);
    return runManager.abortSessionRun(subagentId);
  }

  private startChildRun(
    parentSessionId: string,
    childSession: AgentSession,
    meta: SubagentMetadata,
    prompt: string,
    maxTurns: number,
  ): void {
    const hooks = this.requireHooks();
    runManager.startRun(childSession, prompt, {
      maxTurns,
      onFinished: (result) => {
        if (result.manualAbort) return;
        const report = formatSubagentCompletionReport(
          meta,
          childSession.sessionId,
          result,
        );
        void runManager
          .notifySession(parentSessionId, report, () =>
            hooks.getSession(parentSessionId),
          )
          .catch((err) => {
            console.error(
              `[subagent-wakeup] failed to notify parent ${parentSessionId}:`,
              err,
            );
          });
      },
    });
  }

  private async buildSubagentSummary(
    parentSessionId: string,
    subagentId: string,
  ): Promise<SubagentSummary | null> {
    const hooks = this.requireHooks();
    const meta = hooks.getSessionMeta(subagentId);
    if (!meta || meta.parentSessionId !== parentSessionId) {
      return null;
    }

    const runState = runManager.getRunSummary(subagentId);
    const activeSnapshot = runManager.getActiveRunSnapshot(subagentId);
    const session = await hooks.getSession(subagentId);
    if (!session) return null;

    let lastOutputPreview: string | undefined;
    if (activeSnapshot?.assistant.content) {
      lastOutputPreview = activeSnapshot.assistant.content.slice(-300);
    } else {
      const msgs = hooks.extractMessages(session);
      for (let i = msgs.length - 1; i >= 0; i--) {
        const m = msgs[i];
        if (m?.role === "assistant" && m.content.trim()) {
          lastOutputPreview = m.content.trim().slice(0, 300);
          break;
        }
      }
    }

    const header = session.sessionManager.getHeader();
    return {
      id: subagentId,
      parentSessionId,
      role: meta.role,
      title: meta.title,
      model: session.model
        ? `${session.model.provider}/${session.model.id}`
        : null,
      status: runState?.status ?? "idle",
      ...(runState?.phase ? { phase: runState.phase } : {}),
      ...(runState?.detail ? { detail: runState.detail } : {}),
      ...(lastOutputPreview ? { lastOutputPreview } : {}),
      createdAt: header?.timestamp ?? new Date().toISOString(),
    };
  }
}

export const subagentManager = new SubagentManager();
