export {
  CODING_PREAMBLE,
  type CodingPromptMode,
  DEFAULT_PI_PREAMBLE,
  transformCodingSystemPrompt,
} from "./coding-prompt.js";

export interface WorkspaceProject {
  path: string;
  name: string;
  relativePath: string;
  stack: string[];
}

export interface HealthResponse {
  status: "ok";
  service: string;
  piSdkReady: boolean;
  model: string | null;
  cwd: string;
  projects: WorkspaceProject[];
  sessionDir: string;
  timestamp: string;
}

export interface WorkspaceResponse {
  cwd: string;
  projects: WorkspaceProject[];
}

export interface UpdateWorkspaceRequest {
  projects?: string[];
  cwd?: string;
  sessionId?: string;
}

export interface DirectoryChild {
  name: string;
  path: string;
  isGitRepo: boolean;
  stack: string[];
}

export interface WorkspaceChildrenResponse {
  parent: string;
  children: DirectoryChild[];
}

export interface WorkspaceFilesResponse {
  files: string[];
  truncated: boolean;
}

export interface RenameSessionRequest {
  name: string;
}

export interface ChatImageAttachment {
  data: string;
  mimeType: string;
  name?: string;
}

export type GitDiffFileStatus =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "untracked";

export interface GitDiffFile {
  path: string;
  status: GitDiffFileStatus;
  additions: number;
  deletions: number;
  diff: string;
}

export interface ProjectGitDiff {
  projectPath: string;
  projectName: string;
  relativePath: string;
  branch: string | null;
  isGitRepo: boolean;
  files: GitDiffFile[];
}

export interface GitDiffResponse {
  projects: ProjectGitDiff[];
  totalFiles: number;
}

export interface GitRevertRequest {
  projectPath: string;
  filePath: string;
}

export interface ModelOption {
  provider: string;
  id: string;
  name: string;
  contextWindow: number;
  reasoning: boolean;
}

export interface ModelsResponse {
  activeModel: string | null;
  models: ModelOption[];
}

export interface UpdateModelRequest {
  provider: string;
  modelId: string;
  sessionId?: string;
}

export type SessionTreeNodeKind =
  | "user"
  | "assistant"
  | "toolResult"
  | "compaction"
  | "branch_summary"
  | "model_change"
  | "other";

export interface SessionTreeNodeItem {
  id: string;
  parentId: string | null;
  kind: SessionTreeNodeKind;
  preview: string;
  timestamp: string;
  isOnActiveBranch: boolean;
  isLeaf: boolean;
  children: SessionTreeNodeItem[];
}

export interface SessionTreeResponse {
  sessionId: string;
  leafId: string | null;
  roots: SessionTreeNodeItem[];
}

export interface NavigateTreeRequest {
  targetId: string;
  summarize?: boolean;
}

export interface NavigateTreeResponse {
  detail: SessionDetail;
  tree: SessionTreeResponse;
  editorText?: string;
  cancelled: boolean;
}

export interface SkillSummary {
  name: string;
  description: string;
  enabled: boolean;
  autoMatched: boolean;
  matchReason?: string;
  source: "discovered" | "builtin";
}

export interface WorkspaceSkillsResponse {
  cwd: string;
  detectedStack: string[];
  skills: SkillSummary[];
}

export interface UpdateSkillsRequest {
  enabledNames?: string[];
  resetToAuto?: boolean;
}

export type McpExposure = "direct" | "deferred" | "codemode";

export interface McpServerSummary {
  name: string;
  transport: "http" | "stdio";
  target: string;
  enabled: boolean;
  exposure: McpExposure;
  description?: string;
  scope: "user" | "project";
  tools: string[];
}

export interface McpServersResponse {
  configPath: string;
  servers: McpServerSummary[];
}

export interface UpdateMcpServerRequest {
  enabled?: boolean;
  exposure?: "direct" | "deferred";
}

export type SessionRunStatus = "running" | "done" | "error" | "aborted";

export interface SessionRunSummary {
  runId: string;
  status: SessionRunStatus;
  phase?: ChatStreamPhase;
  detail?: string;
  startedAt: string;
  finishedAt?: string;
  error?: string;
}

export interface ActiveRunSnapshot {
  runId: string;
  userPrompt: string;
  userImages?: ChatImageAttachment[];
  assistant: ChatMessage;
  phase?: ChatStreamPhase;
  detail?: string;
}

export type SubagentRole = "research" | "coder" | "verifier";

export interface SubagentSummary {
  id: string;
  parentSessionId: string;
  role: SubagentRole;
  title: string;
  model: string | null;
  status: SessionRunStatus | "idle";
  phase?: ChatStreamPhase;
  detail?: string;
  lastOutputPreview?: string;
  createdAt: string;
}

export interface SessionSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  cwd?: string;
  runState?: SessionRunSummary;
  parentSessionId?: string;
  subagentRole?: SubagentRole;
  subagentTitle?: string;
  swarmId?: string;
  swarmMemberName?: string;
  swarmRole?: "orchestrator" | SubagentRole;
  swarmTitle?: string;
}

export interface SessionContextUsage {
  tokens: number | null;
  contextWindow: number;
  percent: number | null;
}

export interface CompactionSummaryInfo {
  id: string;
  timestamp: string;
  tokensBefore: number;
  summary: string;
}

export interface ChatToolActivity {
  toolCallId: string;
  toolName: string;
  status: "running" | "done" | "error";
  args?: string;
  result?: string;
  durationMs?: number;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  images?: ChatImageAttachment[];
  thinking?: string;
  tools?: ChatToolActivity[];
  error?: string;
}

export interface SessionDetail {
  session: SessionSummary;
  messages: ChatMessage[];
  contextUsage: SessionContextUsage | null;
  latestCompaction: CompactionSummaryInfo | null;
  activeRun?: ActiveRunSnapshot;
}

export interface CompactRequest {
  instructions?: string;
}

export interface CompactResponse {
  summary: string;
  tokensBefore: number;
  estimatedTokensAfter?: number;
  contextUsage: SessionContextUsage | null;
}

export interface ChatRequest {
  sessionId?: string;
  prompt: string;
  images?: ChatImageAttachment[];
}

export type ChatStreamPhase =
  | "thinking"
  | "responding"
  | "tool"
  | "compacting"
  | "retrying";

export type ChatStreamEvent =
  | { type: "session_ready"; session: SessionSummary }
  | {
      type: "run_snapshot";
      runId: string;
      userPrompt: string;
      userImages?: ChatImageAttachment[];
      assistant: ChatMessage;
      phase?: ChatStreamPhase;
      detail?: string;
    }
  | { type: "status"; phase: ChatStreamPhase; detail?: string }
  | { type: "ping" }
  | { type: "thinking_delta"; delta: string }
  | { type: "text_delta"; delta: string }
  | { type: "tool_start"; toolCallId: string; toolName: string; args?: string }
  | {
      type: "tool_end";
      toolCallId: string;
      toolName: string;
      isError: boolean;
      result?: string;
      durationMs?: number;
    }
  | { type: "done"; aborted: boolean }
  | { type: "error"; message: string };

export type BackgroundTaskStatus = "running" | "completed" | "failed" | "killed";

export interface BackgroundTaskSummary {
  id: string;
  sessionId: string;
  label?: string;
  command: string;
  cwd: string;
  isDaemon: boolean;
  status: BackgroundTaskStatus;
  exitCode: number | null;
  startedAt: string;
  finishedAt?: string;
  logPath: string;
}

export interface BackgroundTasksResponse {
  tasks: BackgroundTaskSummary[];
}

export interface BackgroundTaskLogsResponse {
  taskId: string;
  status: BackgroundTaskStatus;
  content: string;
  totalBytes: number;
}

export interface WorkflowStageDefinition {
  id: string;
  label: string;
  description?: string;
}

export interface WorkflowPluginSummary {
  id: string;
  name: string;
  description: string;
  stages: WorkflowStageDefinition[];
  defaultApprovalStage?: string;
  source: "builtin" | "user";
}

export type SwarmStatus =
  | "running"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "cancelled";

export type SwarmStageStatus =
  | "pending"
  | "in_progress"
  | "done"
  | "failed"
  | "skipped";

export interface SwarmStageState {
  id: string;
  label: string;
  status: SwarmStageStatus;
  note?: string;
  updatedAt?: string;
}

export interface SwarmMemberSummary {
  name: string;
  role: "orchestrator" | SubagentRole;
  sessionId: string;
  model: string | null;
  status: SessionRunStatus | "idle" | "killed";
  phase?: ChatStreamPhase;
  detail?: string;
}

export interface SwarmBoardMessage {
  seq: number;
  from: string;
  text: string;
  mentions: string[];
  timestamp: string;
}

export interface SwarmApprovalRequest {
  id: string;
  stageId?: string;
  title: string;
  summary: string;
  requestedAt: string;
}

export interface SwarmSummary {
  id: string;
  title: string;
  workflowId: string;
  parentSessionId?: string;
  status: SwarmStatus;
  autoApprove: boolean;
  projects: string[];
  memberCount: number;
  messageCount: number;
  currentStage?: string;
  pendingApproval?: SwarmApprovalRequest;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SwarmDetail {
  swarm: SwarmSummary;
  stages: SwarmStageState[];
  members: SwarmMemberSummary[];
  messages: SwarmBoardMessage[];
  spec: string;
  finalSummary?: string;
}

export interface StartSwarmRequest {
  title: string;
  workflowId?: string;
  spec: string;
  parentSessionId?: string;
  projects?: string[];
  autoApprove?: boolean;
  model?: string;
}

export interface PostSwarmMessageRequest {
  text: string;
  from?: string;
}

export interface ResolveSwarmApprovalRequest {
  decision: "approved" | "rejected";
  comment?: string;
}

export interface ResumeSwarmRequest {
  message?: string;
}

export type GlobalRunEvent =
  | { type: "run_update"; sessionId: string; runState: SessionRunSummary }
  | { type: "task_update"; task: BackgroundTaskSummary }
  | { type: "swarm_update"; swarm: SwarmSummary }
  | { type: "ping" };

export interface StartChatResponse {
  session: SessionSummary;
  runId: string;
}
