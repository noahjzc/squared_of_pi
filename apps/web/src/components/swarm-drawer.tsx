import { Button } from "@base-ui/react/button";
import { Dialog } from "@base-ui/react/dialog";
import { SUBAGENT_ROLE_META } from "@/components/session-sidebar";
import {
  cancelSwarmById,
  deleteSwarmById,
  fetchSwarmDetail,
  postSwarmMessage,
  resolveSwarmApproval,
  resumeSwarmById,
} from "@/lib/sessions-api";
import { cn } from "@/lib/utils";
import type {
  SessionSummary,
  SwarmDetail,
  SwarmStageStatus,
  SwarmStatus,
  SwarmSummary,
} from "@squared-of-pi/shared";
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Clock,
  Loader2,
  Network,
  Play,
  RefreshCw,
  Send,
  ShieldAlert,
  Square,
  Trash2,
  Users,
  X,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

export interface SwarmPanelProps {
  swarms: SwarmSummary[];
  sessions?: SessionSummary[];
  activeSessionId?: string | null;
  onRefresh: () => Promise<void>;
  onSelectSession: (sessionId: string) => void;
}

export type SwarmDrawerProps = SwarmPanelProps;

const SWARM_STATUS_META: Record<
  SwarmStatus,
  { label: string; className: string }
> = {
  running: {
    label: "运行中",
    className: "bg-emerald-950/80 text-emerald-300 ring-emerald-800/60",
  },
  waiting_approval: {
    label: "待审批",
    className: "bg-amber-950/80 text-amber-300 ring-amber-700/70",
  },
  completed: {
    label: "已完成",
    className: "bg-sky-950/80 text-sky-300 ring-sky-800/60",
  },
  failed: {
    label: "失败",
    className: "bg-rose-950/80 text-rose-300 ring-rose-800/60",
  },
  cancelled: {
    label: "已取消",
    className: "bg-zinc-800/80 text-zinc-400 ring-zinc-700/60",
  },
};

function renderStageIcon(status: SwarmStageStatus) {
  switch (status) {
    case "done":
      return <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />;
    case "in_progress":
      return <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-300" />;
    case "failed":
      return <XCircle className="h-3.5 w-3.5 text-rose-400" />;
    case "skipped":
      return <Clock className="h-3.5 w-3.5 text-zinc-500" />;
    default:
      return <Circle className="h-3.5 w-3.5 text-zinc-600" />;
  }
}

function renderHighlightedText(text: string) {
  const parts = text.split(/(@[a-z0-9][a-z0-9_-]*)/gi);
  return parts.map((part, idx) =>
    part.startsWith("@") ? (
      <span
        key={idx}
        className="rounded bg-sky-500/20 px-1 py-0.2 font-medium text-sky-300"
      >
        {part}
      </span>
    ) : (
      <span key={idx}>{part}</span>
    ),
  );
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function SwarmPanel({
  swarms,
  sessions = [],
  activeSessionId = null,
  onRefresh,
  onSelectSession,
}: SwarmPanelProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SwarmDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [approvalComment, setApprovalComment] = useState("");
  const [resolvingApproval, setResolvingApproval] = useState(false);

  const [boardInput, setBoardInput] = useState("");
  const [postingMessage, setPostingMessage] = useState(false);
  const [busyAction, setBusyAction] = useState(false);

  // Resolve anchor main session (trace back if viewing a subagent or swarm member)
  const rootSessionId = useMemo(() => {
    if (!activeSessionId) return null;
    const active = sessions.find((s) => s.id === activeSessionId);
    if (!active) return activeSessionId;
    if (active.parentSessionId) return active.parentSessionId;
    if (active.swarmId) {
      const sw = swarms.find((item) => item.id === active.swarmId);
      if (sw?.parentSessionId) return sw.parentSessionId;
    }
    return active.id;
  }, [activeSessionId, sessions, swarms]);

  const linkedSubagents = useMemo(() => {
    if (!rootSessionId) return [];
    return sessions.filter(
      (s) => s.parentSessionId === rootSessionId && !s.swarmId,
    );
  }, [sessions, rootSessionId]);

  const orderedSwarms = useMemo(() => {
    if (!rootSessionId) return swarms;
    const linked = swarms.filter((s) => s.parentSessionId === rootSessionId);
    const others = swarms.filter((s) => s.parentSessionId !== rootSessionId);
    return [...linked, ...others];
  }, [swarms, rootSessionId]);

  const loadDetail = useCallback(async (id: string) => {
    setLoadingDetail(true);
    setError(null);
    try {
      const data = await fetchSwarmDetail(id);
      setDetail(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载蜂群详情失败");
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    if (selectedId && orderedSwarms.some((s) => s.id === selectedId)) {
      return;
    }
    const preferred =
      orderedSwarms.find((s) => s.status === "waiting_approval") ??
      orderedSwarms.find((s) => s.status === "running") ??
      orderedSwarms[0];
    if (preferred) {
      setSelectedId(preferred.id);
      void loadDetail(preferred.id);
    } else {
      setSelectedId(null);
      setDetail(null);
    }
  }, [orderedSwarms, selectedId, loadDetail]);

  const selectedSummary = swarms.find((s) => s.id === selectedId);
  const selectedUpdatedAt = selectedSummary?.updatedAt;
  useEffect(() => {
    if (!selectedId || !selectedUpdatedAt) return;
    void loadDetail(selectedId);
  }, [selectedId, selectedUpdatedAt, loadDetail]);

  const handleRefresh = async () => {
    setRefreshing(true);
    setError(null);
    try {
      await onRefresh();
      if (selectedId) {
        await loadDetail(selectedId);
      }
    } finally {
      setRefreshing(false);
    }
  };

  const handleApproval = async (decision: "approved" | "rejected") => {
    if (!selectedId) return;
    setResolvingApproval(true);
    setError(null);
    try {
      const updated = await resolveSwarmApproval(selectedId, {
        decision,
        comment: approvalComment.trim() || undefined,
      });
      setDetail(updated);
      setApprovalComment("");
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "审批操作失败");
    } finally {
      setResolvingApproval(false);
    }
  };

  const handlePostMessage = async () => {
    if (!selectedId || !boardInput.trim()) return;
    setPostingMessage(true);
    setError(null);
    try {
      await postSwarmMessage(selectedId, {
        text: boardInput.trim(),
        from: "user",
      });
      setBoardInput("");
      await loadDetail(selectedId);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "发送留言失败");
    } finally {
      setPostingMessage(false);
    }
  };

  const handleCancel = async (id: string) => {
    setBusyAction(true);
    setError(null);
    try {
      const updated = await cancelSwarmById(id);
      if (selectedId === id) setDetail(updated);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "取消失败");
    } finally {
      setBusyAction(false);
    }
  };

  const handleResume = async (id: string) => {
    setBusyAction(true);
    setError(null);
    try {
      const updated = await resumeSwarmById(id);
      if (selectedId === id) setDetail(updated);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "恢复运行失败");
    } finally {
      setBusyAction(false);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyAction(true);
    setError(null);
    try {
      await deleteSwarmById(id);
      if (selectedId === id) {
        setSelectedId(null);
        setDetail(null);
      }
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Agent Hierarchy (协作关系): Swarms + Subagents */}
      <div className="shrink-0 border-b border-zinc-800/80 bg-zinc-900/30 px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-300">
            <Users className="h-3.5 w-3.5 text-sky-400" />
            协作关系
          </span>
          <Button
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40"
          >
            <RefreshCw className={cn("h-3 w-3", refreshing && "animate-spin")} />
            刷新
          </Button>
        </div>

        {/* Subagents linked to current root session */}
        {linkedSubagents.length > 0 && (
          <div className="mt-2 space-y-1">
            <div className="text-[10px] font-medium text-zinc-500">
              子代理 ({linkedSubagents.length})
            </div>
            <div className="flex flex-wrap gap-1.5">
              {linkedSubagents.map((sub) => {
                const isSelected = activeSessionId === sub.id;
                const isRunning = sub.runState?.status === "running";
                const roleMeta = sub.subagentRole
                  ? SUBAGENT_ROLE_META[sub.subagentRole]
                  : null;
                return (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => onSelectSession(sub.id)}
                    className={cn(
                      "inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] transition",
                      isSelected
                        ? "border-sky-500/80 bg-sky-950/50 text-zinc-100"
                        : "border-zinc-800 bg-zinc-900/70 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800",
                    )}
                  >
                    <span
                      className={cn(
                        "h-1.5 w-1.5 shrink-0 rounded-full",
                        isRunning
                          ? "animate-pulse bg-emerald-400"
                          : sub.runState?.status === "error"
                            ? "bg-rose-400"
                            : "bg-sky-400",
                      )}
                    />
                    {roleMeta && (
                      <span
                        className={cn(
                          "shrink-0 rounded px-1 py-0.2 text-[9px] font-medium ring-1 ring-inset",
                          roleMeta.className,
                        )}
                      >
                        {roleMeta.label}
                      </span>
                    )}
                    <span className="max-w-[140px] truncate font-medium">
                      {sub.subagentTitle || sub.title}
                    </span>
                    <span className="shrink-0 text-[10px] text-zinc-500">
                      {sub.messageCount}条
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Swarm selector strip */}
        {orderedSwarms.length > 0 && (
          <div className="mt-2 space-y-1">
            <div className="text-[10px] font-medium text-zinc-500">
              蜂群任务 ({orderedSwarms.length})
            </div>
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {orderedSwarms.map((item) => {
                const meta = SWARM_STATUS_META[item.status];
                const selected = item.id === selectedId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(item.id);
                      void loadDetail(item.id);
                    }}
                    className={cn(
                      "inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition",
                      selected
                        ? "border-zinc-700 bg-zinc-800 text-zinc-100"
                        : "border-zinc-800/80 bg-zinc-900/50 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200",
                    )}
                  >
                    <span className="max-w-[130px] truncate font-medium">
                      {item.title}
                    </span>
                    <span
                      className={cn(
                        "rounded px-1 py-0.2 text-[9px] font-medium ring-1 ring-inset",
                        meta.className,
                      )}
                    >
                      {meta.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {error && (
        <div className="border-b border-rose-900/80 bg-rose-950/50 px-3 py-1.5 text-xs text-rose-300">
          {error}
        </div>
      )}

      {detail ? (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Header + Resume / Cancel / Delete */}
          <div className="flex items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/40 px-3 py-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-xs font-semibold text-zinc-100">
                  {detail.swarm.title}
                </span>
                <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                  {detail.swarm.workflowId}
                </span>
              </div>
              <div className="mt-0.5 text-[10px] text-zinc-500">
                {detail.swarm.id} · autoApprove=
                {detail.swarm.autoApprove ? "true" : "false"}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {(detail.swarm.status === "failed" ||
                detail.swarm.status === "cancelled") && (
                <Button
                  onClick={() => void handleResume(detail.swarm.id)}
                  disabled={busyAction}
                  className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-0.5 text-[11px] font-medium text-white transition hover:bg-emerald-500 disabled:opacity-40"
                >
                  <Play className="h-3 w-3 fill-current" />
                  继续运行
                </Button>
              )}
              {(detail.swarm.status === "running" ||
                detail.swarm.status === "waiting_approval") && (
                <Button
                  onClick={() => void handleCancel(detail.swarm.id)}
                  disabled={busyAction}
                  className="inline-flex items-center gap-1 rounded-md border border-rose-800/70 bg-rose-950/50 px-2 py-0.5 text-[11px] text-rose-200 transition hover:bg-rose-900/60 disabled:opacity-40"
                >
                  <Square className="h-3 w-3 fill-current" />
                  取消
                </Button>
              )}
              <Button
                onClick={() => void handleDelete(detail.swarm.id)}
                disabled={busyAction}
                className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-400 transition hover:bg-zinc-800 hover:text-rose-300 disabled:opacity-40"
              >
                <Trash2 className="h-3 w-3" />
                删除
              </Button>
            </div>
          </div>

          {/* Error banner when failed */}
          {detail.swarm.error && (
            <div className="flex items-start gap-2 border-b border-rose-900/70 bg-rose-950/35 px-3 py-2 text-xs text-rose-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
              <span className="min-w-0 break-words">{detail.swarm.error}</span>
            </div>
          )}

          {/* Stage pipeline */}
          {detail.stages.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 border-b border-zinc-800/80 bg-zinc-950 px-3 py-2">
              {detail.stages.map((stage) => (
                <div
                  key={stage.id}
                  title={stage.note || stage.id}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px]",
                    stage.status === "done"
                      ? "border-emerald-900/70 bg-emerald-950/30 text-emerald-200"
                      : stage.status === "in_progress"
                        ? "border-amber-800/70 bg-amber-950/40 text-amber-200"
                        : stage.status === "failed"
                          ? "border-rose-900/70 bg-rose-950/40 text-rose-200"
                          : "border-zinc-800 bg-zinc-900/50 text-zinc-500",
                  )}
                >
                  {renderStageIcon(stage.status)}
                  <span>{stage.label}</span>
                </div>
              ))}
            </div>
          )}

          {/* Approval Gate Card */}
          {detail.swarm.status === "waiting_approval" &&
            detail.swarm.pendingApproval && (
              <div className="border-b border-amber-800/70 bg-amber-950/30 px-3 py-2.5">
                <div className="flex items-start gap-2">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="text-xs font-semibold text-amber-200">
                      待人工审批：{detail.swarm.pendingApproval.title}
                    </div>
                    <div className="whitespace-pre-wrap text-xs text-amber-100/90">
                      {detail.swarm.pendingApproval.summary}
                    </div>
                    <input
                      type="text"
                      value={approvalComment}
                      onChange={(e) => setApprovalComment(e.target.value)}
                      placeholder="可选审批备注或驳回意见..."
                      className="w-full rounded-md border border-amber-800/60 bg-zinc-950/80 px-2.5 py-1 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-amber-500 focus:outline-none"
                    />
                    <div className="flex items-center gap-2">
                      <Button
                        onClick={() => void handleApproval("approved")}
                        disabled={resolvingApproval}
                        className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1 text-xs font-medium text-white transition hover:bg-emerald-500 disabled:opacity-40"
                      >
                        批准继续
                      </Button>
                      <Button
                        onClick={() => void handleApproval("rejected")}
                        disabled={resolvingApproval}
                        className="inline-flex items-center gap-1 rounded-md border border-rose-800 bg-rose-950/80 px-3 py-1 text-xs font-medium text-rose-200 transition hover:bg-rose-900 disabled:opacity-40"
                      >
                        驳回并反馈
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            )}

          {/* Member tree pills */}
          <div className="flex flex-wrap items-center gap-1.5 border-b border-zinc-800/80 bg-zinc-900/20 px-3 py-1.5">
            <span className="text-[10px] text-zinc-500">成员:</span>
            {detail.members.map((m) => {
              const isInspecting = activeSessionId === m.sessionId;
              return (
                <button
                  key={m.name}
                  type="button"
                  onClick={() => onSelectSession(m.sessionId)}
                  title={`点击查看 @${m.name} (${m.role}) 完整会话记录`}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] transition",
                    isInspecting
                      ? "border-sky-500/80 bg-sky-950/60 text-zinc-100"
                      : "border-zinc-800 bg-zinc-900 text-zinc-200 hover:border-zinc-700 hover:bg-zinc-800",
                  )}
                >
                  <span
                    className={cn(
                      "h-1.5 w-1.5 rounded-full",
                      m.status === "running"
                        ? "animate-pulse bg-emerald-400"
                        : m.status === "killed"
                          ? "bg-zinc-600"
                          : m.status === "error"
                            ? "bg-rose-400"
                            : "bg-sky-400",
                    )}
                  />
                  <span className="font-mono">@{m.name}</span>
                  <span className="text-[9px] text-zinc-500">{m.role}</span>
                </button>
              );
            })}
          </div>

          {/* Shared Message Board */}
          <div className="flex-1 space-y-2 overflow-y-auto p-3">
            {loadingDetail && detail.messages.length === 0 ? (
              <div className="py-10 text-center text-xs text-zinc-500">
                加载板报中...
              </div>
            ) : (
              detail.messages.map((msg) => (
                <div
                  key={msg.seq}
                  className="rounded-lg border border-zinc-800/80 bg-zinc-900/50 p-2.5"
                >
                  <div className="mb-1 flex items-center justify-between text-[11px]">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-zinc-500">
                        #{msg.seq}
                      </span>
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-200">
                        @{msg.from}
                      </span>
                    </div>
                    <span className="font-mono text-[10px] text-zinc-500">
                      {formatTime(msg.timestamp)}
                    </span>
                  </div>
                  <div className="whitespace-pre-wrap break-words text-xs leading-relaxed text-zinc-200">
                    {renderHighlightedText(msg.text)}
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Human interjection input */}
          <div className="flex items-center gap-2 border-t border-zinc-800 bg-zinc-900/40 p-2.5">
            <input
              type="text"
              value={boardInput}
              onChange={(e) => setBoardInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handlePostMessage();
                }
              }}
              placeholder="向板报留言（例：@orchestrator 优先修复单元测试）"
              className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-600 focus:outline-none"
            />
            <Button
              onClick={() => void handlePostMessage()}
              disabled={!boardInput.trim() || postingMessage}
              className="inline-flex items-center gap-1 rounded-lg bg-zinc-100 px-2.5 py-1.5 text-xs font-medium text-zinc-900 transition hover:bg-zinc-200 disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5" />
              发送
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center p-6 text-xs text-zinc-500">
          {loadingDetail
            ? "加载蜂群详情中..."
            : linkedSubagents.length > 0
              ? "点击上方子代理卡片查看其完整对话，或在对话中启动蜂群任务"
              : "暂无活跃蜂群任务，可在对话中输入 /tdd-delivery 启动蜂群"}
        </div>
      )}
    </div>
  );
}

export function SwarmDrawer({
  swarms,
  sessions,
  activeSessionId,
  onRefresh,
  onSelectSession,
}: SwarmDrawerProps) {
  const [open, setOpen] = useState(false);
  const waitingCount = swarms.filter(
    (s) => s.status === "waiting_approval",
  ).length;
  const runningCount = swarms.filter((s) => s.status === "running").length;
  const activeCount = waitingCount + runningCount;
  const badgeCount = activeCount > 0 ? activeCount : swarms.length;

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
          waitingCount > 0
            ? "border-amber-700/80 bg-amber-950/50 text-amber-200 hover:bg-amber-950/80"
            : runningCount > 0
              ? "border-emerald-800/70 bg-emerald-950/40 text-emerald-200 hover:bg-emerald-950/70"
              : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100",
        )}
      >
        {waitingCount > 0 ? (
          <span className="inline-flex h-2 w-2 animate-pulse rounded-full bg-amber-400" />
        ) : runningCount > 0 ? (
          <span className="inline-flex h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
        ) : (
          <Network className="h-3.5 w-3.5 text-zinc-400" />
        )}
        <span>蜂群</span>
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
              <Network className="h-4 w-4 text-sky-400" />
              蜂群与子代理协作面板
            </Dialog.Title>
            <Dialog.Close className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <SwarmPanel
            swarms={swarms}
            sessions={sessions}
            activeSessionId={activeSessionId}
            onRefresh={onRefresh}
            onSelectSession={(sid) => {
              setOpen(false);
              onSelectSession(sid);
            }}
          />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
