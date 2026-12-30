import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type AgentSession,
  createAgentSession,
  createMcpExtension,
  createToolSearchExtension,
  DefaultResourceLoader,
  getAgentDir,
  getLatestCompactionEntry,
  type InlineExtension,
  SessionManager,
  type SessionTreeNode,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import {
  type ChatImageAttachment,
  type ChatMessage,
  type ChatToolActivity,
  type CodingPromptMode,
  type CompactionSummaryInfo,
  type CompactResponse,
  type McpServersResponse,
  type ModelOption,
  type ModelsResponse,
  type NavigateTreeResponse,
  type SessionContextUsage,
  type SessionDetail,
  type SessionSummary,
  type SessionTreeNodeItem,
  type SessionTreeNodeKind,
  type SessionTreeResponse,
  transformCodingSystemPrompt,
  type UpdateMcpServerRequest,
  type UpdateSkillsRequest,
  type UpdateWorkspaceRequest,
  type WorkspaceFilesResponse,
  type WorkspaceProject,
  type WorkspaceResponse,
  type WorkspaceSkillsResponse,
} from "@squared-of-pi/shared";
import {
  createRepoMapTool,
  createWebFetchTool,
  createWebSearchTool,
  createWowMapTool,
} from "@squared-of-pi/tools";
import { expandHomeDir } from "./git-diff.js";
import { logSessionInit } from "./logger.js";
import { listMcpServers, updateUserMcpServer } from "./mcp-config.js";
import { runManager } from "./run-manager.js";
import {
  extractSubagentMetadataFromEntries,
  getRolePromptAddendum,
  getRoleToolPolicy,
  isValidSubagentRole,
  SUBAGENT_CUSTOM_ENTRY_TYPE,
  type SubagentMetadata,
  subagentManager,
} from "./subagent-manager.js";
import { createSubagentTools } from "./subagent-tools.js";
import { composeSwarmRolePrompt } from "./swarm/role-prompts.js";
import {
  extractSwarmMetadataFromEntries,
  SWARM_CUSTOM_ENTRY_TYPE,
  swarmManager,
  type SwarmSessionContext,
} from "./swarm/swarm-manager.js";
import {
  createRootSwarmTools,
  createSwarmOrchestratorTools,
  createSwarmWorkerTools,
} from "./swarm/swarm-tools.js";
import { loadWorkflowPlugin } from "./swarm/workflow-loader.js";
import { taskManager } from "./task-manager.js";
import { createBackgroundTaskTools } from "./task-tools.js";
import {
  detectMultiProjectStack,
  detectWorkspaceStack,
  getBuiltinSkillsDir,
  matchWorkspaceSkills,
} from "./skill-matcher.js";

const DEFAULT_TITLE = "新对话";

const defaultWorkspaceDir = path.resolve(
  process.env.PI_CWD ?? path.resolve(import.meta.dirname, "../../.."),
);

let activeWorkspaceProjects: string[] = [defaultWorkspaceDir];
let activeWorkspaceCwd = defaultWorkspaceDir;

export function computeCommonAncestorDir(paths: readonly string[]): string {
  if (paths.length === 0) return defaultWorkspaceDir;
  const resolved = paths.map((p) => path.resolve(p));
  if (resolved.length === 1) return resolved[0]!;

  const splitAll = resolved.map((p) => p.split(path.sep));
  const minLen = Math.min(...splitAll.map((parts) => parts.length));
  const common: string[] = [];

  for (let i = 0; i < minLen; i++) {
    const seg = splitAll[0]![i]!;
    if (splitAll.every((parts) => parts[i] === seg)) {
      common.push(seg);
    } else {
      break;
    }
  }

  if (common.length === 0) return path.sep;
  if (common.length === 1 && common[0] === "") return path.sep;
  return common.join(path.sep);
}

export function getWorkspaceCwd(): string {
  return activeWorkspaceCwd;
}

export function getWorkspaceProjectPaths(): string[] {
  return [...activeWorkspaceProjects];
}

export function getWorkspaceProjects(): WorkspaceProject[] {
  const cwd = activeWorkspaceCwd;
  return activeWorkspaceProjects.map((projectPath) => {
    const rel = path.relative(cwd, projectPath).split(path.sep).join("/");
    return {
      path: projectPath,
      name: path.basename(projectPath) || projectPath,
      relativePath: rel || ".",
      stack: detectWorkspaceStack(projectPath),
    };
  });
}

export function getWorkspaceInfo(): WorkspaceResponse {
  return {
    cwd: activeWorkspaceCwd,
    projects: getWorkspaceProjects(),
  };
}

function getWorkspaceOverrideKey(): string {
  return activeWorkspaceProjects.join("|");
}

const PROJECT_CONTEXT_CANDIDATES = [
  "AGENTS.override.md",
  "AGENTS.md",
  "AGENTS.MD",
  "CLAUDE.md",
  "CLAUDE.MD",
] as const;

export function findProjectContextFile(projectPath: string): string | null {
  for (const filename of PROJECT_CONTEXT_CANDIDATES) {
    const fullPath = path.join(projectPath, filename);
    try {
      if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
        return filename;
      }
    } catch {
      // Ignore permission or broken symlink errors
    }
  }
  return null;
}

export function buildWorkspaceProjectsPromptBlock(
  projects: readonly WorkspaceProject[],
): string {
  if (projects.length <= 1) return "";
  let hasRules = false;
  const lines = projects.map((p) => {
    const stackStr = p.stack.length > 0 ? p.stack.join(", ") : "unknown";
    const contextFile = findProjectContextFile(p.path);
    let rulesSuffix = "";
    if (contextFile) {
      hasRules = true;
      const normalizedRel = p.relativePath
        .replaceAll("\\", "/")
        .replace(/\/+$/, "");
      const rulesPath =
        !normalizedRel || normalizedRel === "."
          ? contextFile
          : `${normalizedRel}/${contextFile}`;
      rulesSuffix = ` [rules: ${rulesPath}]`;
    }
    return `- ${p.name} (path: "${p.relativePath}", stack: ${stackStr})${rulesSuffix}`;
  });
  const blockLines = [
    "<workspace_projects>",
    'Active workspace projects (focus ONLY on these selected projects; call repo_map(path="<rel>") / wow_map(path="<rel>") per project instead of scanning "." blindly):',
    ...lines,
  ];
  if (hasRules) {
    blockLines.push(
      "Before modifying or deeply analyzing a project that lists a [rules: ...] file, read that file first with `read` to follow project-specific conventions.",
    );
  }
  blockLines.push("</workspace_projects>");
  return blockLines.join("\n");
}

function validateDirectoryPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    throw new Error("工作目录路径不能为空");
  }
  const resolved = path.resolve(expandHomeDir(trimmed));
  if (!fs.existsSync(resolved)) {
    throw new Error(`目录不存在: ${resolved}`);
  }
  if (!fs.statSync(resolved).isDirectory()) {
    throw new Error(`目标路径不是目录: ${resolved}`);
  }
  return resolved;
}

export async function setWorkspaceProjects(
  input: UpdateWorkspaceRequest,
): Promise<WorkspaceResponse> {
  const rawList =
    Array.isArray(input.projects) && input.projects.length > 0
      ? input.projects
      : input.cwd
        ? [input.cwd]
        : [];

  if (rawList.length === 0) {
    throw new Error("至少选择一个工作目录");
  }

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawList) {
    const resolved = validateDirectoryPath(raw);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      deduped.push(resolved);
    }
  }

  const nextCwd = computeCommonAncestorDir(deduped);
  const targetSessionId = input.sessionId?.trim() || undefined;
  const unchanged =
    !targetSessionId &&
    nextCwd === activeWorkspaceCwd &&
    deduped.length === activeWorkspaceProjects.length &&
    deduped.every((p, i) => p === activeWorkspaceProjects[i]);

  if (unchanged) {
    return getWorkspaceInfo();
  }

  if (targetSessionId) {
    const existingSession = await getOrOpenSession(targetSessionId);
    if (existingSession) {
      existingSession.sessionManager.appendCustomEntry(
        WORKSPACE_CUSTOM_ENTRY_TYPE,
        { projects: deduped },
      );
    }
    sessionProjectsMap.set(targetSessionId, deduped);
  }

  await disposeCachedSessions();
  activeWorkspaceProjects = deduped;
  activeWorkspaceCwd = nextCwd;
  resolvedModelName = null;
  savePersistedWorkspaceState();

  console.log(
    `\x1b[36m[workspace]\x1b[0m switched cwd -> ${activeWorkspaceCwd} (projects=${activeWorkspaceProjects.map((p) => path.basename(p)).join(", ")}${targetSessionId ? `, session=${targetSessionId.slice(0, 8)}` : ""})`,
  );
  return getWorkspaceInfo();
}

export async function setWorkspaceCwd(nextCwd: string): Promise<string> {
  const res = await setWorkspaceProjects({ cwd: nextCwd });
  return res.cwd;
}

interface PersistedWorkspaceState {
  projects?: string[];
  activeProvider?: string;
  activeModelId?: string;
  sessionProjects?: Record<string, string[]>;
  sessionMeta?: Record<string, SubagentMetadata>;
}

const WORKSPACE_STATE_FILENAME = "workspace-state.json";
const WORKSPACE_CUSTOM_ENTRY_TYPE = "squared_of_pi:workspace";
const sessionProjectsMap = new Map<string, string[]>();
const sessionMetaMap = new Map<string, SubagentMetadata>();

function extractProjectsFromEntries(
  entries: ReadonlyArray<unknown>,
): string[] | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const raw = entries[i] as Record<string, unknown> | undefined;
    if (
      raw &&
      raw.type === "custom" &&
      raw.customType === WORKSPACE_CUSTOM_ENTRY_TYPE &&
      raw.data &&
      typeof raw.data === "object"
    ) {
      const list = (raw.data as Record<string, unknown>).projects;
      if (Array.isArray(list)) {
        const valid = filterValidDirs(
          list.filter((x): x is string => typeof x === "string"),
        );
        if (valid.length > 0) return valid;
      }
    }
  }
  return null;
}

function getWorkspaceStatePath(): string {
  return path.join(getSessionDir(), WORKSPACE_STATE_FILENAME);
}

function savePersistedWorkspaceState(): void {
  try {
    const state: PersistedWorkspaceState = {
      projects: activeWorkspaceProjects,
      activeProvider,
      activeModelId,
      sessionProjects: Object.fromEntries(sessionProjectsMap.entries()),
      sessionMeta: Object.fromEntries(sessionMetaMap.entries()),
    };
    fs.writeFileSync(
      getWorkspaceStatePath(),
      `${JSON.stringify(state, null, 2)}\n`,
      "utf8",
    );
  } catch {
    // Ignore persistence failures so runtime operations never break
  }
}

function filterValidDirs(paths: readonly string[]): string[] {
  const valid: string[] = [];
  const seen = new Set<string>();
  for (const p of paths) {
    if (typeof p !== "string" || !p.trim()) continue;
    const resolved = path.resolve(expandHomeDir(p.trim()));
    if (
      !seen.has(resolved) &&
      fs.existsSync(resolved) &&
      fs.statSync(resolved).isDirectory()
    ) {
      seen.add(resolved);
      valid.push(resolved);
    }
  }
  return valid;
}

function loadPersistedWorkspaceState(): void {
  try {
    const filePath = getWorkspaceStatePath();
    if (!fs.existsSync(filePath)) return;
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as PersistedWorkspaceState;

    if (parsed.sessionProjects && typeof parsed.sessionProjects === "object") {
      for (const [sid, list] of Object.entries(parsed.sessionProjects)) {
        if (!Array.isArray(list)) continue;
        const valid = filterValidDirs(list);
        if (valid.length > 0) {
          sessionProjectsMap.set(sid, valid);
        }
      }
    }

    if (parsed.sessionMeta && typeof parsed.sessionMeta === "object") {
      for (const [sid, meta] of Object.entries(parsed.sessionMeta)) {
        if (
          meta &&
          typeof meta === "object" &&
          typeof meta.parentSessionId === "string" &&
          meta.parentSessionId.trim() &&
          isValidSubagentRole(meta.role) &&
          typeof meta.title === "string"
        ) {
          sessionMetaMap.set(sid, {
            parentSessionId: meta.parentSessionId.trim(),
            role: meta.role,
            title: meta.title.trim() || meta.role,
            depth: typeof meta.depth === "number" && meta.depth >= 1 ? meta.depth : 1,
          });
        }
      }
    }

    // Skip restoring active workspace when PI_CWD is explicitly set via env
    if (
      !process.env.PI_CWD &&
      Array.isArray(parsed.projects) &&
      parsed.projects.length > 0
    ) {
      const valid = filterValidDirs(parsed.projects);
      if (valid.length > 0) {
        activeWorkspaceProjects = valid;
        activeWorkspaceCwd = computeCommonAncestorDir(valid);
      }
    }

    if (
      typeof parsed.activeProvider === "string" &&
      parsed.activeProvider.trim() &&
      typeof parsed.activeModelId === "string" &&
      parsed.activeModelId.trim()
    ) {
      activeProvider = parsed.activeProvider.trim();
      activeModelId = parsed.activeModelId.trim();
    }
  } catch {
    // Fall back cleanly to defaults if state file is missing or corrupt
  }
}

function resolveSessionProjects(
  sessionId: string,
  fallbackCwd?: string,
  entries?: ReadonlyArray<unknown>,
): string[] | null {
  if (entries) {
    const fromJsonl = extractProjectsFromEntries(entries);
    if (fromJsonl && fromJsonl.length > 0) return fromJsonl;
  }
  const saved = sessionProjectsMap.get(sessionId);
  if (saved) {
    const valid = filterValidDirs(saved);
    if (valid.length > 0) return valid;
  }
  if (fallbackCwd) {
    const valid = filterValidDirs([fallbackCwd]);
    if (valid.length > 0) return valid;
  }
  return null;
}

function syncWorkspaceToSession(session: AgentSession): void {
  const targetProjects = resolveSessionProjects(
    session.sessionId,
    session.sessionManager.getCwd(),
    session.sessionManager.getEntries(),
  );
  if (!targetProjects || targetProjects.length === 0) return;

  const nextCwd = computeCommonAncestorDir(targetProjects);
  const unchanged =
    nextCwd === activeWorkspaceCwd &&
    targetProjects.length === activeWorkspaceProjects.length &&
    targetProjects.every((p, i) => p === activeWorkspaceProjects[i]);

  if (unchanged) return;

  activeWorkspaceProjects = targetProjects;
  activeWorkspaceCwd = nextCwd;
  savePersistedWorkspaceState();
  console.log(
    `\x1b[36m[workspace]\x1b[0m synced to session ${session.sessionId.slice(0, 8)} -> ${activeWorkspaceCwd} (projects=${activeWorkspaceProjects.map((p) => path.basename(p)).join(", ")})`,
  );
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
let activeProvider = process.env.PI_PROVIDER ?? "deepseek";
let activeModelId = process.env.PI_MODEL ?? "deepseek-flash";
let resolvedModelName: string | null = null;

loadPersistedWorkspaceState();

async function disposeCachedSessions(): Promise<void> {
  for (const [id, entry] of sessionCache.entries()) {
    if (runManager.isSessionRunning(id)) {
      continue;
    }
    await entry.session.abort();
    entry.session.dispose();
    sessionCache.delete(id);
  }
  loggedInitOnce = false;
}

export function collectAdditionalSkillDirs(
  projectPaths: readonly string[],
): string[] {
  const dirs: string[] = [];
  const seen = new Set<string>();
  const addIfDir = (candidate: string) => {
    const resolved = path.resolve(candidate);
    if (seen.has(resolved)) return;
    try {
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        seen.add(resolved);
        dirs.push(resolved);
      }
    } catch {
      // ignore unreadable directory
    }
  };

  // 1. Built-in server skills
  addIfDir(getBuiltinSkillsDir());

  // 2. Project-local .pi/skills and .agents/skills
  for (const projectPath of projectPaths) {
    for (const rel of [".pi/skills", ".agents/skills"]) {
      addIfDir(path.join(projectPath, rel));
    }
  }

  // 3. Installed plugin skill dirs under ~/.gemini/config/plugins/<plugin>/skills
  const pluginsRoot = path.join(os.homedir(), ".gemini", "config", "plugins");
  try {
    if (fs.existsSync(pluginsRoot) && fs.statSync(pluginsRoot).isDirectory()) {
      const entries = fs
        .readdirSync(pluginsRoot, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        addIfDir(path.join(pluginsRoot, entry.name, "skills"));
      }
    }
  } catch {
    // ignore unreadable plugins dir
  }

  // 4. Optional PI_EXTRA_SKILL_DIRS env var (split by path.delimiter or comma)
  const extraRaw = process.env.PI_EXTRA_SKILL_DIRS?.trim();
  if (extraRaw) {
    const splitRegex = new RegExp(`[${path.delimiter},]+`);
    for (const rawEntry of extraRaw.split(splitRegex)) {
      const trimmed = rawEntry.trim();
      if (!trimmed) continue;
      addIfDir(expandHomeDir(trimmed));
    }
  }

  return dirs;
}

async function discoverSkillsForWorkspace(
  cwd: string,
  projectPaths: readonly string[],
) {
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir: getAgentDir(),
    additionalSkillPaths: collectAdditionalSkillDirs(projectPaths),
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
  const projectPaths = getWorkspaceProjectPaths();
  const discovered = await discoverSkillsForWorkspace(cwd, projectPaths);
  return matchWorkspaceSkills(
    projectPaths,
    discovered,
    manualSkillOverrides.get(getWorkspaceOverrideKey()),
    getBuiltinSkillsDir(),
    cwd,
  );
}

export async function updateWorkspaceSkills(
  req: UpdateSkillsRequest,
): Promise<WorkspaceSkillsResponse> {
  const key = getWorkspaceOverrideKey();
  if (req.resetToAuto) {
    manualSkillOverrides.delete(key);
  } else if (Array.isArray(req.enabledNames)) {
    manualSkillOverrides.set(
      key,
      new Set(req.enabledNames.map((n) => n.trim()).filter(Boolean)),
    );
  }

  await disposeCachedSessions();
  return getWorkspaceSkills();
}

export function getWorkspaceMcpServers(): McpServersResponse {
  const cwd = getWorkspaceCwd();
  const toolNames = new Set<string>();
  for (const entry of sessionCache.values()) {
    for (const tool of entry.session.getAllTools()) {
      toolNames.add(tool.name);
    }
  }
  return listMcpServers(cwd, Array.from(toolNames));
}

export async function updateWorkspaceMcpServer(
  name: string,
  patch: UpdateMcpServerRequest,
): Promise<McpServersResponse> {
  updateUserMcpServer(name, patch);
  await disposeCachedSessions();
  return getWorkspaceMcpServers();
}

async function applyPreferredModel(session: AgentSession): Promise<void> {
  const preferredModel = session.modelRuntime.getModel(
    activeProvider,
    activeModelId,
  );
  if (preferredModel) {
    await session.setModel(preferredModel);
  }
  resolvedModelName = session.model
    ? `${session.model.provider}/${session.model.id}`
    : null;
}

async function withModelRuntimeSession<T>(
  fn: (session: AgentSession) => Promise<T>,
): Promise<T> {
  const firstCached = sessionCache.values().next().value;
  if (firstCached) {
    return fn(firstCached.session);
  }
  const cwd = getWorkspaceCwd();
  const { session } = await createAgentSession({
    cwd,
    sessionManager: SessionManager.inMemory(cwd),
  });
  try {
    await applyPreferredModel(session);
    return await fn(session);
  } finally {
    session.dispose();
  }
}

export async function listAvailableModels(): Promise<ModelsResponse> {
  return withModelRuntimeSession(async (session) => {
    const available = await session.modelRuntime.getAvailable();
    const models: ModelOption[] = available.map((m) => ({
      provider: String(m.provider),
      id: m.id,
      name: m.name || m.id,
      contextWindow: m.contextWindow,
      reasoning: Boolean(m.reasoning),
    }));

    models.sort((a, b) => {
      const aFull = `${a.provider}/${a.id}`;
      const bFull = `${b.provider}/${b.id}`;
      if (aFull === resolvedModelName) return -1;
      if (bFull === resolvedModelName) return 1;
      if (a.provider !== b.provider) return a.provider.localeCompare(b.provider);
      return a.id.localeCompare(b.id);
    });

    const active =
      resolvedModelName ??
      (session.model ? `${session.model.provider}/${session.model.id}` : null);

    return {
      activeModel: active,
      models,
    };
  });
}

export async function switchModel(
  provider: string,
  modelId: string,
  sessionId?: string,
): Promise<ModelsResponse> {
  const cleanProvider = provider.trim();
  const cleanModelId = modelId.trim();
  if (!cleanProvider || !cleanModelId) {
    throw new Error("provider and modelId are required");
  }

  await withModelRuntimeSession(async (probe) => {
    const found = probe.modelRuntime.getModel(cleanProvider, cleanModelId);
    if (!found) {
      throw new Error(`Model not found: ${cleanProvider}/${cleanModelId}`);
    }
    const available = await probe.modelRuntime.getAvailable();
    const isAvailable = available.some(
      (m) => String(m.provider) === cleanProvider && m.id === cleanModelId,
    );
    if (!isAvailable) {
      throw new Error(
        `Model has no configured credentials: ${cleanProvider}/${cleanModelId}`,
      );
    }
  });

  activeProvider = cleanProvider;
  activeModelId = cleanModelId;
  resolvedModelName = `${cleanProvider}/${cleanModelId}`;
  savePersistedWorkspaceState();

  if (sessionId && !runManager.isSessionRunning(sessionId)) {
    const targetSession = await getOrOpenSession(sessionId);
    if (targetSession) {
      const targetModel = targetSession.modelRuntime.getModel(
        cleanProvider,
        cleanModelId,
      );
      if (targetModel) {
        await targetSession.setModel(targetModel);
      }
    }
  }

  for (const [id, entry] of sessionCache.entries()) {
    if (runManager.isSessionRunning(id)) {
      continue;
    }
    const targetModel = entry.session.modelRuntime.getModel(
      cleanProvider,
      cleanModelId,
    );
    if (targetModel) {
      await entry.session.setModel(targetModel);
    }
  }

  console.log(`\x1b[36m[model]\x1b[0m switched -> ${resolvedModelName}`);
  return listAvailableModels();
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
  projects: readonly WorkspaceProject[],
  mode: CodingPromptMode,
  options?: { enableMcp?: boolean; roleAddendum?: string },
): Promise<DefaultResourceLoader> {
  const projectPaths = projects.map((p) => p.path);
  const projectsBlock = buildWorkspaceProjectsPromptBlock(projects);
  const enableMcp = options?.enableMcp ?? true;
  const roleAddendum = options?.roleAddendum;

  const extensionFactories: InlineExtension[] = [];

  if (enableMcp) {
    extensionFactories.push(
      { name: "tool-search", factory: createToolSearchExtension() },
      { name: "mcp", factory: createMcpExtension() },
    );
  }

  if (mode !== "default" || projectsBlock || roleAddendum) {
    extensionFactories.push({
      name: "server-coding-prompt",
      factory: (pi) => {
        pi.on("before_agent_start", (event) => {
          let next =
            mode === "default"
              ? event.systemPrompt
              : transformCodingSystemPrompt(event.systemPrompt, mode);
          if (projectsBlock) {
            next = `${next}\n\n${projectsBlock}`;
          }
          if (roleAddendum) {
            next = `${next}\n\n${roleAddendum}`;
          }
          return { systemPrompt: next };
        });
      },
    });
  }

  const manualOverride = manualSkillOverrides.get(getWorkspaceOverrideKey());

  const loader = new DefaultResourceLoader({
    cwd,
    agentDir: getAgentDir(),
    additionalSkillPaths: collectAdditionalSkillDirs(projectPaths),
    skillsOverride: ({ skills, diagnostics }) => {
      const matched = matchWorkspaceSkills(
        projectPaths,
        skills,
        manualOverride,
        getBuiltinSkillsDir(),
        cwd,
      );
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

function buildCustomTools(
  cwd: string,
  projectPaths: readonly string[],
  sessionId?: string,
  subagentMeta?: SubagentMetadata,
  swarmContext?: SwarmSessionContext,
) {
  const tools = [
    createRepoMapTool(cwd),
    createWebFetchTool(),
    createWebSearchTool(),
  ];
  if (detectMultiProjectStack(projectPaths).includes("wow")) {
    tools.push(createWowMapTool(cwd));
  }

  const effectiveRole =
    swarmContext && swarmContext.role !== "orchestrator"
      ? swarmContext.role
      : subagentMeta?.role;
  const policy = effectiveRole
    ? getRoleToolPolicy(
        effectiveRole,
        tools.map((t) => t.name),
      )
    : null;

  const includeBgTasks =
    Boolean(sessionId) &&
    (swarmContext?.role === "orchestrator" ||
      !policy ||
      policy.includeBackgroundTaskTools);

  if (sessionId && includeBgTasks) {
    tools.push(
      ...createBackgroundTaskTools(sessionId, cwd, (notificationText) => {
        void runManager
          .notifySession(sessionId, notificationText, () =>
            getOrOpenSession(sessionId),
          )
          .catch((err) => {
            console.error(
              `[task-wakeup] failed to notify session ${sessionId}:`,
              err,
            );
          });
      }),
    );
  }

  // Depth limit (depth <= 1): ONLY root non-swarm sessions receive subagent & start_swarm tools
  if (sessionId && !subagentMeta && !swarmContext) {
    tools.push(...createSubagentTools(sessionId));
    tools.push(...createRootSwarmTools(sessionId));
  } else if (swarmContext) {
    if (swarmContext.role === "orchestrator") {
      tools.push(...createSwarmOrchestratorTools(swarmContext.swarmId));
    } else {
      tools.push(
        ...createSwarmWorkerTools(
          swarmContext.swarmId,
          swarmContext.memberName,
        ),
      );
    }
  }

  return tools;
}

function buildWorkspaceProjectsForPaths(
  cwd: string,
  projectPaths: readonly string[],
): WorkspaceProject[] {
  return projectPaths.map((projectPath) => {
    const rel = path.relative(cwd, projectPath).split(path.sep).join("/");
    return {
      path: projectPath,
      name: path.basename(projectPath) || projectPath,
      relativePath: rel || ".",
      stack: detectWorkspaceStack(projectPath),
    };
  });
}

function createServerSettingsManager(cwd: string): SettingsManager {
  const settingsManager = SettingsManager.create(cwd, getAgentDir());
  settingsManager.applyOverrides({
    retry: {
      enabled: true,
      maxRetries: 5,
      baseDelayMs: 2000,
    },
  });
  return settingsManager;
}

async function initSessionFromManager(
  sessionManager: SessionManager,
  overrideProjectPaths?: readonly string[],
  options?: {
    subagentMeta?: SubagentMetadata;
    swarmContext?: SwarmSessionContext;
    overrideModel?: { provider: string; modelId: string };
  },
): Promise<AgentSession> {
  const projectPaths =
    overrideProjectPaths && overrideProjectPaths.length > 0
      ? [...overrideProjectPaths]
      : getWorkspaceProjectPaths();
  const cwd =
    overrideProjectPaths && overrideProjectPaths.length > 0
      ? computeCommonAncestorDir(projectPaths)
      : getWorkspaceCwd();
  const projects = buildWorkspaceProjectsForPaths(cwd, projectPaths);
  const promptMode = getPromptMode();
  const settingsManager = createServerSettingsManager(cwd);
  const subagentMeta = options?.subagentMeta;
  const swarmContext = options?.swarmContext;
  const customTools = buildCustomTools(
    cwd,
    projectPaths,
    sessionManager.getSessionId(),
    subagentMeta,
    swarmContext,
  );
  const customToolNames = customTools.map((t) => t.name);

  let toolAllowlist: string[] | undefined;
  let toolDenylist: string[] | undefined;
  let enableMcp = true;
  let roleAddendum: string | undefined;

  if (swarmContext?.role === "orchestrator") {
    toolAllowlist = ["read", "grep", "find", "ls", "bash", ...customToolNames];
    toolDenylist = [
      "edit",
      "write",
      "start_swarm",
      "list_workflows",
      "spawn_subagent",
      "message_subagent",
      "manage_subagents",
    ];
    enableMcp = false;
    roleAddendum = composeSwarmRolePrompt({
      swarmId: swarmContext.swarmId,
      memberName: swarmContext.memberName,
      role: "orchestrator",
      workflowId: swarmContext.workflowId,
      workflowInstructions: swarmContext.workflowInstructions,
      workflowRolePrompt: swarmContext.workflowRolePrompt,
    });
  } else if (swarmContext) {
    const policy = getRoleToolPolicy(swarmContext.role, customToolNames);
    toolAllowlist = policy.tools;
    toolDenylist = [...policy.excludeTools, "start_swarm", "list_workflows"];
    enableMcp = policy.enableMcp;
    roleAddendum = composeSwarmRolePrompt({
      swarmId: swarmContext.swarmId,
      memberName: swarmContext.memberName,
      role: swarmContext.role,
      workflowId: swarmContext.workflowId,
      workflowRolePrompt: swarmContext.workflowRolePrompt,
    });
  } else if (subagentMeta) {
    const policy = getRoleToolPolicy(subagentMeta.role, customToolNames);
    toolAllowlist = policy.tools;
    toolDenylist = [...policy.excludeTools, "start_swarm", "list_workflows"];
    enableMcp = policy.enableMcp;
    roleAddendum = getRolePromptAddendum(subagentMeta.role, subagentMeta.title);
  }

  const resourceLoader = await createServerResourceLoader(
    cwd,
    projects,
    promptMode,
    {
      enableMcp,
      roleAddendum,
    },
  );
  const { session } = await createAgentSession({
    cwd,
    sessionManager,
    settingsManager,
    resourceLoader,
    ...(toolAllowlist ? { tools: toolAllowlist } : {}),
    ...(toolDenylist ? { excludeTools: toolDenylist } : {}),
    customTools,
  });
  await session.bindExtensions({});
  if (options?.overrideModel) {
    const chosen = session.modelRuntime.getModel(
      options.overrideModel.provider,
      options.overrideModel.modelId,
    );
    if (chosen) {
      await session.setModel(chosen);
    } else {
      await applyPreferredModel(session);
    }
  } else {
    await applyPreferredModel(session);
  }

  if (!loggedInitOnce) {
    loggedInitOnce = true;
    logSessionInit(
      session,
      cwd,
      promptMode,
      buildWorkspaceProjectsPromptBlock(projects),
    );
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

function extractImagesFromContent(content: unknown): ChatImageAttachment[] {
  if (!Array.isArray(content)) return [];
  const images: ChatImageAttachment[] = [];
  for (const block of content) {
    if (
      block &&
      typeof block === "object" &&
      (block as Record<string, unknown>).type === "image"
    ) {
      const b = block as Record<string, unknown>;
      if (typeof b.data === "string" && typeof b.mimeType === "string") {
        images.push({ data: b.data, mimeType: b.mimeType });
      }
    }
  }
  return images;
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
      const images = extractImagesFromContent(raw.content);
      result.push({
        id: `hist-u-${i}`,
        role: "user",
        content: text,
        ...(images.length > 0 ? { images } : {}),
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

  const runState = runManager.getRunSummary(session.sessionId);
  const subMeta = sessionMetaMap.get(session.sessionId);
  const swarmMeta = swarmManager.getMemberMetadataBySessionId(
    session.sessionId,
  );
  const fallbackSwarm = !swarmMeta
    ? extractSwarmMetadataFromEntries(session.sessionManager.getEntries())
    : null;

  const swarmFields = swarmMeta
    ? {
        swarmId: swarmMeta.swarmId,
        swarmMemberName: swarmMeta.memberName,
        swarmRole: swarmMeta.role,
        swarmTitle: swarmMeta.swarmTitle,
        ...(swarmMeta.parentSessionId
          ? { parentSessionId: swarmMeta.parentSessionId }
          : {}),
      }
    : fallbackSwarm
      ? {
          swarmId: fallbackSwarm.swarmId,
          swarmMemberName: fallbackSwarm.memberName,
          swarmRole: fallbackSwarm.role,
        }
      : {};

  return {
    id: session.sessionId,
    title:
      subMeta?.title ||
      (swarmMeta ? `@${swarmMeta.memberName} · ${swarmMeta.swarmTitle}` : "") ||
      (fallbackSwarm ? `@${fallbackSwarm.memberName}` : "") ||
      summarizeTitle(session.sessionName || firstText),
    createdAt: cached?.createdAt ?? new Date().toISOString(),
    updatedAt: cached?.updatedAt ?? new Date().toISOString(),
    messageCount: userAndAssistantCount,
    cwd: session.sessionManager.getCwd() || getWorkspaceCwd(),
    ...(runState ? { runState } : {}),
    ...(subMeta
      ? {
          parentSessionId: subMeta.parentSessionId,
          subagentRole: subMeta.role,
          subagentTitle: subMeta.title,
        }
      : {}),
    ...swarmFields,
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
  const boundProjects = [...activeWorkspaceProjects];
  session.sessionManager.appendCustomEntry(WORKSPACE_CUSTOM_ENTRY_TYPE, {
    projects: boundProjects,
  });
  sessionProjectsMap.set(session.sessionId, boundProjects);
  savePersistedWorkspaceState();
  return { session, summary: buildSessionSummary(session) };
}

export async function getOrOpenSession(
  sessionId: string,
): Promise<AgentSession | null> {
  const cached = sessionCache.get(sessionId);
  if (cached) return cached.session;

  const cwd = getWorkspaceCwd();
  const sessionDir = getSessionDir();
  let filePath = SessionManager.findById(cwd, sessionId, sessionDir);
  let headerCwd: string | undefined = cwd;

  if (!filePath) {
    const all = await SessionManager.listAll(sessionDir);
    const match = all.find((info) => info.id === sessionId);
    if (!match) return null;
    filePath = match.path;
    headerCwd = match.cwd || cwd;
  }

  const probeManager = SessionManager.open(filePath, sessionDir, headerCwd);
  const entries = probeManager.getEntries();
  const targetProjects = resolveSessionProjects(
    sessionId,
    probeManager.getCwd() || headerCwd,
    entries,
  );
  const subagentMeta =
    extractSubagentMetadataFromEntries(entries) ??
    sessionMetaMap.get(sessionId);
  if (subagentMeta && !sessionMetaMap.has(sessionId)) {
    sessionMetaMap.set(sessionId, subagentMeta);
    savePersistedWorkspaceState();
  }

  // Reconstruct Swarm context on reopen (e.g. Resume or Approval after restart)
  const swarmLookup = swarmManager.getMemberMetadataBySessionId(sessionId);
  const jsonlSwarm = extractSwarmMetadataFromEntries(entries);
  let swarmContext: SwarmSessionContext | undefined;
  if (swarmLookup || jsonlSwarm) {
    const swarmId = swarmLookup?.swarmId ?? jsonlSwarm!.swarmId;
    const memberName = swarmLookup?.memberName ?? jsonlSwarm!.memberName;
    const role = swarmLookup?.role ?? jsonlSwarm!.role;
    const workflowId = swarmLookup?.workflowId ?? jsonlSwarm!.workflowId;
    const plugin = loadWorkflowPlugin(workflowId);
    const workflowInstructions =
      role === "orchestrator" ? plugin?.instructions : undefined;
    const workflowRolePrompt = plugin?.rolePrompts[role];
    swarmContext = {
      swarmId,
      memberName,
      role,
      workflowId,
      ...(workflowInstructions ? { workflowInstructions } : {}),
      ...(workflowRolePrompt ? { workflowRolePrompt } : {}),
    };
  }

  const openCwd = targetProjects
    ? computeCommonAncestorDir(targetProjects)
    : cwd;

  const manager =
    openCwd === probeManager.getCwd()
      ? probeManager
      : SessionManager.open(filePath, sessionDir, openCwd);
  return initSessionFromManager(manager, targetProjects ?? undefined, {
    subagentMeta,
    swarmContext,
  });
}

export async function listSessions(): Promise<SessionSummary[]> {
  const sessionDir = getSessionDir();
  const persisted = await SessionManager.listAll(sessionDir);

  const byId = new Map<string, SessionSummary>();
  for (const info of persisted) {
    const runState = runManager.getRunSummary(info.id);
    const subMeta = sessionMetaMap.get(info.id);
    const swarmMeta = swarmManager.getMemberMetadataBySessionId(info.id);
    let fallbackSwarm: ReturnType<typeof extractSwarmMetadataFromEntries> =
      null;
    if (!swarmMeta && !subMeta && info.path && fs.existsSync(info.path)) {
      try {
        const raw = fs.readFileSync(info.path, "utf8");
        if (raw.includes(SWARM_CUSTOM_ENTRY_TYPE)) {
          const parsedEntries = raw
            .split("\n")
            .filter((l) => l.includes(SWARM_CUSTOM_ENTRY_TYPE))
            .map((l) => {
              try {
                return JSON.parse(l) as unknown;
              } catch {
                return null;
              }
            })
            .filter(Boolean);
          fallbackSwarm = extractSwarmMetadataFromEntries(parsedEntries);
        }
      } catch {
        // Ignore unreadable JSONL file
      }
    }

    const swarmFields = swarmMeta
      ? {
          swarmId: swarmMeta.swarmId,
          swarmMemberName: swarmMeta.memberName,
          swarmRole: swarmMeta.role,
          swarmTitle: swarmMeta.swarmTitle,
          ...(swarmMeta.parentSessionId
            ? { parentSessionId: swarmMeta.parentSessionId }
            : {}),
        }
      : fallbackSwarm
        ? {
            swarmId: fallbackSwarm.swarmId,
            swarmMemberName: fallbackSwarm.memberName,
            swarmRole: fallbackSwarm.role,
          }
        : {};

    byId.set(info.id, {
      id: info.id,
      title:
        subMeta?.title ||
        (swarmMeta
          ? `@${swarmMeta.memberName} · ${swarmMeta.swarmTitle}`
          : "") ||
        (fallbackSwarm ? `@${fallbackSwarm.memberName}` : "") ||
        summarizeTitle(info.name || info.firstMessage),
      createdAt: info.created.toISOString(),
      updatedAt: info.modified.toISOString(),
      messageCount: info.messageCount,
      ...(info.cwd ? { cwd: info.cwd } : {}),
      ...(runState ? { runState } : {}),
      ...(subMeta
        ? {
            parentSessionId: subMeta.parentSessionId,
            subagentRole: subMeta.role,
            subagentTitle: subMeta.title,
          }
        : {}),
      ...swarmFields,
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
        ...(live.runState ? { runState: live.runState } : {}),
        ...(live.parentSessionId
          ? {
              parentSessionId: live.parentSessionId,
              subagentRole: live.subagentRole,
              subagentTitle: live.subagentTitle,
            }
          : {}),
        ...(live.swarmId
          ? {
              swarmId: live.swarmId,
              swarmMemberName: live.swarmMemberName,
              swarmRole: live.swarmRole,
              ...(live.swarmTitle ? { swarmTitle: live.swarmTitle } : {}),
            }
          : {}),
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
  syncWorkspaceToSession(session);
  const allMessages = extractChatMessages(session);
  const committedCount = runManager.getCommittedMessageCount(sessionId);
  const activeRun = runManager.getActiveRunSnapshot(sessionId);
  const messages =
    committedCount !== undefined
      ? allMessages.slice(0, committedCount)
      : allMessages;
  return {
    session: buildSessionSummary(session),
    messages,
    contextUsage: getSessionContextUsage(session),
    latestCompaction: getLatestCompactionInfo(session),
    ...(activeRun ? { activeRun } : {}),
  };
}

function classifyTreeEntry(
  node: SessionTreeNode,
): { keep: boolean; kind: SessionTreeNodeKind; preview: string } {
  const entry = node.entry as unknown as Record<string, unknown>;
  const type = String(entry.type ?? "");

  if (type === "message") {
    const msg = entry.message as Record<string, unknown> | undefined;
    const role = String(msg?.role ?? "");
    if (role === "user") {
      const text = extractTextFromContent(msg?.content).replace(/\s+/g, " ").trim();
      return {
        keep: true,
        kind: "user",
        preview: text ? truncateText(text, 100) : "(empty user message)",
      };
    }
    if (role === "assistant") {
      const text = extractTextFromContent(msg?.content).replace(/\s+/g, " ").trim();
      let toolCount = 0;
      if (Array.isArray(msg?.content)) {
        toolCount = msg.content.filter(
          (b) =>
            Boolean(b) &&
            typeof b === "object" &&
            (b as Record<string, unknown>).type === "toolCall",
        ).length;
      }
      const preview = text
        ? truncateText(text, 100)
        : toolCount > 0
          ? `[${toolCount} tool call${toolCount > 1 ? "s" : ""}]`
          : "(assistant turn)";
      return { keep: true, kind: "assistant", preview };
    }
    if (role === "toolResult") {
      return { keep: false, kind: "toolResult", preview: "" };
    }
    return { keep: false, kind: "other", preview: "" };
  }

  if (type === "compaction") {
    const summary =
      typeof entry.summary === "string"
        ? entry.summary.replace(/\s+/g, " ").trim()
        : "";
    return {
      keep: true,
      kind: "compaction",
      preview: summary ? truncateText(summary, 90) : "Context compacted",
    };
  }

  if (type === "branch_summary") {
    const summary =
      typeof entry.summary === "string"
        ? entry.summary.replace(/\s+/g, " ").trim()
        : "";
    return {
      keep: true,
      kind: "branch_summary",
      preview: summary ? truncateText(summary, 90) : "Branch summary",
    };
  }

  if (type === "model_change") {
    const provider = String(entry.provider ?? "");
    const modelId = String(entry.modelId ?? "");
    return {
      keep: true,
      kind: "model_change",
      preview: `Model -> ${provider}/${modelId}`,
    };
  }

  return { keep: false, kind: "other", preview: "" };
}

function projectSessionTreeNodes(
  nodes: SessionTreeNode[],
  activeBranchIds: ReadonlySet<string>,
  leafId: string | null,
  parentId: string | null,
): SessionTreeNodeItem[] {
  const result: SessionTreeNodeItem[] = [];

  for (const node of nodes) {
    const { keep, kind, preview } = classifyTreeEntry(node);
    if (!keep) {
      // Fold skipped entries (e.g. toolResult, usage, metadata) upward so parent-child structure remains intact
      const hoisted = projectSessionTreeNodes(
        node.children,
        activeBranchIds,
        leafId,
        parentId,
      );
      result.push(...hoisted);
      continue;
    }

    const id = node.entry.id;
    const children = projectSessionTreeNodes(
      node.children,
      activeBranchIds,
      leafId,
      id,
    );
    const isOnActiveBranch = activeBranchIds.has(id);
    const hasActiveChild = children.some((c) => c.isOnActiveBranch);
    const isLeaf = id === leafId || (isOnActiveBranch && !hasActiveChild);

    result.push({
      id,
      parentId,
      kind,
      preview,
      timestamp: node.entry.timestamp,
      isOnActiveBranch,
      isLeaf,
      children,
    });
  }

  return result;
}

export async function getSessionTree(
  sessionId: string,
): Promise<SessionTreeResponse | null> {
  const session = await getOrOpenSession(sessionId);
  if (!session) return null;

  const rawTree = session.sessionManager.getTree();
  const leafId = session.sessionManager.getLeafId();
  const activeBranch = session.sessionManager.getBranch();
  const activeBranchIds = new Set(activeBranch.map((e) => e.id));

  return {
    sessionId,
    leafId,
    roots: projectSessionTreeNodes(rawTree, activeBranchIds, leafId, null),
  };
}

export async function navigateSessionTree(
  sessionId: string,
  targetId: string,
  summarize = false,
): Promise<NavigateTreeResponse | null> {
  if (runManager.isSessionRunning(sessionId)) {
    throw new Error("当前会话正在后台运行，请先停止后再切换分支");
  }
  const session = await getOrOpenSession(sessionId);
  if (!session) return null;

  const cleanTarget = targetId.trim();
  if (!cleanTarget) {
    throw new Error("targetId is required");
  }

  const navResult = await session.navigateTree(cleanTarget, { summarize });
  touchSession(sessionId);

  const detail = await getSessionDetail(sessionId);
  const tree = await getSessionTree(sessionId);
  if (!detail || !tree) return null;

  return {
    detail,
    tree,
    ...(navResult.editorText !== undefined
      ? { editorText: navResult.editorText }
      : {}),
    cancelled: navResult.cancelled,
  };
}

export async function compactSession(
  sessionId: string,
  instructions?: string,
): Promise<CompactResponse> {
  if (runManager.isSessionRunning(sessionId)) {
    throw new Error("当前会话正在后台运行，请等待完成或停止后再压缩");
  }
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

export async function renameSession(
  sessionId: string,
  name: string,
): Promise<SessionSummary | null> {
  const cleanName = name.replace(/\s+/g, " ").trim();
  if (!cleanName) {
    throw new Error("会话名称不能为空");
  }
  if (cleanName.length > 80) {
    throw new Error("会话名称不能超过 80 个字符");
  }
  const session = await getOrOpenSession(sessionId);
  if (!session) return null;
  session.setSessionName(cleanName);
  touchSession(sessionId);
  return buildSessionSummary(session);
}

const SKIP_FILE_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".gradle",
  "target",
  ".pi-sessions",
  ".cache",
  "jobs",
  ".idea",
  ".vscode",
  "__pycache__",
  ".next",
]);

const SKIP_FILENAMES = new Set([
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  ".DS_Store",
]);

const SKIP_BINARY_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".jar",
  ".class",
  ".wasm",
  ".so",
  ".dylib",
  ".exe",
  ".woff",
  ".woff2",
  ".ttf",
]);

const MAX_WALK_FILES = 4000;
const FILE_CACHE_TTL_MS = 15_000;

let workspaceFileCache: {
  key: string;
  ts: number;
  files: string[];
  truncated: boolean;
} | null = null;

export function searchWorkspaceFiles(
  baseCwd: string,
  projectPaths: readonly string[],
  query?: string,
  limit = 40,
): WorkspaceFilesResponse {
  const safeLimit = Math.max(1, Math.min(Math.floor(limit) || 40, 200));
  const resolvedBase = path.resolve(baseCwd);
  const cacheKey = `${resolvedBase}::${projectPaths.join("|")}`;
  const now = Date.now();

  let allFiles: string[];
  let truncated = false;

  if (
    workspaceFileCache &&
    workspaceFileCache.key === cacheKey &&
    now - workspaceFileCache.ts < FILE_CACHE_TTL_MS
  ) {
    allFiles = workspaceFileCache.files;
    truncated = workspaceFileCache.truncated;
  } else {
    allFiles = [];
    const seen = new Set<string>();
    const roots = projectPaths.length > 0 ? projectPaths : [resolvedBase];

    const walk = (dir: string) => {
      if (allFiles.length >= MAX_WALK_FILES) {
        truncated = true;
        return;
      }
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (allFiles.length >= MAX_WALK_FILES) {
          truncated = true;
          return;
        }
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (SKIP_FILE_DIRS.has(entry.name)) continue;
          walk(path.join(dir, entry.name));
        } else if (entry.isFile()) {
          if (SKIP_FILENAMES.has(entry.name)) continue;
          const ext = path.extname(entry.name).toLowerCase();
          if (SKIP_BINARY_EXTS.has(ext)) continue;
          const fullPath = path.join(dir, entry.name);
          const rel = path
            .relative(resolvedBase, fullPath)
            .split(path.sep)
            .join("/");
          if (!rel || rel.startsWith("..") || seen.has(rel)) continue;
          seen.add(rel);
          allFiles.push(rel);
        }
      }
    };

    for (const root of roots) {
      if (fs.existsSync(root) && fs.statSync(root).isDirectory()) {
        walk(path.resolve(root));
      }
    }
    workspaceFileCache = { key: cacheKey, ts: now, files: allFiles, truncated };
  }

  const cleanQ = query?.trim().toLowerCase() ?? "";
  if (!cleanQ) {
    return {
      files: allFiles.slice(0, safeLimit),
      truncated: truncated || allFiles.length > safeLimit,
    };
  }

  const matched: string[] = [];
  for (const file of allFiles) {
    if (file.toLowerCase().includes(cleanQ)) {
      matched.push(file);
      if (matched.length >= safeLimit) break;
    }
  }
  return {
    files: matched,
    truncated: truncated || matched.length >= safeLimit,
  };
}

export function listWorkspaceFiles(
  query?: string,
  limit = 40,
): WorkspaceFilesResponse {
  return searchWorkspaceFiles(
    getWorkspaceCwd(),
    getWorkspaceProjectPaths(),
    query,
    limit,
  );
}

export async function deleteSession(sessionId: string): Promise<boolean> {
  // Cascade delete direct child subagent sessions first
  const childIds: string[] = [];
  for (const [id, meta] of sessionMetaMap.entries()) {
    if (meta.parentSessionId === sessionId) {
      childIds.push(id);
    }
  }
  for (const childId of childIds) {
    await deleteSession(childId);
  }

  taskManager.killSessionTasks(sessionId);
  if (runManager.isSessionRunning(sessionId)) {
    await runManager.abortSessionRun(sessionId);
  }
  runManager.clearSessionRun(sessionId);

  const cached = sessionCache.get(sessionId);
  let filePath = cached?.session.sessionFile;

  if (cached) {
    await cached.session.abort();
    cached.session.dispose();
    sessionCache.delete(sessionId);
  }

  if (!filePath) {
    const sessionDir = getSessionDir();
    filePath = SessionManager.findById(
      getWorkspaceCwd(),
      sessionId,
      sessionDir,
    );
    if (!filePath) {
      const all = await SessionManager.listAll(sessionDir);
      filePath = all.find((info) => info.id === sessionId)?.path;
    }
  }

  let stateChanged = false;
  if (sessionProjectsMap.delete(sessionId)) stateChanged = true;
  if (sessionMetaMap.delete(sessionId)) stateChanged = true;
  if (stateChanged) {
    savePersistedWorkspaceState();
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
  projects: WorkspaceProject[];
  sessionDir: string;
}> {
  const cwd = getWorkspaceCwd();
  const projects = getWorkspaceProjects();

  if (!resolvedModelName) {
    // Lazily inspect model without polluting disk with an empty session
    const projectPaths = projects.map((p) => p.path);
    const promptMode = getPromptMode();
    const resourceLoader = await createServerResourceLoader(
      cwd,
      projects,
      promptMode,
      { enableMcp: false },
    );
    const { session } = await createAgentSession({
      cwd,
      sessionManager: SessionManager.inMemory(cwd),
      resourceLoader,
      customTools: buildCustomTools(cwd, projectPaths),
    });
    await applyPreferredModel(session);
    if (!loggedInitOnce) {
      loggedInitOnce = true;
      logSessionInit(
        session,
        cwd,
        promptMode,
        buildWorkspaceProjectsPromptBlock(projects),
      );
    }
    session.dispose();
  }

  return {
    model: resolvedModelName,
    cwd,
    projects,
    sessionDir: getSessionDir(),
  };
}

runManager.configureHooks({
  extractMessages: (session) => extractChatMessages(session as AgentSession),
  formatToolArgs,
  formatToolResult,
  touchSession,
});

taskManager.configureLogRootDir(getSessionDir);

subagentManager.configureHooks({
  getSession: (id) => getOrOpenSession(id),
  getSessionProjects: (id) =>
    sessionProjectsMap.get(id) ?? [...activeWorkspaceProjects],
  getSessionMeta: (id) => sessionMetaMap.get(id),
  listChildSessionIds: async (parentSessionId) => {
    const ids: string[] = [];
    for (const [id, meta] of sessionMetaMap.entries()) {
      if (meta.parentSessionId === parentSessionId) {
        ids.push(id);
      }
    }
    return ids;
  },
  extractMessages: (session) => extractChatMessages(session),
  createSubagentSession: async ({ meta, projects, model }) => {
    const cwd = computeCommonAncestorDir(projects);
    const manager = SessionManager.create(cwd, getSessionDir());
    const session = await initSessionFromManager(manager, projects, {
      subagentMeta: meta,
      overrideModel: model,
    });
    session.sessionManager.appendCustomEntry(WORKSPACE_CUSTOM_ENTRY_TYPE, {
      projects,
    });
    session.sessionManager.appendCustomEntry(SUBAGENT_CUSTOM_ENTRY_TYPE, meta);
    sessionProjectsMap.set(session.sessionId, projects);
    sessionMetaMap.set(session.sessionId, meta);
    savePersistedWorkspaceState();
    return session;
  },
});

swarmManager.configureHooks({
  getSwarmsRootDir: () => path.join(getSessionDir(), "swarms"),
  getActiveWorkspaceProjects: () => [...activeWorkspaceProjects],
  getSessionProjects: (id) =>
    sessionProjectsMap.get(id) ?? [...activeWorkspaceProjects],
  getSession: (id) => getOrOpenSession(id),
  deleteSession: (id) => deleteSession(id),
  createSwarmMemberSession: async ({ context, projects, model }) => {
    const effectiveProjects =
      projects.length > 0 ? projects : [...activeWorkspaceProjects];
    const cwd = computeCommonAncestorDir(effectiveProjects);
    const manager = SessionManager.create(cwd, getSessionDir());
    const session = await initSessionFromManager(manager, effectiveProjects, {
      swarmContext: context,
      overrideModel: model,
    });
    session.sessionManager.appendCustomEntry(WORKSPACE_CUSTOM_ENTRY_TYPE, {
      projects: effectiveProjects,
    });
    session.sessionManager.appendCustomEntry(SWARM_CUSTOM_ENTRY_TYPE, {
      swarmId: context.swarmId,
      memberName: context.memberName,
      role: context.role,
      workflowId: context.workflowId,
    });
    sessionProjectsMap.set(session.sessionId, effectiveProjects);
    savePersistedWorkspaceState();
    return session;
  },
});
