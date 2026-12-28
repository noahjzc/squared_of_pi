import { Button } from "@base-ui/react/button";
import { Dialog } from "@base-ui/react/dialog";
import { fetchBackgroundTaskLogs } from "@/lib/sessions-api";
import { cn } from "@/lib/utils";
import type {
  BackgroundTaskLogsResponse,
  BackgroundTaskStatus,
  BackgroundTaskSummary,
} from "@squared-of-pi/shared";
import { Loader2, RefreshCw, Square, Terminal, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

export interface TasksPanelProps {
  tasks: BackgroundTaskSummary[];
  activeSessionId: string | null;
  onRefresh: () => Promise<void>;
  onKill: (taskId: string) => Promise<void>;
}

export type TasksDrawerProps = TasksPanelProps;

const STATUS_META: Record<
  BackgroundTaskStatus,
  { label: string; className: string }
> = {
  running: {
    label: "运行中",
    className: "bg-emerald-950/80 text-emerald-300 ring-emerald-800/60",
  },
  completed: {
    label: "已完成",
    className: "bg-sky-950/80 text-sky-300 ring-sky-800/60",
  },
  failed: {
    label: "失败",
    className: "bg-rose-950/80 text-rose-300 ring-rose-800/60",
  },
  killed: {
    label: "已终止",
    className: "bg-zinc-800/80 text-zinc-400 ring-zinc-700/60",
  },
};

function cwdBasename(cwd: string): string {
  const trimmed = cwd.replace(/\/+$/, "");
  const parts = trimmed.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? cwd;
}

function formatDuration(startedAt: string, finishedAt?: string): string {
  const start = Date.parse(startedAt);
  if (Number.isNaN(start)) return "";
  const end = finishedAt ? Date.parse(finishedAt) : Date.now();
  const seconds = Math.max(0, Math.floor((end - start) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return `${mins}m ${rem}s`;
}

export function TasksPanel({
  tasks,
  activeSessionId,
  onRefresh,
  onKill,
}: TasksPanelProps) {
  const [scope, setScope] = useState<"session" | "all">("session");
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [logs, setLogs] = useState<BackgroundTaskLogsResponse | null>(null);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [killingId, setKillingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, setTick] = useState(0);

  const sessionTasks = useMemo(
    () =>
      activeSessionId
        ? tasks.filter((t) => t.sessionId === activeSessionId)
        : tasks,
    [tasks, activeSessionId],
  );

  const visibleTasks =
    scope === "session" && activeSessionId ? sessionTasks : tasks;

  useEffect(() => {
    if (!visibleTasks.some((t) => t.status === "running")) return;
    const timer = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [visibleTasks]);

  const loadLogs = useCallback(async (taskId: string) => {
    setLoadingLogs(true);
    setError(null);
    try {
      const data = await fetchBackgroundTaskLogs(taskId, 16_000);
      setLogs(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载日志失败");
      setLogs(null);
    } finally {
      setLoadingLogs(false);
    }
  }, []);

  useEffect(() => {
    if (selectedTaskId && visibleTasks.some((t) => t.id === selectedTaskId)) {
      return;
    }
    const first = visibleTasks[0]?.id ?? null;
    setSelectedTaskId(first);
    if (first) {
      void loadLogs(first);
    } else {
      setLogs(null);
    }
  }, [visibleTasks, selectedTaskId, loadLogs]);

  const selectedTask = useMemo(
    () => visibleTasks.find((t) => t.id === selectedTaskId) ?? null,
    [visibleTasks, selectedTaskId],
  );

  const handleRefresh = async () => {
    setRefreshing(true);
    setError(null);
    try {
      await onRefresh();
      if (selectedTaskId) {
        await loadLogs(selectedTaskId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "刷新失败");
    } finally {
      setRefreshing(false);
    }
  };

  const handleKill = async (taskId: string) => {
    setKillingId(taskId);
    setError(null);
    try {
      await onKill(taskId);
      if (selectedTaskId === taskId) {
        await loadLogs(taskId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "终止失败");
    } finally {
      setKillingId(null);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-zinc-800/80 bg-zinc-900/30 px-3.5 py-2.5">
        <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-900 p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setScope("session")}
            className={cn(
              "rounded-md px-2.5 py-1 font-medium transition",
              scope === "session"
                ? "bg-zinc-800 text-zinc-100"
                : "text-zinc-400 hover:text-zinc-200",
            )}
          >
            当前会话 ({sessionTasks.length})
          </button>
          <button
            type="button"
            onClick={() => setScope("all")}
            className={cn(
              "rounded-md px-2.5 py-1 font-medium transition",
              scope === "all"
                ? "bg-zinc-800 text-zinc-100"
                : "text-zinc-400 hover:text-zinc-200",
            )}
          >
            全部 ({tasks.length})
          </button>
        </div>

        <Button
          onClick={() => void handleRefresh()}
          disabled={refreshing}
          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40"
        >
          <RefreshCw className={cn("h-4 w-4", refreshing && "animate-spin")} />
          刷新
        </Button>
      </div>

      {error && (
        <div className="border-b border-rose-900/80 bg-rose-950/50 px-3.5 py-2 text-sm text-rose-300">
          {error}
        </div>
      )}

      <div className="max-h-60 shrink-0 overflow-y-auto border-b border-zinc-800 bg-zinc-900/20 p-2.5">
        {visibleTasks.length === 0 ? (
          <p className="px-3 py-6 text-center text-sm text-zinc-500">
            暂无后台任务
          </p>
        ) : (
          <ul className="space-y-1.5">
            {visibleTasks.map((task) => {
              const meta = STATUS_META[task.status];
              const selected = task.id === selectedTaskId;
              return (
                <li key={task.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedTaskId(task.id);
                      void loadLogs(task.id);
                    }}
                    className={cn(
                      "flex w-full flex-col gap-1.5 rounded-lg border p-2.5 text-left transition",
                      selected
                        ? "border-zinc-700 bg-zinc-900 text-zinc-100"
                        : "border-transparent bg-zinc-900/40 text-zinc-300 hover:bg-zinc-900/80",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium">
                        {task.label || task.command}
                      </span>
                      <span
                        className={cn(
                          "shrink-0 rounded px-2 py-0.5 text-xs font-medium ring-1 ring-inset",
                          meta.className,
                        )}
                      >
                        {meta.label}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
                      <span
                        title={task.cwd}
                        className="max-w-[140px] truncate rounded bg-zinc-800/80 px-1.5 py-0.5 font-mono text-xs text-zinc-300"
                      >
                        {cwdBasename(task.cwd)}
                      </span>
                      <span>
                        {formatDuration(task.startedAt, task.finishedAt)}
                      </span>
                      {task.isDaemon && (
                        <span className="rounded bg-violet-950/70 px-1.5 py-0.5 text-xs text-violet-300">
                          daemon
                        </span>
                      )}
                      {task.exitCode !== null && (
                        <span className="font-mono">exit {task.exitCode}</span>
                      )}
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        {selectedTask ? (
          <>
            <div className="flex items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/40 px-3.5 py-2.5">
              <div className="min-w-0">
                <div className="truncate font-mono text-[13px] text-zinc-200">
                  $ {selectedTask.command}
                </div>
                <div className="mt-0.5 truncate font-mono text-xs text-zinc-500">
                  {selectedTask.id} · {selectedTask.cwd}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  onClick={() => void loadLogs(selectedTask.id)}
                  disabled={loadingLogs}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40"
                >
                  {loadingLogs ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <RefreshCw className="h-4 w-4" />
                  )}
                  日志
                </Button>

                {selectedTask.status === "running" && (
                  <Button
                    onClick={() => void handleKill(selectedTask.id)}
                    disabled={killingId === selectedTask.id}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-800/70 bg-rose-950/60 px-2.5 py-1.5 text-xs font-medium text-rose-200 transition hover:bg-rose-900/70 disabled:opacity-40"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                    终止
                  </Button>
                )}
              </div>
            </div>

            <div className="flex-1 overflow-auto bg-zinc-950 p-3.5">
              {loadingLogs && !logs ? (
                <div className="py-10 text-center text-sm text-zinc-500">
                  加载日志中...
                </div>
              ) : logs?.content ? (
                <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-zinc-300">
                  {logs.content}
                </pre>
              ) : (
                <div className="py-10 text-center text-sm text-zinc-500">
                  （暂无输出）
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="flex flex-1 items-center justify-center p-6 text-sm text-zinc-500">
            选择一个后台任务查看输出日志
          </div>
        )}
      </div>
    </div>
  );
}

export function TasksDrawer({
  tasks,
  activeSessionId,
  onRefresh,
  onKill,
}: TasksDrawerProps) {
  const [open, setOpen] = useState(false);
  const sessionTasks = activeSessionId
    ? tasks.filter((t) => t.sessionId === activeSessionId)
    : tasks;
  const activeRunningCount = sessionTasks.filter(
    (t) => t.status === "running",
  ).length;
  const badgeCount =
    activeRunningCount > 0 ? activeRunningCount : sessionTasks.length;

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) void onRefresh();
      }}
    >
      <Dialog.Trigger
        className={cn(
          "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition",
          activeRunningCount > 0
            ? "border-emerald-800/70 bg-emerald-950/40 text-emerald-200 hover:bg-emerald-950/70"
            : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100",
        )}
      >
        {activeRunningCount > 0 ? (
          <span className="inline-flex h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
        ) : (
          <Terminal className="h-3.5 w-3.5 text-zinc-400" />
        )}
        <span>任务</span>
        {badgeCount > 0 && (
          <span className="rounded bg-zinc-800 px-1 py-0.2 font-mono text-[10px]">
            {badgeCount}
          </span>
        )}
      </Dialog.Trigger>

      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/60 backdrop-blur-[1px]" />
        <Dialog.Popup className="fixed right-0 top-0 z-50 flex h-full w-full max-w-3xl flex-col border-l border-zinc-800 bg-zinc-950 text-zinc-100 shadow-2xl">
          <div className="flex h-12 shrink-0 items-center justify-between border-b border-zinc-800 px-4">
            <Dialog.Title className="flex items-center gap-2 text-sm font-semibold">
              <Terminal className="h-4 w-4 text-emerald-400" />
              后台任务
            </Dialog.Title>
            <Dialog.Close className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <TasksPanel
            tasks={tasks}
            activeSessionId={activeSessionId}
            onRefresh={onRefresh}
            onKill={onKill}
          />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
