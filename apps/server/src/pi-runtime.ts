import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type AgentSession,
  createAgentSession,
  DefaultResourceLoader,
  getAgentDir,
  getLatestCompactionEntry,
  type InlineExtension,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import {
  type ChatMessage,
  type ChatToolActivity,
  type CodingPromptMode,
  type CompactionSummaryInfo,
  type CompactResponse,
  type SessionContextUsage,
  type SessionDetail,
  type SessionSummary,
  transformCodingSystemPrompt,
  type UpdateSkillsRequest,
  type WorkspaceSkillsResponse,
} from "@squared-of-pi/shared";
import { createRepoMapTool, createWowMapTool } from "@squared-of-pi/tools";
import { logSessionInit } from "./logger.js";
import {
  detectWorkspaceStack,
  getBuiltinSkillsDir,
  matchWorkspaceSkills,
} from "./skill-matcher.js";

const DEFAULT_TITLE = "新对话";

let activeWorkspaceCwd = path.resolve(
  process.env.PI_CWD ?? path.resolve(import.meta.dirname, "../../.."),
);

export function getWorkspaceCwd(): string {
  return activeWorkspaceCwd;
}

function expandHome(inputPath: string): string {
  if (inputPath === "~") return os.homedir();
  if (inputPath.startsWith("~/")) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

export async function setWorkspaceCwd(nextCwd: string): Promise<string> {
  const trimmed = nextCwd.trim();
  if (!trimmed) {
    throw new Error("工作目录路径不能为空");
  }

  const resolved = path.resolve(expandHome(trimmed));
  if (!fs.existsSync(resolved)) {
    throw new Error(`目录不存在: ${resolved}`);
  }

  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    throw new Error(`目标路径不是目录: ${resolved}`);
  }

  if (resolved === activeWorkspaceCwd) {
    return activeWorkspaceCwd;
  }

  // Dispose cached sessions from the previous workspace so each workspace
  // cleanly reloads its own AGENTS.md, project skills, and tool cwd.
  for (const [id, entry] of sessionCache.entries()) {
    await entry.session.abort();
    entry.session.dispose();
    sessionCache.delete(id);
  }

  activeWorkspaceCwd = resolved;
  loggedInitOnce = false;
  resolvedModelName = null;
  console.log(`\x1b[36m[workspace]\x1b[0m switched cwd -> ${activeWorkspaceCwd}`);
  return activeWorkspaceCwd;
}

export function getSessionDir(): string {
  const dir =
    process.env.PI_SESSION_DIR ??
    path.resolve(import.meta.dirname, "../.pi-sessions");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

interface CachedSession {
  session: AgentSession;
  createdAt: string;
  updatedAt: string;
}

const sessionCache = new Map<string, CachedSession>();
const manualSkillOverrides = new Map<string, Set<string>>();
let loggedInitOnce = false;
let resolvedModelName: string | null = null;

async function disposeCachedSessions(): Promise<void> {
  for (const [id, entry] of sessionCache.entries()) {
    await entry.session.abort();
    entry.session.dispose();
    sessionCache.delete(id);
  }
  loggedInitOnce = false;
}

async function discoverSkillsForCwd(cwd: string) {
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir: getAgentDir(),
    additionalSkillPaths: [getBuiltinSkillsDir()],
    noExtensions: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await loader.reload();
  return loader.getSkills().skills;
}

export async function getWorkspaceSkills(): Promise<WorkspaceSkillsResponse> {
  const cwd = getWorkspaceCwd();
  const discovered = await discoverSkillsForCwd(cwd);
  return matchWorkspaceSkills(cwd, discovered, manualSkillOverrides.get(cwd));
}

export async function updateWorkspaceSkills(
  req: UpdateSkillsRequest,
): Promise<WorkspaceSkillsResponse> {
  const cwd = getWorkspaceCwd();
  if (req.resetToAuto) {
    manualSkillOverrides.delete(cwd);
  } else if (Array.isArray(req.enabledNames)) {
    manualSkillOverrides.set(
      cwd,
      new Set(req.enabledNames.map((n) => n.trim()).filter(Boolean)),
    );
  }

  await disposeCachedSessions();
  return getWorkspaceSkills();
}

async function applyPreferredModel(session: AgentSession): Promise<void> {
  const provider = process.env.PI_PROVIDER ?? "deepseek";
  const modelId = process.env.PI_MODEL ?? "deepseek-flash";
  const preferredModel = session.modelRuntime.getModel(provider, modelId);
  if (preferredModel) {
    await session.setModel(preferredModel);
  }
  resolvedModelName = session.model
    ? `${session.model.provider}/${session.model.id}`
    : null;
}

const VALID_PROMPT_MODES: readonly CodingPromptMode[] = [
  "default",
  "coding-preamble",
  "coding-lean",
] as const;

export function getPromptMode(): CodingPromptMode {
  const raw = process.env.PI_PROMPT_MODE?.trim();
  if (raw && (VALID_PROMPT_MODES as readonly string[]).includes(raw)) {
    return raw as CodingPromptMode;
  }
  return "coding-lean";
}

async function createServerResourceLoader(
  cwd: string,
  mode: CodingPromptMode,
): Promise<DefaultResourceLoader> {
  const extensionFactories: InlineExtension[] =
    mode === "default"
      ? []
      : [
          {
            name: "server-coding-prompt",
            factory: (pi) => {
              pi.on("before_agent_start", (event) => ({
                systemPrompt: transformCodingSystemPrompt(
                  event.systemPrompt,
                  mode,
                ),
              }));
            },
          },
        ];

  const manualOverride = manualSkillOverrides.get(cwd);

  const loader = new DefaultResourceLoader({
    cwd,
    agentDir: getAgentDir(),
    additionalSkillPaths: [getBuiltinSkillsDir()],
    skillsOverride: ({ skills, diagnostics }) => {
      const matched = matchWorkspaceSkills(cwd, skills, manualOverride);
      const enabledSet = new Set(
        matched.skills.filter((s) => s.enabled).map((s) => s.name),
      );
      return {
        skills: skills.filter((s) => enabledSet.has(s.name)),
        diagnostics,
      };
    },
    extensionFactories,
  });
  await loader.reload();
  return loader;
}

function buildCustomTools(cwd: string) {
  const tools = [createRepoMapTool(cwd)];
  if (detectWorkspaceStack(cwd).includes("wow")) {
    tools.push(createWowMapTool(cwd));
  }
  return tools;
}

async function initSessionFromManager(
  sessionManager: SessionManager,
): Promise<AgentSession> {
  const cwd = getWorkspaceCwd();
  const promptMode = getPromptMode();
  const resourceLoader = await createServerResourceLoader(cwd, promptMode);
  const { session } = await createAgentSession({
    cwd,
    sessionManager,
    resourceLoader,
    customTools: buildCustomTools(cwd),
  });
  await applyPreferredModel(session);

  if (!loggedInitOnce) {
    loggedInitOnce = true;
    logSessionInit(session, cwd, promptMode);
  }

  const now = new Date().toISOString();
  const header = session.sessionManager.getHeader();
  sessionCache.set(session.sessionId, {
    session,
    createdAt: header?.timestamp ?? now,
    updatedAt: now,
  });
  return session;
}

function summarizeTitle(raw: string | undefined): string {
  const text = raw?.replace(/\s+/g, " ").trim();
  if (!text) return DEFAULT_TITLE;
  return text.length > 40 ? `${text.slice(0, 40)}...` : text;
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (b): b is { type: "text"; text: string } =>
        Boolean(b) &&
        typeof b === "object" &&
        (b as Record<string, unknown>).type === "text" &&
        typeof (b as Record<string, unknown>).text === "string",
    )
    .map((b) => b.text)
    .join("");
}

function extractThinkingFromContent(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (b): b is { type: "thinking"; thinking: string } =>
        Boolean(b) &&
        typeof b === "object" &&
        (b as Record<string, unknown>).type === "thinking" &&
        typeof (b as Record<string, unknown>).thinking === "string",
    )
    .map((b) => b.thinking)
    .join("\n");
}

function truncateText(text: string, maxChars = 4000): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n... [truncated, total ${text.length} chars]`;
}

export function formatToolArgs(args: unknown): string | undefined {
  if (args === undefined || args === null) return undefined;
  if (typeof args === "string") return truncateText(args, 2000);
  try {
    return truncateText(JSON.stringify(args, null, 2), 2000);
  } catch {
    return "[unserializable args]";
  }
}

export function formatToolResult(result: unknown): string | undefined {
  if (result === undefined || result === null) return undefined;
  if (typeof result === "string") return truncateText(result);
  if (typeof result === "object") {
    const obj = result as Record<string, unknown>;
    if (Array.isArray(obj.content)) {
      const text = extractTextFromContent(obj.content);
      if (text) return truncateText(text);
    }
  }
  try {
    return truncateText(JSON.stringify(result, null, 2));
  } catch {
    return "[unserializable result]";
  }
}

/**
 * Projects Pi's active-branch messages into UI ChatMessages, merging
 * thinking blocks and toolCall + toolResult pairs into each assistant message.
 */
export function extractChatMessages(session: AgentSession): ChatMessage[] {
  const result: ChatMessage[] = [];
  const toolIndex = new Map<string, ChatToolActivity>();

  for (let i = 0; i < session.messages.length; i++) {
    const raw = session.messages[i] as unknown as Record<string, unknown>;
    const role = raw.role;

    if (role === "user") {
      const text = extractTextFromContent(raw.content);
      result.push({
        id: `hist-u-${i}`,
        role: "user",
        content: text,
      });
      continue;
    }

    if (role === "assistant") {
      const text = extractTextFromContent(raw.content);
      const thinking = extractThinkingFromContent(raw.content);
      const tools: ChatToolActivity[] = [];
      if (Array.isArray(raw.content)) {
        for (const block of raw.content) {
          if (
            block &&
            typeof block === "object" &&
            (block as Record<string, unknown>).type === "toolCall"
          ) {
            const b = block as Record<string, unknown>;
            const activity: ChatToolActivity = {
              toolCallId: String(b.id ?? `tool-${i}-${tools.length}`),
              toolName: String(b.name ?? "tool"),
              status: "done",
              args: formatToolArgs(b.arguments),
            };
            tools.push(activity);
            toolIndex.set(activity.toolCallId, activity);
          }
        }
      }

      const error =
        raw.stopReason === "error" && typeof raw.errorMessage === "string"
          ? raw.errorMessage
          : undefined;

      // Merge consecutive assistant turns in the same response span if the
      // previous message was an assistant tool-only turn.
      const prev = result[result.length - 1];
      if (prev && prev.role === "assistant" && !prev.content && prev.tools?.length) {
        prev.content = text;
        if (thinking) {
          prev.thinking = prev.thinking
            ? `${prev.thinking}\n\n${thinking}`
            : thinking;
        }
        if (tools.length > 0) {
          prev.tools = [...prev.tools, ...tools];
        }
        if (error) prev.error = error;
      } else {
        result.push({
          id: `hist-a-${i}`,
          role: "assistant",
          content: text,
          thinking: thinking || undefined,
          tools: tools.length > 0 ? tools : undefined,
          error,
        });
      }
      continue;
    }

    if (role === "toolResult") {
      const toolCallId = String(raw.toolCallId ?? "");
      const activity = toolIndex.get(toolCallId);
      if (activity) {
        activity.status = raw.isError ? "error" : "done";
        activity.result = formatToolResult({ content: raw.content });
      }
    }
  }

  return result;
}

export function buildSessionSummary(session: AgentSession): SessionSummary {
  const cached = sessionCache.get(session.sessionId);
  const firstUserMsg = session.messages.find(
    (m) => (m as unknown as Record<string, unknown>).role === "user",
  ) as unknown as Record<string, unknown> | undefined;
  const firstText = firstUserMsg
    ? extractTextFromContent(firstUserMsg.content)
    : undefined;

  const userAndAssistantCount = session.messages.filter((m) => {
    const role = (m as unknown as Record<string, unknown>).role;
    return role === "user" || role === "assistant";
  }).length;

  return {
    id: session.sessionId,
    title: summarizeTitle(session.sessionName || firstText),
    createdAt: cached?.createdAt ?? new Date().toISOString(),
    updatedAt: cached?.updatedAt ?? new Date().toISOString(),
    messageCount: userAndAssistantCount,
  };
}

export function touchSession(sessionId: string): void {
  const cached = sessionCache.get(sessionId);
  if (cached) {
    cached.updatedAt = new Date().toISOString();
  }
}

export async function createNewSession(): Promise<{
  session: AgentSession;
  summary: SessionSummary;
}> {
  const manager = SessionManager.create(getWorkspaceCwd(), getSessionDir());
  const session = await initSessionFromManager(manager);
  return { session, summary: buildSessionSummary(session) };
}

export async function getOrOpenSession(
  sessionId: string,
): Promise<AgentSession | null> {
  const cached = sessionCache.get(sessionId);
  if (cached) return cached.session;

  const cwd = getWorkspaceCwd();
  const sessionDir = getSessionDir();
  const filePath = SessionManager.findById(cwd, sessionId, sessionDir);
  if (!filePath) return null;

  const manager = SessionManager.open(filePath, sessionDir, cwd);
  return initSessionFromManager(manager);
}

export async function listSessions(): Promise<SessionSummary[]> {
  const cwd = getWorkspaceCwd();
  const sessionDir = getSessionDir();
  const persisted = await SessionManager.list(cwd, sessionDir);

  const byId = new Map<string, SessionSummary>();
  for (const info of persisted) {
    byId.set(info.id, {
      id: info.id,
      title: summarizeTitle(info.name || info.firstMessage),
      createdAt: info.created.toISOString(),
      updatedAt: info.modified.toISOString(),
      messageCount: info.messageCount,
    });
  }

  // Merge in-memory sessions (including newly created ones before first message)
  for (const [id, entry] of sessionCache.entries()) {
    const live = buildSessionSummary(entry.session);
    const existing = byId.get(id);
    if (!existing) {
      byId.set(id, live);
    } else {
      byId.set(id, {
        ...existing,
        title: live.title !== DEFAULT_TITLE ? live.title : existing.title,
        messageCount: Math.max(existing.messageCount, live.messageCount),
        updatedAt:
          live.updatedAt > existing.updatedAt
            ? live.updatedAt
            : existing.updatedAt,
      });
    }
  }

  return Array.from(byId.values()).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
}

export function getSessionContextUsage(
  session: AgentSession,
): SessionContextUsage | null {
  const usage = session.getContextUsage();
  if (!usage) return null;
  return {
    tokens: usage.tokens,
    contextWindow: usage.contextWindow,
    percent: usage.percent,
  };
}

export function getLatestCompactionInfo(
  session: AgentSession,
): CompactionSummaryInfo | null {
  const entry = getLatestCompactionEntry(session.sessionManager.getBranch());
  if (!entry) return null;
  return {
    id: entry.id,
    timestamp: entry.timestamp,
    tokensBefore: entry.tokensBefore,
    summary: entry.summary,
  };
}

export async function getSessionDetail(
  sessionId: string,
): Promise<SessionDetail | null> {
  const session = await getOrOpenSession(sessionId);
  if (!session) return null;
  return {
    session: buildSessionSummary(session),
    messages: extractChatMessages(session),
    contextUsage: getSessionContextUsage(session),
    latestCompaction: getLatestCompactionInfo(session),
  };
}

export async function compactSession(
  sessionId: string,
  instructions?: string,
): Promise<CompactResponse> {
  const session = await getOrOpenSession(sessionId);
  if (!session) {
    throw new Error("Session not found");
  }
  const result = await session.compact(instructions);
  touchSession(sessionId);
  console.log(
    `\x1b[35m[compaction]\x1b[0m session=${sessionId.slice(0, 8)} tokensBefore=${result.tokensBefore}` +
      (result.estimatedTokensAfter !== undefined
        ? ` estimatedAfter=${result.estimatedTokensAfter}`
        : "") +
      ` summaryLen=${result.summary.length}`,
  );
  return {
    summary: result.summary,
    tokensBefore: result.tokensBefore,
    estimatedTokensAfter: result.estimatedTokensAfter,
    contextUsage: getSessionContextUsage(session),
  };
}

export async function deleteSession(sessionId: string): Promise<boolean> {
  const cached = sessionCache.get(sessionId);
  let filePath = cached?.session.sessionFile;

  if (cached) {
    await cached.session.abort();
    cached.session.dispose();
    sessionCache.delete(sessionId);
  }

  if (!filePath) {
    filePath = SessionManager.findById(
      getWorkspaceCwd(),
      sessionId,
      getSessionDir(),
    );
  }

  if (filePath && fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
    return true;
  }

  return Boolean(cached);
}

export async function getRuntimeStatus(): Promise<{
  model: string | null;
  cwd: string;
  sessionDir: string;
}> {
  if (!resolvedModelName) {
    // Lazily inspect model without polluting disk with an empty session
    const cwd = getWorkspaceCwd();
    const promptMode = getPromptMode();
    const resourceLoader = await createServerResourceLoader(cwd, promptMode);
    const { session } = await createAgentSession({
      cwd,
      sessionManager: SessionManager.inMemory(cwd),
      resourceLoader,
      customTools: buildCustomTools(cwd),
    });
    await applyPreferredModel(session);
    if (!loggedInitOnce) {
      loggedInitOnce = true;
      logSessionInit(session, cwd, promptMode);
    }
    session.dispose();
  }

  return {
    model: resolvedModelName,
    cwd: getWorkspaceCwd(),
    sessionDir: getSessionDir(),
  };
}
