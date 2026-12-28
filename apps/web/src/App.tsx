import { Button } from "@base-ui/react/button";
import { CompactionBanner } from "@/components/compaction-banner";
import {
  applyThemeToDocument,
  type DisplaySettings,
  DisplaySettingsControl,
  getChatContainerMaxWidth,
  loadDisplaySettings,
  saveDisplaySettings,
} from "@/components/display-settings";
import {
  ChatContainerContent,
  ChatContainerRoot,
  ChatContainerScrollAnchor,
  ChatScrollToBottomButton,
} from "@/components/prompt-kit/chat-container";
import { Message, MessageContent } from "@/components/prompt-kit/message";
import {
  PromptInput,
  PromptInputActions,
  PromptInputMarkdownToolbar,
  PromptInputTextarea,
} from "@/components/prompt-kit/prompt-input";
import { Reasoning } from "@/components/prompt-kit/reasoning";
import { ToolActivityGroup } from "@/components/prompt-kit/tool-group";
import {
  InspectorDock,
  type InspectorState,
  type InspectorTab,
  loadInspectorState,
  saveInspectorState,
} from "@/components/inspector-dock";
import { McpPicker } from "@/components/mcp-picker";
import { ModelPicker } from "@/components/model-picker";
import {
  SessionSidebar,
  SUBAGENT_ROLE_META,
} from "@/components/session-sidebar";
import { SkillsPicker } from "@/components/skills-picker";
import { WorkspacePicker } from "@/components/workspace-picker";
import {
  compactSessionById,
  createSession,
  deleteSessionById,
  fetchBackgroundTasks,
  fetchGitDiff,
  fetchMcpServers,
  fetchSessionDetail,
  fetchSessions,
  fetchSwarms,
  fetchWorkflows,
  fetchWorkspaceFiles,
  fetchWorkspaceSkills,
  killBackgroundTask,
  navigateSessionTreeById,
  renameSessionById,
  revertGitFile,
  updateMcpServer,
  updateModel,
  updateWorkspace,
  updateWorkspaceSkills,
} from "@/lib/sessions-api";
import {
  attachSessionStream,
  startChatRun,
  subscribeGlobalRunEvents,
} from "@/lib/sse";
import { cn } from "@/lib/utils";
import type {
  BackgroundTaskSummary,
  ChatImageAttachment,
  ChatMessage,
  ChatStreamPhase,
  CompactionSummaryInfo,
  GitDiffResponse,
  GitRevertRequest,
  HealthResponse,
  McpServersResponse,
  SessionContextUsage,
  SessionSummary,
  SwarmSummary,
  UpdateMcpServerRequest,
  UpdateSkillsRequest,
  WorkflowPluginSummary,
  WorkspaceSkillsResponse,
} from "@squared-of-pi/shared";
import {
  ArrowUp,
  FileCode2,
  GitCompareArrows,
  GitFork,
  Loader2,
  Minimize2,
  Network,
  PanelLeftOpen,
  Paperclip,
  Play,
  Square,
  Terminal,
  X,
} from "lucide-react";
import {
  type ClipboardEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

function formatCompactTokens(n: number | null): string {
  if (n === null) return "—";
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function formatStreamPhase(
  status: { phase: ChatStreamPhase; detail?: string } | null,
): string {
  if (!status) return "Agent 正在运行...";
  switch (status.phase) {
    case "thinking":
      return "思考中...";
    case "responding":
      return "生成回复中...";
    case "tool":
      return status.detail ? `执行工具 ${status.detail}...` : "执行工具中...";
    case "compacting":
      return "正在自动压缩上下文...";
    case "retrying":
      return status.detail ? `网络重试中 (${status.detail})` : "网络重试中...";
  }
}

const SIDEBAR_STORAGE_KEY = "squared_of_pi:sidebar_open";
const MAX_PASTED_IMAGES = 4;
const MAX_IMAGE_FILE_BYTES = 4 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

interface SlashCommandItem {
  cmd: string;
  label: string;
  description: string;
  badge?: string;
  kind: "ui" | "workflow";
}

const BUILTIN_SLASH_COMMANDS: readonly SlashCommandItem[] = [
  { cmd: "/new", label: "/new", description: "新建一个空白会话", kind: "ui" },
  { cmd: "/compact", label: "/compact", description: "压缩当前会话上下文", kind: "ui" },
  { cmd: "/swarm", label: "/swarm", description: "打开右侧蜂群协作面板", kind: "ui" },
  { cmd: "/diff", label: "/diff", description: "打开右侧实时 Git Diff 面板", kind: "ui" },
  { cmd: "/tasks", label: "/tasks", description: "打开右侧后台任务面板", kind: "ui" },
  { cmd: "/tree", label: "/tree", description: "打开右侧会话分支树面板", kind: "ui" },
  { cmd: "/clear", label: "/clear", description: "清空当前输入框与附件", kind: "ui" },
];

function loadSidebarOpen(): boolean {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (raw === null) return true;
    return raw !== "false";
  } catch {
    return true;
  }
}

function readFileAsBase64(file: File): Promise<ChatImageAttachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = result.indexOf(",");
      const data = commaIdx >= 0 ? result.slice(commaIdx + 1) : result;
      if (!data) {
        reject(new Error("读取图片失败"));
        return;
      }
      resolve({
        data,
        mimeType: file.type || "image/png",
        name: file.name || "pasted-image.png",
      });
    };
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
}

function extractTrailingAtQuery(
  text: string,
): { start: number; query: string } | null {
  const match = /(?:^|\s)@([^\s@]*)$/.exec(text);
  if (!match) return null;
  const full = match[0];
  const atOffset = full.lastIndexOf("@");
  return {
    start: match.index + atOffset,
    query: match[1] ?? "",
  };
}

export function App() {
  const [displaySettings, setDisplaySettings] = useState<DisplaySettings>(() =>
    loadDisplaySettings(),
  );
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    loadSidebarOpen(),
  );
  const [inspector, setInspector] = useState<InspectorState>(() =>
    loadInspectorState(),
  );
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [workspaceSkills, setWorkspaceSkills] =
    useState<WorkspaceSkillsResponse | null>(null);
  const [mcpServers, setMcpServers] = useState<McpServersResponse | null>(null);
  const [gitDiff, setGitDiff] = useState<GitDiffResponse | null>(null);
  const [backgroundTasks, setBackgroundTasks] = useState<
    BackgroundTaskSummary[]
  >([]);
  const [swarms, setSwarms] = useState<SwarmSummary[]>([]);
  const [workflows, setWorkflows] = useState<WorkflowPluginSummary[]>([]);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [contextUsage, setContextUsage] = useState<SessionContextUsage | null>(
    null,
  );
  const [latestCompaction, setLatestCompaction] =
    useState<CompactionSummaryInfo | null>(null);
  const [compactNotice, setCompactNotice] = useState<string | null>(null);
  const [isCompacting, setIsCompacting] = useState(false);

  const [input, setInput] = useState("");
  const [attachedImages, setAttachedImages] = useState<ChatImageAttachment[]>(
    [],
  );
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [atFiles, setAtFiles] = useState<string[]>([]);
  const [atIndex, setAtIndex] = useState(0);
  const [atMenuDismissed, setAtMenuDismissed] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [isStreaming, setIsStreaming] = useState(false);
  const [streamPhase, setStreamPhase] = useState<{
    phase: ChatStreamPhase;
    detail?: string;
  } | null>(null);
  const [isLoadingSession, setIsLoadingSession] = useState(false);
  const [unreadResults, setUnreadResults] = useState<
    Record<string, "done" | "error">
  >({});

  const activeSessionIdRef = useRef<string | null>(null);
  const viewerAbortRef = useRef<AbortController | null>(null);
  const committedMessagesRef = useRef<ChatMessage[]>([]);
  const liveAssistantIdRef = useRef<string | null>(null);

  const detachViewer = useCallback(() => {
    viewerAbortRef.current?.abort();
    viewerAbortRef.current = null;
    liveAssistantIdRef.current = null;
  }, []);

  const refreshSessions = useCallback(async () => {
    try {
      const list = await fetchSessions();
      setSessions(list);
      return list;
    } catch {
      return [];
    }
  }, []);

  const syncSessionMetadata = useCallback(async (id: string) => {
    try {
      const detail = await fetchSessionDetail(id);
      setContextUsage(detail.contextUsage);
      setLatestCompaction(detail.latestCompaction);
    } catch {
      // ignore transient metadata refresh failure
    }
  }, []);

  const loadHealth = useCallback(async () => {
    try {
      const res = await fetch("/api/health");
      const data = res.ok ? ((await res.json()) as HealthResponse) : null;
      setHealth(data);
    } catch {
      setHealth(null);
    }
  }, []);

  const loadWorkspaceSkills = useCallback(async () => {
    try {
      const data = await fetchWorkspaceSkills();
      setWorkspaceSkills(data);
    } catch {
      setWorkspaceSkills(null);
    }
  }, []);

  const loadMcpServers = useCallback(async () => {
    try {
      const data = await fetchMcpServers();
      setMcpServers(data);
    } catch {
      setMcpServers(null);
    }
  }, []);

  const loadGitDiff = useCallback(async () => {
    try {
      const data = await fetchGitDiff();
      setGitDiff(data);
    } catch {
      setGitDiff(null);
    }
  }, []);

  const loadBackgroundTasks = useCallback(async () => {
    try {
      const list = await fetchBackgroundTasks();
      setBackgroundTasks(list);
    } catch {
      // ignore transient task fetch failure
    }
  }, []);

  const loadSwarms = useCallback(async () => {
    try {
      const list = await fetchSwarms();
      setSwarms(list);
    } catch {
      // ignore transient swarm fetch failure
    }
  }, []);

  const loadWorkflows = useCallback(async () => {
    try {
      const list = await fetchWorkflows();
      setWorkflows(list);
    } catch {
      // ignore transient workflow fetch failure
    }
  }, []);

  const handleKillBackgroundTask = useCallback(
    async (taskId: string) => {
      await killBackgroundTask(taskId);
      await loadBackgroundTasks();
    },
    [loadBackgroundTasks],
  );

  const attachToSessionStream = useCallback(
    async (sessionId: string) => {
      detachViewer();
      const controller = new AbortController();
      viewerAbortRef.current = controller;
      setIsStreaming(true);

      try {
        await attachSessionStream(
          sessionId,
          (event) => {
            if (
              controller.signal.aborted ||
              activeSessionIdRef.current !== sessionId
            ) {
              return;
            }
            if (event.type === "ping") return;
            if (event.type === "status") {
              setStreamPhase({ phase: event.phase, detail: event.detail });
              return;
            }
            if (event.type === "run_snapshot") {
              liveAssistantIdRef.current = event.assistant.id;
              setStreamPhase(
                event.phase
                  ? { phase: event.phase, detail: event.detail }
                  : null,
              );
              const userMsg: ChatMessage = {
                id: `run-${event.runId}-user`,
                role: "user",
                content: event.userPrompt,
                ...(event.userImages ? { images: event.userImages } : {}),
              };
              setMessages([
                ...committedMessagesRef.current,
                userMsg,
                event.assistant,
              ]);
              return;
            }
            if (event.type === "done") {
              setStreamPhase(null);
              return;
            }
            if (event.type === "session_ready") {
              return;
            }

            setMessages((prev) => {
              const targetId = liveAssistantIdRef.current;
              let targetIdx = targetId
                ? prev.findIndex((m) => m.id === targetId)
                : -1;
              if (targetIdx === -1) {
                for (let i = prev.length - 1; i >= 0; i--) {
                  if (prev[i]?.role === "assistant") {
                    targetIdx = i;
                    break;
                  }
                }
              }
              if (targetIdx === -1) return prev;

              return prev.map((msg, idx) => {
                if (idx !== targetIdx) return msg;
                if (event.type === "thinking_delta") {
                  return {
                    ...msg,
                    thinking: (msg.thinking ?? "") + event.delta,
                  };
                }
                if (event.type === "text_delta") {
                  return { ...msg, content: msg.content + event.delta };
                }
                if (event.type === "tool_start") {
                  return {
                    ...msg,
                    tools: [
                      ...(msg.tools ?? []),
                      {
                        toolCallId: event.toolCallId,
                        toolName: event.toolName,
                        status: "running",
                        args: event.args,
                      },
                    ],
                  };
                }
                if (event.type === "tool_end") {
                  return {
                    ...msg,
                    tools: (msg.tools ?? []).map((t) =>
                      t.toolCallId === event.toolCallId
                        ? {
                            ...t,
                            status: event.isError ? "error" : "done",
                            result: event.result,
                            durationMs: event.durationMs,
                          }
                        : t,
                    ),
                  };
                }
                if (event.type === "error") {
                  setStreamPhase(null);
                  return { ...msg, error: event.message };
                }
                return msg;
              });
            });
          },
          controller.signal,
        );
      } catch (err) {
        if (
          !controller.signal.aborted &&
          activeSessionIdRef.current === sessionId &&
          (err as Error).name !== "AbortError"
        ) {
          const message = err instanceof Error ? err.message : "Unknown error";
          setMessages((prev) => {
            const last = prev[prev.length - 1];
            if (!last || last.role !== "assistant") return prev;
            return [
              ...prev.slice(0, -1),
              { ...last, error: message },
            ];
          });
        }
      } finally {
        if (viewerAbortRef.current === controller) {
          viewerAbortRef.current = null;
          liveAssistantIdRef.current = null;
          setIsStreaming(false);
          setStreamPhase(null);

          if (
            !controller.signal.aborted &&
            activeSessionIdRef.current === sessionId
          ) {
            await Promise.all([refreshSessions(), loadGitDiff()]);
            try {
              const detail = await fetchSessionDetail(sessionId);
              if (
                activeSessionIdRef.current === sessionId &&
                !detail.activeRun
              ) {
                committedMessagesRef.current = detail.messages;
                setMessages((prev) => {
                  // Preserve transient client error card if backend has no error stored
                  const prevLast = prev[prev.length - 1];
                  if (
                    prevLast?.role === "assistant" &&
                    prevLast.error &&
                    !detail.messages[detail.messages.length - 1]?.error
                  ) {
                    return prev;
                  }
                  return detail.messages;
                });
                setContextUsage(detail.contextUsage);
                setLatestCompaction(detail.latestCompaction);
              }
            } catch {
              // ignore transient detail refresh failure
            }
          }
        }
      }
    },
    [detachViewer, refreshSessions, loadGitDiff],
  );

  const handleSelectSession = useCallback(
    async (id: string) => {
      detachViewer();
      activeSessionIdRef.current = id;
      setActiveSessionId(id);
      setIsStreaming(false);
      setStreamPhase(null);
      setCompactNotice(null);
      setUnreadResults((prev) => {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setIsLoadingSession(true);
      try {
        const detail = await fetchSessionDetail(id);
        if (activeSessionIdRef.current !== id) return;

        committedMessagesRef.current = detail.messages;
        setContextUsage(detail.contextUsage);
        setLatestCompaction(detail.latestCompaction);

        if (detail.activeRun) {
          liveAssistantIdRef.current = detail.activeRun.assistant.id;
          const userMsg: ChatMessage = {
            id: `run-${detail.activeRun.runId}-user`,
            role: "user",
            content: detail.activeRun.userPrompt,
            ...(detail.activeRun.userImages
              ? { images: detail.activeRun.userImages }
              : {}),
          };
          setMessages([
            ...detail.messages,
            userMsg,
            detail.activeRun.assistant,
          ]);
          setStreamPhase(
            detail.activeRun.phase
              ? {
                  phase: detail.activeRun.phase,
                  detail: detail.activeRun.detail,
                }
              : null,
          );
          void attachToSessionStream(id);
        } else {
          setMessages(detail.messages);
        }

        await Promise.all([
          loadHealth(),
          loadWorkspaceSkills(),
          loadMcpServers(),
          loadGitDiff(),
        ]);
      } catch {
        if (activeSessionIdRef.current !== id) return;
        committedMessagesRef.current = [];
        setMessages([]);
        setContextUsage(null);
        setLatestCompaction(null);
      } finally {
        if (activeSessionIdRef.current === id) {
          setIsLoadingSession(false);
        }
      }
    },
    [
      detachViewer,
      attachToSessionStream,
      loadHealth,
      loadWorkspaceSkills,
      loadMcpServers,
      loadGitDiff,
    ],
  );

  useEffect(() => {
    void loadHealth();
    void loadWorkspaceSkills();
    void loadMcpServers();
    void loadGitDiff();
    void loadBackgroundTasks();
    void loadSwarms();
    void loadWorkflows();

    void refreshSessions().then((list) => {
      const latestRoot =
        list.find((s) => !s.swarmId && !s.parentSessionId && !s.subagentRole) ??
        list[0];
      if (latestRoot) {
        void handleSelectSession(latestRoot.id);
      }
    });

    const globalController = new AbortController();
    const unsubscribeGlobal = subscribeGlobalRunEvents((event) => {
      if (event.type === "swarm_update") {
        setSwarms((prev) => {
          const exists = prev.some((s) => s.id === event.swarm.id);
          if (exists) {
            return prev.map((s) =>
              s.id === event.swarm.id ? event.swarm : s,
            );
          }
          return [event.swarm, ...prev];
        });
        return;
      }

      if (event.type === "task_update") {
        setBackgroundTasks((prev) => {
          const exists = prev.some((t) => t.id === event.task.id);
          if (exists) {
            return prev.map((t) =>
              t.id === event.task.id ? event.task : t,
            );
          }
          return [event.task, ...prev];
        });
        return;
      }

      if (event.type !== "run_update") return;
      const { sessionId, runState } = event;

      setSessions((prev) => {
        const exists = prev.some((s) => s.id === sessionId);
        if (!exists) {
          void refreshSessions();
          return prev;
        }
        return prev.map((s) => (s.id === sessionId ? { ...s, runState } : s));
      });

      // If the currently viewed session woke up automatically (e.g. background task finished),
      // attach to its live stream so the user sees the wakeup response in real time.
      if (
        runState.status === "running" &&
        sessionId === activeSessionIdRef.current &&
        !viewerAbortRef.current
      ) {
        void fetchSessionDetail(sessionId).then((detail) => {
          if (
            activeSessionIdRef.current !== sessionId ||
            viewerAbortRef.current
          ) {
            return;
          }
          committedMessagesRef.current = detail.messages;
          if (detail.activeRun) {
            liveAssistantIdRef.current = detail.activeRun.assistant.id;
            setMessages([
              ...detail.messages,
              {
                id: `run-${detail.activeRun.runId}-user`,
                role: "user",
                content: detail.activeRun.userPrompt,
              },
              detail.activeRun.assistant,
            ]);
            void attachToSessionStream(sessionId);
          }
        });
      }

      if (
        runState.status === "done" ||
        runState.status === "error" ||
        runState.status === "aborted"
      ) {
        if (
          sessionId !== activeSessionIdRef.current &&
          (runState.status === "done" || runState.status === "error")
        ) {
          setUnreadResults((prev) => ({
            ...prev,
            [sessionId]: runState.status as "done" | "error",
          }));
        }
        void refreshSessions();
        if (
          sessionId === activeSessionIdRef.current &&
          !viewerAbortRef.current
        ) {
          void Promise.all([syncSessionMetadata(sessionId), loadGitDiff()]);
        }
      }
    }, globalController.signal, {
      onReconnect: () => {
        void loadSwarms();
        void refreshSessions();
        void loadBackgroundTasks();
      },
    });

    return () => {
      unsubscribeGlobal();
      globalController.abort();
      detachViewer();
    };
  }, [
    loadHealth,
    loadWorkspaceSkills,
    loadMcpServers,
    loadGitDiff,
    loadBackgroundTasks,
    loadSwarms,
    loadWorkflows,
    refreshSessions,
    handleSelectSession,
    attachToSessionStream,
    syncSessionMetadata,
    detachViewer,
  ]);

  const handleSwitchWorkspace = async (projects: string[]) => {
    const updated = await updateWorkspace({
      projects,
      ...(activeSessionId ? { sessionId: activeSessionId } : {}),
    });

    await Promise.all([
      loadHealth(),
      loadWorkspaceSkills(),
      loadMcpServers(),
      loadGitDiff(),
    ]);
    const list = await refreshSessions();

    if (!activeSessionId) {
      setMessages([]);
      setContextUsage(null);
      setLatestCompaction(null);
      setCompactNotice(null);
      const matchingLatest = list.find((s) => s.cwd === updated.cwd);
      if (matchingLatest) {
        await handleSelectSession(matchingLatest.id);
      }
    }
  };

  const handleUpdateMcpServer = async (
    name: string,
    patch: UpdateMcpServerRequest,
  ) => {
    const updated = await updateMcpServer(name, patch);
    setMcpServers(updated);
  };

  const handleRevertGitFile = async (req: GitRevertRequest) => {
    const updated = await revertGitFile(req);
    setGitDiff(updated);
  };

  const handleSelectModel = async (provider: string, modelId: string) => {
    await updateModel({
      provider,
      modelId,
      sessionId: activeSessionId ?? undefined,
    });
    await loadHealth();
    if (activeSessionId) {
      await syncSessionMetadata(activeSessionId);
    }
  };

  const handleNavigateTree = async (targetId: string, summarize: boolean) => {
    if (!activeSessionId) {
      throw new Error("No active session");
    }
    const res = await navigateSessionTreeById(activeSessionId, {
      targetId,
      summarize,
    });
    setMessages(res.detail.messages);
    setContextUsage(res.detail.contextUsage);
    setLatestCompaction(res.detail.latestCompaction);
    if (res.editorText) {
      setInput(res.editorText);
    }
    await refreshSessions();
    return res;
  };

  const handleUpdateSkills = async (req: UpdateSkillsRequest) => {
    const updated = await updateWorkspaceSkills(req);
    setWorkspaceSkills(updated);
  };

  const handleCreateSession = async () => {
    if (isCompacting) return;
    detachViewer();
    const created = await createSession();
    setSessions((prev) => [created, ...prev]);
    activeSessionIdRef.current = created.id;
    setActiveSessionId(created.id);
    committedMessagesRef.current = [];
    setMessages([]);
    setIsStreaming(false);
    setStreamPhase(null);
    setContextUsage(null);
    setLatestCompaction(null);
    setCompactNotice(null);
  };

  const handleDeleteSession = async (id: string) => {
    if (isCompacting) return;
    const target = sessions.find((s) => s.id === id);
    if (target?.runState?.status === "running") return;

    if (activeSessionId === id) {
      detachViewer();
      setIsStreaming(false);
      setStreamPhase(null);
    }

    await deleteSessionById(id);
    setUnreadResults((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    const nextList = sessions.filter((s) => s.id !== id);
    setSessions(nextList);

    if (activeSessionId === id) {
      const next = nextList[0];
      if (next) {
        await handleSelectSession(next.id);
      } else {
        activeSessionIdRef.current = null;
        setActiveSessionId(null);
        committedMessagesRef.current = [];
        setMessages([]);
        setContextUsage(null);
        setLatestCompaction(null);
      }
    }
  };

  const handleCompact = async () => {
    if (!activeSessionId || isStreaming || isCompacting) return;
    setIsCompacting(true);
    setCompactNotice(null);
    try {
      const res = await compactSessionById(activeSessionId);
      const afterText =
        res.estimatedTokensAfter !== undefined
          ? ` → 约 ${res.estimatedTokensAfter.toLocaleString()} tokens`
          : "";
      setCompactNotice(
        `压缩完成（压缩前 ${res.tokensBefore.toLocaleString()} tokens${afterText}）`,
      );
      await handleSelectSession(activeSessionId);
      await refreshSessions();
    } catch (err) {
      setCompactNotice(
        err instanceof Error ? `无法压缩: ${err.message}` : "压缩失败",
      );
    } finally {
      setIsCompacting(false);
    }
  };

  const handleStop = () => {
    if (activeSessionId) {
      void fetch("/api/chat/abort", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: activeSessionId }),
      });
    }
  };

  const handleRenameSession = async (id: string, nextName: string) => {
    const updated = await renameSessionById(id, nextName);
    setSessions((prev) =>
      prev.map((s) => (s.id === id ? { ...s, title: updated.title } : s)),
    );
  };

  const handleToggleSidebar = () => {
    setSidebarOpen((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  // Apply theme mode on mount & whenever theme changes
  useEffect(() => {
    applyThemeToDocument(displaySettings.theme);
    if (displaySettings.theme !== "system") return;
    const mq = window.matchMedia?.("(prefers-color-scheme: light)");
    if (!mq) return;
    const handler = () => applyThemeToDocument("system");
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, [displaySettings.theme]);

  const allSlashCommands = useMemo<SlashCommandItem[]>(() => {
    const workflowCommands: SlashCommandItem[] = workflows.map((wf) => ({
      cmd: `/${wf.id}`,
      label: wf.name,
      description: wf.description,
      badge: "工作流",
      kind: "workflow",
    }));
    return [...workflowCommands, ...BUILTIN_SLASH_COMMANDS];
  }, [workflows]);

  // Slash command matching when input starts with "/"
  const filteredSlashCommands = useMemo(() => {
    const trimmed = input.trimStart();
    if (!trimmed.startsWith("/") || trimmed.includes(" ") || trimmed.includes("\n")) {
      return [];
    }
    const q = trimmed.toLowerCase();
    return allSlashCommands.filter(
      (c) =>
        c.cmd.toLowerCase().startsWith(q) ||
        c.label.toLowerCase().includes(q.slice(1)),
    );
  }, [input, allSlashCommands]);

  useEffect(() => {
    setSlashIndex(0);
  }, [filteredSlashCommands.length]);

  // @ file mention matching + debounced fetch
  const trailingAt = useMemo(
    () => (atMenuDismissed ? null : extractTrailingAtQuery(input)),
    [input, atMenuDismissed],
  );

  useEffect(() => {
    setAtMenuDismissed(false);
  }, [input]);

  useEffect(() => {
    if (!trailingAt) {
      setAtFiles([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void fetchWorkspaceFiles(trailingAt.query, 20)
        .then((res) => {
          if (!cancelled) {
            setAtFiles(res.files);
            setAtIndex(0);
          }
        })
        .catch(() => {
          if (!cancelled) setAtFiles([]);
        });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [trailingAt]);

  const handleAddImageFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    const next: ChatImageAttachment[] = [];
    setAttachmentNotice(null);

    for (const file of list) {
      if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
        setAttachmentNotice("仅支持 PNG / JPEG / WebP / GIF 图片");
        continue;
      }
      if (file.size > MAX_IMAGE_FILE_BYTES) {
        setAttachmentNotice("单张图片大小不能超过 4MB");
        continue;
      }
      if (attachedImages.length + next.length >= MAX_PASTED_IMAGES) {
        setAttachmentNotice(`最多附加 ${MAX_PASTED_IMAGES} 张图片`);
        break;
      }
      try {
        const attachment = await readFileAsBase64(file);
        next.push(attachment);
      } catch {
        setAttachmentNotice("读取图片失败");
      }
    }

    if (next.length > 0) {
      setAttachedImages((prev) =>
        [...prev, ...next].slice(0, MAX_PASTED_IMAGES),
      );
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const imageFiles: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) imageFiles.push(file);
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      void handleAddImageFiles(imageFiles);
    }
  };

  const handleSubmit = async (overridePrompt?: string) => {
    const rawPrompt = (overridePrompt ?? input).trim();
    const imagesToSend =
      overridePrompt === undefined ? attachedImages : [];

    if (!rawPrompt && imagesToSend.length === 0) return;
    if (isStreaming || isCompacting) return;

    let prompt = rawPrompt || "请查看图片";
    const wfMatch = /^\/([a-z0-9_-]+)(?:\s+([\s\S]*))?$/i.exec(rawPrompt);
    if (wfMatch) {
      const matchedWf = workflows.find(
        (w) => w.id.toLowerCase() === wfMatch[1]!.toLowerCase(),
      );
      if (matchedWf) {
        const extra = wfMatch[2]?.trim();
        prompt = [
          `请使用工作流插件 \`${matchedWf.id}\`（${matchedWf.name}）启动一个蜂群任务（调用 \`start_swarm({ workflowId: "${matchedWf.id}", title, spec })\`）。`,
          "请结合我们当前对话已经达成一致的需求与方案整理完整的 `spec` 后立即启动。",
          ...(extra ? [`补充要求：\n${extra}`] : []),
        ].join("\n\n");
      }
    }

    setCompactNotice(null);
    setAttachmentNotice(null);
    if (overridePrompt === undefined) {
      setInput("");
      setAttachedImages([]);
    }

    const baseMessages = activeSessionId ? messages : [];
    const tempUserId = crypto.randomUUID();
    const tempAssistantId = crypto.randomUUID();
    const optimisticUser: ChatMessage = {
      id: tempUserId,
      role: "user",
      content: prompt,
      ...(imagesToSend.length > 0 ? { images: imagesToSend } : {}),
    };
    const optimisticAssistant: ChatMessage = {
      id: tempAssistantId,
      role: "assistant",
      content: "",
      tools: [],
    };

    committedMessagesRef.current = baseMessages;
    liveAssistantIdRef.current = tempAssistantId;
    setMessages([...baseMessages, optimisticUser, optimisticAssistant]);
    setIsStreaming(true);
    setStreamPhase(null);

    try {
      const started = await startChatRun({
        sessionId: activeSessionId ?? undefined,
        prompt,
        ...(imagesToSend.length > 0 ? { images: imagesToSend } : {}),
      });

      const sessionId = started.session.id;
      activeSessionIdRef.current = sessionId;
      setActiveSessionId(sessionId);
      setSessions((prev) => {
        const exists = prev.some((s) => s.id === sessionId);
        return exists
          ? prev.map((s) => (s.id === sessionId ? started.session : s))
          : [started.session, ...prev];
      });

      await attachToSessionStream(sessionId);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      setIsStreaming(false);
      setStreamPhase(null);
      liveAssistantIdRef.current = null;
      setMessages((prev) =>
        prev.map((msg) =>
          msg.id === tempAssistantId ? { ...msg, error: message } : msg,
        ),
      );
    }
  };

  const handleDisplaySettingsChange = (next: DisplaySettings) => {
    setDisplaySettings(next);
    saveDisplaySettings(next);
  };

  const updateInspector = useCallback(
    (updater: (prev: InspectorState) => InspectorState) => {
      setInspector((prev) => {
        const next = updater(prev);
        saveInspectorState(next);
        return next;
      });
    },
    [],
  );

  const handleToggleInspectorTab = useCallback(
    (tab: InspectorTab) => {
      updateInspector((prev) =>
        prev.open && prev.tab === tab
          ? { ...prev, open: false }
          : { ...prev, open: true, tab },
      );
      if (tab === "diff") void loadGitDiff();
      if (tab === "swarm") void loadSwarms();
      if (tab === "tasks") void loadBackgroundTasks();
    },
    [updateInspector, loadGitDiff, loadSwarms, loadBackgroundTasks],
  );

  const usagePercent = contextUsage?.percent ?? 0;
  const chatMaxWidth = getChatContainerMaxWidth(displaySettings.chatWidth);
  const activeSessionSummary = sessions.find((s) => s.id === activeSessionId);

  const diffCount = gitDiff?.totalFiles ?? 0;
  const waitingSwarmCount = swarms.filter(
    (s) => s.status === "waiting_approval",
  ).length;
  const runningSwarmCount = swarms.filter((s) => s.status === "running").length;
  const runningSubagentCount = sessions.filter(
    (s) =>
      !s.swarmId &&
      Boolean(s.parentSessionId || s.subagentRole) &&
      s.runState?.status === "running",
  ).length;
  const activeSwarmCount =
    waitingSwarmCount + runningSwarmCount + runningSubagentCount;
  const activeSessionRunningTasks = (
    activeSessionId
      ? backgroundTasks.filter((t) => t.sessionId === activeSessionId)
      : backgroundTasks
  ).filter((t) => t.status === "running").length;

  const handleExecuteSlashCommand = (item: SlashCommandItem) => {
    if (item.kind === "workflow") {
      setInput(`${item.cmd} `);
      return;
    }
    setInput("");
    switch (item.cmd) {
      case "/new":
        void handleCreateSession();
        break;
      case "/compact":
        void handleCompact();
        break;
      case "/swarm":
        handleToggleInspectorTab("swarm");
        break;
      case "/diff":
        handleToggleInspectorTab("diff");
        break;
      case "/tasks":
        handleToggleInspectorTab("tasks");
        break;
      case "/tree":
        handleToggleInspectorTab("tree");
        break;
      case "/clear":
        setAttachedImages([]);
        setAttachmentNotice(null);
        break;
    }
  };

  const handleSelectAtFile = (filePath: string) => {
    if (!trailingAt) return;
    const next = `${input.slice(0, trailingAt.start)}@${filePath} `;
    setInput(next);
    setAtFiles([]);
  };

  const handleTextareaKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (filteredSlashCommands.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSlashIndex((i) => (i + 1) % filteredSlashCommands.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSlashIndex(
          (i) =>
            (i - 1 + filteredSlashCommands.length) %
            filteredSlashCommands.length,
        );
        return;
      }
      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        const chosen = filteredSlashCommands[slashIndex];
        if (chosen) handleExecuteSlashCommand(chosen);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setInput("");
        return;
      }
    }

    if (trailingAt && atFiles.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setAtIndex((i) => (i + 1) % atFiles.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setAtIndex((i) => (i - 1 + atFiles.length) % atFiles.length);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        const chosen = atFiles[atIndex];
        if (chosen) handleSelectAtFile(chosen);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setAtMenuDismissed(true);
        setAtFiles([]);
        return;
      }
    }
  };

  return (
    <div className="flex h-screen overflow-hidden bg-zinc-950 text-zinc-100">
      {sidebarOpen && (
        <SessionSidebar
          sessions={sessions}
          swarms={swarms}
          activeSessionId={activeSessionId}
          unreadResults={unreadResults}
          onCreate={() => void handleCreateSession()}
          onSelect={(id) => void handleSelectSession(id)}
          onDelete={(id) => void handleDeleteSession(id)}
          onRename={handleRenameSession}
          onOpenSwarmPanel={(rootId) => {
            if (activeSessionId !== rootId) {
              void handleSelectSession(rootId);
            }
            updateInspector((prev) => ({ ...prev, open: true, tab: "swarm" }));
            void loadSwarms();
          }}
          onCollapse={handleToggleSidebar}
        />
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center justify-between gap-2 overflow-x-auto border-b border-zinc-800/80 px-3">
          <div className="flex shrink-0 items-center gap-1.5">
            {!sidebarOpen && (
              <button
                type="button"
                onClick={handleToggleSidebar}
                aria-label="展开侧边栏"
                title="展开侧边栏"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-zinc-800 bg-zinc-900 text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100"
              >
                <PanelLeftOpen className="h-4 w-4" />
              </button>
            )}
            {health?.cwd && (
              <WorkspacePicker
                cwd={health.cwd}
                projects={health.projects ?? []}
                disabled={isStreaming || isCompacting}
                onChange={handleSwitchWorkspace}
              />
            )}
            <SkillsPicker
              data={workspaceSkills}
              disabled={isStreaming || isCompacting}
              onUpdate={handleUpdateSkills}
            />
            <McpPicker
              data={mcpServers}
              disabled={isStreaming || isCompacting}
              onRefresh={loadMcpServers}
              onUpdate={handleUpdateMcpServer}
            />
          </div>

          <div className="flex shrink-0 items-center gap-2 text-xs">
            {contextUsage && (
              <div className="flex items-center gap-1.5">
                <div className="flex flex-col items-end">
                  <span className="font-mono text-[10px] text-zinc-300">
                    {formatCompactTokens(contextUsage.tokens)} /{" "}
                    {formatCompactTokens(contextUsage.contextWindow)}
                    {contextUsage.percent !== null
                      ? ` (${contextUsage.percent.toFixed(0)}%)`
                      : ""}
                  </span>
                  <div className="mt-0.5 h-1 w-20 overflow-hidden rounded-full bg-zinc-800">
                    <div
                      className={cn(
                        "h-full transition-all",
                        usagePercent >= 80
                          ? "bg-rose-500"
                          : usagePercent >= 60
                            ? "bg-amber-400"
                            : "bg-emerald-400",
                      )}
                      style={{ width: `${Math.min(usagePercent, 100)}%` }}
                    />
                  </div>
                </div>

                <Button
                  onClick={() => void handleCompact()}
                  disabled={
                    !activeSessionId ||
                    messages.length === 0 ||
                    isStreaming ||
                    isCompacting
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] font-medium text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
                >
                  {isCompacting ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Minimize2 className="h-3 w-3" />
                  )}
                  压缩
                </Button>
              </div>
            )}

            <ModelPicker
              activeModel={health?.model ?? null}
              connected={Boolean(health)}
              disabled={isStreaming || isCompacting}
              onSelect={handleSelectModel}
            />
            <DisplaySettingsControl
              settings={displaySettings}
              onChange={handleDisplaySettingsChange}
            />

            {/* Unified Inspector Dock toggle strip */}
            <div className="inline-flex items-center rounded-lg border border-zinc-800 bg-zinc-900/80 p-0.5">
              <button
                type="button"
                onClick={() => handleToggleInspectorTab("diff")}
                title="实时 Git 变更 (Diff)"
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition",
                  inspector.open && inspector.tab === "diff"
                    ? "bg-zinc-800 text-zinc-100"
                    : "text-zinc-400 hover:text-zinc-200",
                )}
              >
                <GitCompareArrows className="h-3.5 w-3.5 text-amber-400" />
                {diffCount > 0 && (
                  <span className="font-mono text-[10px] text-amber-300">
                    {diffCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => handleToggleInspectorTab("swarm")}
                title="蜂群协作面板 (Swarm)"
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition",
                  inspector.open && inspector.tab === "swarm"
                    ? "bg-zinc-800 text-zinc-100"
                    : "text-zinc-400 hover:text-zinc-200",
                )}
              >
                {waitingSwarmCount > 0 ? (
                  <span className="inline-flex h-2 w-2 animate-pulse rounded-full bg-amber-400" />
                ) : runningSwarmCount > 0 || runningSubagentCount > 0 ? (
                  <span className="inline-flex h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
                ) : (
                  <Network className="h-3.5 w-3.5 text-sky-400" />
                )}
                {activeSwarmCount > 0 && (
                  <span
                    className={cn(
                      "font-mono text-[10px]",
                      waitingSwarmCount > 0
                        ? "text-amber-300"
                        : "text-emerald-300",
                    )}
                  >
                    {activeSwarmCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => handleToggleInspectorTab("tasks")}
                title="后台任务 (Tasks)"
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition",
                  inspector.open && inspector.tab === "tasks"
                    ? "bg-zinc-800 text-zinc-100"
                    : "text-zinc-400 hover:text-zinc-200",
                )}
              >
                {activeSessionRunningTasks > 0 ? (
                  <span className="inline-flex h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
                ) : (
                  <Terminal className="h-3.5 w-3.5 text-emerald-400" />
                )}
                {activeSessionRunningTasks > 0 && (
                  <span className="font-mono text-[10px] text-emerald-300">
                    {activeSessionRunningTasks}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => handleToggleInspectorTab("tree")}
                title="会话分支树 (/tree)"
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition",
                  inspector.open && inspector.tab === "tree"
                    ? "bg-zinc-800 text-zinc-100"
                    : "text-zinc-400 hover:text-zinc-200",
                )}
              >
                <GitFork className="h-3.5 w-3.5 text-emerald-400" />
              </button>
            </div>
          </div>
        </header>

        {activeSessionSummary &&
          (activeSessionSummary.swarmId ||
            activeSessionSummary.parentSessionId ||
            activeSessionSummary.subagentRole) && (
            <div className="flex items-center justify-between border-b border-zinc-800/80 bg-zinc-900/60 px-4 py-1.5 text-xs text-zinc-300">
              <div className="flex items-center gap-2 truncate">
                {activeSessionSummary.swarmId ? (
                  <>
                    <span className="text-zinc-500">正在查看蜂群成员</span>
                    <span className="rounded bg-sky-950/80 px-1.5 py-0.5 font-mono text-[10px] font-medium text-sky-300 ring-1 ring-inset ring-sky-800/60">
                      @{activeSessionSummary.swarmMemberName || "member"}
                    </span>
                    <span className="truncate font-medium text-zinc-200">
                      {activeSessionSummary.swarmTitle ||
                        activeSessionSummary.title}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="text-zinc-500">正在查看子代理</span>
                    {activeSessionSummary.subagentRole && (
                      <span
                        className={cn(
                          "rounded px-1.5 py-0.5 text-[10px] font-medium ring-1 ring-inset",
                          SUBAGENT_ROLE_META[activeSessionSummary.subagentRole]
                            .className,
                        )}
                      >
                        {
                          SUBAGENT_ROLE_META[activeSessionSummary.subagentRole]
                            .label
                        }
                      </span>
                    )}
                    <span className="truncate font-medium text-zinc-200">
                      {activeSessionSummary.subagentTitle ||
                        activeSessionSummary.title}
                    </span>
                  </>
                )}
              </div>
              {(() => {
                const parentId =
                  activeSessionSummary.parentSessionId ??
                  (activeSessionSummary.swarmId
                    ? swarms.find(
                        (sw) => sw.id === activeSessionSummary.swarmId,
                      )?.parentSessionId
                    : undefined);
                if (!parentId) return null;
                return (
                  <button
                    type="button"
                    onClick={() => void handleSelectSession(parentId)}
                    className="shrink-0 rounded-md border border-zinc-700 bg-zinc-800/80 px-2 py-0.5 text-[11px] font-medium text-zinc-200 transition hover:bg-zinc-700"
                  >
                    ← 返回主会话
                  </button>
                );
              })()}
            </div>
          )}

        {compactNotice && (
          <div className="border-b border-zinc-800/80 bg-zinc-900/70 px-4 py-1.5 text-center text-xs text-zinc-300">
            {compactNotice}
          </div>
        )}

        <ChatContainerRoot className="flex-1">
          <ChatContainerContent
            className="mx-auto w-full gap-4 px-4 py-6"
            style={{
              maxWidth: chatMaxWidth,
              fontSize: `${displaySettings.fontSize}px`,
            }}
          >
            {latestCompaction && (
              <CompactionBanner compaction={latestCompaction} />
            )}

            {isLoadingSession ? (
              <div className="my-auto py-24 text-center text-xs text-zinc-500">
                加载会话历史中...
              </div>
            ) : messages.length === 0 ? (
              <div className="my-auto py-24 text-center">
                <p className="text-base font-medium text-zinc-200">
                  开始一个新的 Pi 会话
                </p>
                <p className="mt-1 text-xs text-zinc-500">
                  对话会自动持久化为 Pi 原生 JSONL 文件，右上角可实时观察上下文占比与手动压缩
                </p>
              </div>
            ) : (
              messages.map((msg, idx) => {
                const isLastStreaming =
                  isStreaming &&
                  idx === messages.length - 1 &&
                  msg.role === "assistant";
                const isThinkingNow =
                  isLastStreaming && streamPhase?.phase === "thinking";

                return (
                  <Message
                    key={msg.id}
                    className={
                      msg.role === "user" ? "justify-end" : "justify-start"
                    }
                  >
                    <div
                      className={
                        msg.role === "user"
                          ? "max-w-[85%]"
                          : "w-full space-y-2"
                      }
                    >
                      {msg.thinking && (
                        <Reasoning
                          content={msg.thinking}
                          isStreaming={isThinkingNow}
                        />
                      )}

                      {msg.tools && msg.tools.length > 0 && (
                        <ToolActivityGroup tools={msg.tools} />
                      )}

                      {msg.images && msg.images.length > 0 && (
                        <div className="mb-1.5 flex flex-wrap justify-end gap-1.5">
                          {msg.images.map((img, imgIdx) => (
                            <img
                              key={imgIdx}
                              src={`data:${img.mimeType};base64,${img.data}`}
                              alt={img.name ?? `image-${imgIdx + 1}`}
                              className="max-h-36 max-w-48 rounded-lg border border-zinc-700/80 object-cover"
                            />
                          ))}
                        </div>
                      )}

                      {(msg.content || msg.role === "user") && (
                        <MessageContent
                          markdown
                          preserveLineBreaks={msg.role === "user"}
                          copyText={
                            msg.role === "assistant" && msg.content
                              ? msg.content
                              : undefined
                          }
                          className={
                            msg.role === "user"
                              ? "bg-zinc-800 text-zinc-100"
                              : "border border-zinc-800/80 bg-zinc-900/70"
                          }
                        >
                          {msg.content}
                        </MessageContent>
                      )}

                      {msg.error && (
                        <div className="flex items-center justify-between gap-3 rounded-lg border border-rose-900/80 bg-rose-950/50 px-3 py-2 text-xs text-rose-300">
                          <span className="min-w-0 break-words">
                            {msg.error}
                          </span>
                          {!isStreaming && !isCompacting && (
                            <Button
                              onClick={() => void handleSubmit("继续")}
                              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-rose-700/70 bg-rose-900/60 px-2.5 py-1 text-[11px] font-medium text-rose-100 transition hover:bg-rose-800/70"
                            >
                              <Play className="h-3 w-3 fill-current" />
                              继续
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  </Message>
                );
              })
            )}
            <ChatContainerScrollAnchor />
          </ChatContainerContent>
          <ChatScrollToBottomButton />
        </ChatContainerRoot>

        <footer className="shrink-0 border-t border-zinc-800/80 px-4 py-3">
          <div
            className="relative mx-auto w-full"
            style={{ maxWidth: chatMaxWidth }}
          >
            {/* / Slash Command Popover */}
            {filteredSlashCommands.length > 0 && (
              <div className="absolute bottom-full left-0 z-30 mb-2 w-96 max-w-full overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900 p-1 shadow-2xl">
                <div className="px-2 py-1 text-[10px] font-medium text-zinc-500">
                  快捷命令与工作流（↑↓ 选择，Enter 执行/插入）
                </div>
                {filteredSlashCommands.map((item, idx) => (
                  <button
                    key={item.cmd}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleExecuteSlashCommand(item);
                    }}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition",
                      idx === slashIndex
                        ? "bg-zinc-800 text-zinc-100"
                        : "text-zinc-300 hover:bg-zinc-800/60",
                    )}
                  >
                    <span className="flex shrink-0 items-center gap-1.5">
                      <span className="font-mono font-medium text-sky-400">
                        {item.cmd}
                      </span>
                      {item.badge && (
                        <span className="rounded bg-purple-950/80 px-1 py-0.2 text-[10px] font-medium text-purple-300 ring-1 ring-inset ring-purple-800/60">
                          {item.badge}
                        </span>
                      )}
                    </span>
                    <span
                      title={item.description}
                      className="truncate text-[11px] text-zinc-400"
                    >
                      {item.kind === "workflow" ? item.label : item.description}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {/* @ File Mention Autocomplete Popover */}
            {trailingAt && atFiles.length > 0 && filteredSlashCommands.length === 0 && (
              <div className="absolute bottom-full left-0 z-30 mb-2 max-h-60 w-full max-w-lg overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-900 p-1 shadow-2xl">
                <div className="px-2 py-1 text-[10px] font-medium text-zinc-500">
                  引用工作区文件（↑↓ 选择，Enter 插入）
                </div>
                {atFiles.map((file, idx) => (
                  <button
                    key={file}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleSelectAtFile(file);
                    }}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-mono text-xs transition",
                      idx === atIndex
                        ? "bg-zinc-800 text-zinc-100"
                        : "text-zinc-300 hover:bg-zinc-800/60",
                    )}
                  >
                    <FileCode2 className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                    <span className="truncate">{file}</span>
                  </button>
                ))}
              </div>
            )}

            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) {
                  void handleAddImageFiles(e.target.files);
                }
                e.target.value = "";
              }}
            />

            <PromptInput
              value={input}
              onValueChange={setInput}
              isLoading={isStreaming || isCompacting}
              onSubmit={() => void handleSubmit()}
            >
              {attachedImages.length > 0 && (
                <div className="mb-1.5 flex flex-wrap items-center gap-2 px-2 pt-1">
                  {attachedImages.map((img, idx) => (
                    <div
                      key={idx}
                      className="group relative h-14 w-14 overflow-hidden rounded-lg border border-zinc-700 bg-zinc-950"
                    >
                      <img
                        src={`data:${img.mimeType};base64,${img.data}`}
                        alt={img.name ?? `attachment-${idx + 1}`}
                        className="h-full w-full object-cover"
                      />
                      <button
                        type="button"
                        aria-label="移除图片"
                        onClick={() =>
                          setAttachedImages((prev) =>
                            prev.filter((_, i) => i !== idx),
                          )
                        }
                        className="absolute right-0.5 top-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-zinc-950/85 text-zinc-200 transition hover:bg-rose-600"
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {attachmentNotice && (
                <div className="px-2 pb-1 text-[11px] text-amber-400">
                  {attachmentNotice}
                </div>
              )}

              <PromptInputTextarea
                placeholder="向 Pi 提问（输入 / 使用命令，@ 引用文件，Cmd+V 粘贴截图）..."
                onKeyDown={handleTextareaKeyDown}
                onPaste={handlePaste}
              />
              <PromptInputActions>
                <div className="flex min-w-0 items-center gap-2">
                  <PromptInputMarkdownToolbar />
                  <span className="hidden truncate text-[11px] text-zinc-500 sm:inline">
                    {isCompacting
                      ? "正在压缩上下文..."
                      : isStreaming
                        ? formatStreamPhase(streamPhase)
                        : "Enter 发送 · Shift+Enter 换行"}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={isStreaming || isCompacting}
                    onClick={() => fileInputRef.current?.click()}
                    aria-label="上传图片"
                    title="上传或粘贴图片（PNG/JPEG/WebP/GIF）"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-zinc-800 bg-zinc-950 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
                  >
                    <Paperclip className="h-3.5 w-3.5" />
                  </button>
                  {isStreaming ? (
                    <Button
                      onClick={handleStop}
                      aria-label="停止生成"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-rose-600 text-white transition hover:bg-rose-500"
                    >
                      <Square className="h-3.5 w-3.5 fill-current" />
                    </Button>
                  ) : (
                    <Button
                      onClick={() => void handleSubmit()}
                      disabled={
                        (!input.trim() && attachedImages.length === 0) ||
                        isCompacting
                      }
                      aria-label="发送消息"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-zinc-100 text-zinc-900 transition hover:bg-zinc-200 disabled:opacity-40"
                    >
                      <ArrowUp className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              </PromptInputActions>
            </PromptInput>
          </div>
        </footer>
      </div>

      <InspectorDock
        open={inspector.open}
        activeTab={inspector.tab}
        width={inspector.width}
        onSelectTab={(tab) => updateInspector((prev) => ({ ...prev, tab }))}
        onWidthChange={(width) =>
          updateInspector((prev) => ({ ...prev, width }))
        }
        onClose={() => updateInspector((prev) => ({ ...prev, open: false }))}
        gitDiff={gitDiff}
        diffDisabled={isStreaming || isCompacting}
        onRefreshDiff={loadGitDiff}
        onRevertGitFile={handleRevertGitFile}
        swarms={swarms}
        sessions={sessions}
        onRefreshSwarms={loadSwarms}
        onSelectSession={(sid) => void handleSelectSession(sid)}
        backgroundTasks={backgroundTasks}
        activeSessionId={activeSessionId}
        onRefreshTasks={loadBackgroundTasks}
        onKillTask={handleKillBackgroundTask}
        treeDisabled={isStreaming || isCompacting}
        onNavigateTree={handleNavigateTree}
      />
    </div>
  );
}
