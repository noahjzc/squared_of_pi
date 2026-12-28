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
  ChatStreamPhase,
  SessionRunStatus,
  SessionSummary,
  SubagentRole,
  SwarmDetail,
  SwarmMemberSummary,
  SwarmStageStatus,
  SwarmStatus,
  SwarmSummary,
} from "@squared-of-pi/shared";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Layers,
  Loader2,
  MessageSquareText,
  Network,
  Play,
  RefreshCw,
  Send,
  ShieldAlert,
  Square,
  Trash2,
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
    label: "已中断",
    className: "bg-rose-950/80 text-rose-300 ring-rose-800/60",
  },
  cancelled: {
    label: "已取消",
    className: "bg-zinc-800/80 text-zinc-400 ring-zinc-700/60",
  },
};

const MEMBER_ROLE_META: Record<
  "orchestrator" | SubagentRole,
  { label: string; className: string }
> = {
  orchestrator: {
    label: "统筹",
    className: "bg-indigo-950/80 text-indigo-300 ring-indigo-800/60",
  },
  research: SUBAGENT_ROLE_META.research,
  coder: SUBAGENT_ROLE_META.coder,
  verifier: SUBAGENT_ROLE_META.verifier,
};

function formatMemberActivity(
  status: SessionRunStatus | "idle" | "killed",
  phase?: ChatStreamPhase,
  detail?: string,
): string {
  if (status === "running") {
    switch (phase) {
      case "thinking":
        return "思考中...";
      case "responding":
        return "输出回复中...";
      case "tool":
        return detail ? `执行工具 ${detail}` : "调用工具中...";
      case "compacting":
        return "压缩上下文...";
      case "retrying":
        return detail || "重试中...";
      default:
        return "运行中...";
    }
  }
  switch (status) {
    case "done":
    case "idle":
      return "待命";
    case "error":
      return "执行出错";
    case "aborted":
      return "已中止";
    case "killed":
      return "已终止";
  }
}

function renderHighlightedText(
  text: string,
  validNames?: ReadonlySet<string>,
) {
  // Split around inline code spans so `@Annotations` inside backticks are never highlighted
  const segments = text.split(/(`[^`\n]+`)/g);
  return segments.map((seg, segIdx) => {
    if (seg.startsWith("`") && seg.endsWith("`")) {
      return <span key={segIdx}>{seg}</span>;
    }
    const parts = seg.split(/(@[a-z0-9][a-z0-9_-]*)(?![/\w-])/gi);
    return (
      <span key={segIdx}>
        {parts.map((part, idx) => {
          if (part.startsWith("@")) {
            const name = part.slice(1).toLowerCase();
            if (!validNames || validNames.has(name)) {
              return (
                <span
                  key={idx}
                  className="rounded bg-sky-500/20 px-1 py-0.5 font-medium text-sky-300"
                >
                  {part}
                </span>
              );
            }
          }
          return <span key={idx}>{part}</span>;
        })}
      </span>
    );
  });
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

function stageStatusBadge(
  status: SwarmStageStatus,
  isNext: boolean,
): { label: string; className: string } {
  if (status === "done") {
    return {
      label: "已完成",
      className: "bg-emerald-950/70 text-emerald-300 ring-emerald-800/60",
    };
  }
  if (status === "in_progress") {
    return {
      label: "进行中",
      className: "bg-amber-950/80 text-amber-300 ring-amber-700/70",
    };
  }
  if (status === "failed") {
    return {
      label: "失败",
      className: "bg-rose-950/80 text-rose-300 ring-rose-800/60",
    };
  }
  if (status === "skipped") {
    return {
      label: "已跳过",
      className: "bg-zinc-800 text-zinc-400 ring-zinc-700",
    };
  }
  if (isNext) {
    return {
      label: "下一步",
      className: "bg-sky-950/80 text-sky-300 ring-sky-800/70",
    };
  }
  return {
    label: "待执行",
    className: "bg-zinc-900 text-zinc-500 ring-zinc-800",
  };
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
  const [subTab, setSubTab] = useState<"overview" | "board">("overview");
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [approvalComment, setApprovalComment] = useState("");
  const [resolvingApproval, setResolvingApproval] = useState(false);

  const [boardInput, setBoardInput] = useState("");
  const [postingMessage, setPostingMessage] = useState(false);
  const [busyAction, setBusyAction] = useState(false);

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

  // Real-time live activity overlay: merge SSE `session.runState` onto `detail.members`
  const liveMembers = useMemo<SwarmMemberSummary[]>(() => {
    if (!detail) return [];
    const sessionMap = new Map(sessions.map((s) => [s.id, s]));
    return detail.members.map((m) => {
      if (m.status === "killed") return m;
      const liveSession = sessionMap.get(m.sessionId);
      const rs = liveSession?.runState;
      if (!rs) return m;
      return {
        ...m,
        status: rs.status,
        phase: rs.phase,
        detail: rs.detail,
      };
    });
  }, [detail, sessions]);

  const activeRunningMembers = useMemo(
    () => liveMembers.filter((m) => m.status === "running"),
    [liveMembers],
  );

  const orchestratorMember = useMemo(
    () => liveMembers.find((m) => m.name === "orchestrator") ?? null,
    [liveMembers],
  );
  const workerMembers = useMemo(
    () => liveMembers.filter((m) => m.name !== "orchestrator"),
    [liveMembers],
  );

  const stageProgress = useMemo(() => {
    const stages = detail?.stages ?? [];
    const total = stages.length;
    const doneCount = stages.filter(
      (s) => s.status === "done" || s.status === "skipped",
    ).length;
    const inProgressIdx = stages.findIndex((s) => s.status === "in_progress");
    const failedIdx = stages.findIndex((s) => s.status === "failed");
    const firstPendingIdx = stages.findIndex((s) => s.status === "pending");

    const currentIdx =
      inProgressIdx !== -1
        ? inProgressIdx
        : failedIdx !== -1
          ? failedIdx
          : firstPendingIdx !== -1
            ? firstPendingIdx
            : total > 0
              ? total - 1
              : -1;

    const currentStage = currentIdx >= 0 ? stages[currentIdx] ?? null : null;
    const upcomingStages =
      currentIdx >= 0
        ? stages.slice(currentIdx + 1).filter((s) => s.status === "pending")
        : [];
    const nextStage = upcomingStages[0] ?? null;
    const percent = total > 0 ? Math.round((doneCount / total) * 100) : 0;

    return {
      stages,
      total,
      doneCount,
      currentIdx,
      currentStage,
      nextStage,
      upcomingStages,
      percent,
    };
  }, [detail]);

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
  const selectedStatus = selectedSummary?.status;
  useEffect(() => {
    if (!selectedId || !selectedUpdatedAt) return;
    void loadDetail(selectedId);
  }, [selectedId, selectedUpdatedAt, selectedStatus, loadDetail]);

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

  const renderMemberCard = (m: SwarmMemberSummary) => {
    const isInspecting = activeSessionId === m.sessionId;
    const roleMeta = MEMBER_ROLE_META[m.role];
    const activity = formatMemberActivity(m.status, m.phase, m.detail);
    const isRunning = m.status === "running";

    return (
      <button
        key={m.name}
        type="button"
        onClick={() => onSelectSession(m.sessionId)}
        className={cn(
          "flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left text-sm transition",
          isInspecting
            ? "border-sky-500/80 bg-sky-950/50 text-zinc-100"
            : "border-zinc-800 bg-zinc-900/70 text-zinc-200 hover:border-zinc-700 hover:bg-zinc-800/80",
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "h-2.5 w-2.5 shrink-0 rounded-full",
              isRunning
                ? "animate-pulse bg-emerald-400"
                : m.status === "killed"
                  ? "bg-zinc-600"
                  : m.status === "error"
                    ? "bg-rose-400"
                    : "bg-sky-400",
            )}
          />
          <span className="truncate font-mono font-semibold">@{m.name}</span>
          <span
            className={cn(
              "shrink-0 rounded px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset",
              roleMeta.className,
            )}
          >
            {roleMeta.label}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span
            className={cn(
              "max-w-[150px] truncate text-xs",
              isRunning ? "font-medium text-emerald-300" : "text-zinc-400",
            )}
          >
            {activity}
          </span>
          <span className="text-xs text-sky-400">查看对话 →</span>
        </div>
      </button>
    );
  };

  const renderSubagentsSection = () => {
    if (linkedSubagents.length === 0) return null;
    return (
      <div className="space-y-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
          独立子代理 ({linkedSubagents.length})
        </div>
        <div className="space-y-2">
          {linkedSubagents.map((sub) => {
            const isSelected = activeSessionId === sub.id;
            const status = sub.runState?.status ?? "idle";
            const isRunning = status === "running";
            const roleMeta = sub.subagentRole
              ? SUBAGENT_ROLE_META[sub.subagentRole]
              : null;
            const activity = formatMemberActivity(
              status,
              sub.runState?.phase,
              sub.runState?.detail,
            );

            return (
              <button
                key={sub.id}
                type="button"
                onClick={() => onSelectSession(sub.id)}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left text-sm transition",
                  isSelected
                    ? "border-sky-500/80 bg-sky-950/50 text-zinc-100"
                    : "border-zinc-800 bg-zinc-900/70 text-zinc-200 hover:border-zinc-700 hover:bg-zinc-800/80",
                )}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={cn(
                      "h-2.5 w-2.5 shrink-0 rounded-full",
                      isRunning
                        ? "animate-pulse bg-emerald-400"
                        : status === "error"
                          ? "bg-rose-400"
                          : "bg-sky-400",
                    )}
                  />
                  {roleMeta && (
                    <span
                      className={cn(
                        "shrink-0 rounded px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset",
                        roleMeta.className,
                      )}
                    >
                      {roleMeta.label}
                    </span>
                  )}
                  <span className="truncate font-medium">
                    {sub.subagentTitle || sub.title}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2 text-xs">
                  <span
                    className={cn(
                      isRunning
                        ? "font-medium text-emerald-300"
                        : "text-zinc-400",
                    )}
                  >
                    {activity}
                  </span>
                  <span className="text-zinc-500">{sub.messageCount} 条</span>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const latestBoardMessage =
    detail && detail.messages.length > 0
      ? detail.messages[detail.messages.length - 1]
      : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Top Swarm Switcher Bar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-800/80 bg-zinc-900/30 px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
          {orderedSwarms.length === 0 ? (
            <span className="flex items-center gap-1.5 text-sm font-medium text-zinc-400">
              <Network className="h-4 w-4 text-sky-400" />
              协作中心
            </span>
          ) : (
            orderedSwarms.map((item) => {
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
                    "inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition",
                    selected
                      ? "border-zinc-700 bg-zinc-800 text-zinc-100"
                      : "border-zinc-800/80 bg-zinc-900/50 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200",
                  )}
                >
                  <span className="max-w-[150px] truncate">{item.title}</span>
                  <span
                    className={cn(
                      "rounded px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset",
                      meta.className,
                    )}
                  >
                    {meta.label}
                  </span>
                </button>
              );
            })
          )}
        </div>

        <Button
          onClick={() => void handleRefresh()}
          disabled={refreshing}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40"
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

      {detail ? (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Hero Progress & Now/Next Card */}
          <div className="shrink-0 space-y-3 border-b border-zinc-800 bg-zinc-900/50 p-3.5">
            {/* 1. Header row */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h3 className="truncate text-base font-semibold text-zinc-100">
                  {detail.swarm.title}
                </h3>
                <span className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-xs text-zinc-300">
                  {detail.swarm.workflowId}
                </span>
                <span
                  className={cn(
                    "rounded px-2 py-0.5 text-xs font-medium ring-1 ring-inset",
                    SWARM_STATUS_META[detail.swarm.status].className,
                  )}
                >
                  {SWARM_STATUS_META[detail.swarm.status].label}
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {(detail.swarm.status === "failed" ||
                  detail.swarm.status === "cancelled") && (
                  <Button
                    onClick={() => void handleResume(detail.swarm.id)}
                    disabled={busyAction}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-emerald-500 disabled:opacity-40"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    继续运行
                  </Button>
                )}
                {(detail.swarm.status === "running" ||
                  detail.swarm.status === "waiting_approval") && (
                  <Button
                    onClick={() => void handleCancel(detail.swarm.id)}
                    disabled={busyAction}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-800/70 bg-rose-950/50 px-2.5 py-1.5 text-xs font-medium text-rose-200 transition hover:bg-rose-900/60 disabled:opacity-40"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                    取消
                  </Button>
                )}
                <Button
                  onClick={() => void handleDelete(detail.swarm.id)}
                  disabled={busyAction}
                  className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-400 transition hover:bg-zinc-800 hover:text-rose-300 disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  删除
                </Button>
              </div>
            </div>

            {/* 2. Overall Progress Bar */}
            {stageProgress.total > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs text-zinc-400">
                  <span>
                    阶段进度：已完成 {stageProgress.doneCount} /{" "}
                    {stageProgress.total}
                  </span>
                  <span className="font-mono font-medium text-zinc-300">
                    {stageProgress.percent}%
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-800">
                  <div
                    className={cn(
                      "h-full rounded-full transition-all",
                      detail.swarm.status === "failed"
                        ? "bg-rose-500"
                        : detail.swarm.status === "waiting_approval"
                          ? "bg-amber-400"
                          : "bg-emerald-400",
                    )}
                    style={{
                      width: `${Math.max(
                        stageProgress.percent,
                        detail.swarm.status === "running" ? 8 : 0,
                      )}%`,
                    }}
                  />
                </div>
              </div>
            )}

            {/* 3. NOW Highlight Box */}
            {detail.swarm.status === "waiting_approval" &&
            detail.swarm.pendingApproval ? (
              <div className="space-y-2.5 rounded-xl border border-amber-700/70 bg-amber-950/35 p-3">
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="text-xs font-semibold uppercase tracking-wide text-amber-300">
                      等待你审批
                    </div>
                    <div className="text-sm font-semibold text-amber-100">
                      {detail.swarm.pendingApproval.title}
                    </div>
                    <div className="whitespace-pre-wrap text-[13px] leading-relaxed text-amber-100/90">
                      {detail.swarm.pendingApproval.summary}
                    </div>
                  </div>
                </div>
                <input
                  type="text"
                  value={approvalComment}
                  onChange={(e) => setApprovalComment(e.target.value)}
                  placeholder="可选审批备注或驳回意见..."
                  className="w-full rounded-lg border border-amber-800/60 bg-zinc-950/80 px-3 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-amber-500 focus:outline-none"
                />
                <div className="flex items-center gap-2">
                  <Button
                    onClick={() => void handleApproval("approved")}
                    disabled={resolvingApproval}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-emerald-500 disabled:opacity-40"
                  >
                    批准继续
                  </Button>
                  <Button
                    onClick={() => void handleApproval("rejected")}
                    disabled={resolvingApproval}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-800 bg-rose-950/80 px-3.5 py-1.5 text-xs font-medium text-rose-200 transition hover:bg-rose-900 disabled:opacity-40"
                  >
                    驳回并反馈
                  </Button>
                </div>
              </div>
            ) : detail.swarm.status === "failed" ? (
              <div className="space-y-2.5 rounded-xl border border-rose-800/70 bg-rose-950/35 p-3">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="text-xs font-semibold uppercase tracking-wide text-rose-300">
                      任务已中断
                    </div>
                    <div className="break-words text-sm text-rose-100">
                      {detail.swarm.error || "蜂群运行意外中止，可点击下方按钮恢复执行。"}
                    </div>
                  </div>
                </div>
                <Button
                  onClick={() => void handleResume(detail.swarm.id)}
                  disabled={busyAction}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-emerald-500 disabled:opacity-40"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  继续运行
                </Button>
              </div>
            ) : detail.swarm.status === "completed" ? (
              <div className="space-y-1 rounded-xl border border-emerald-800/70 bg-emerald-950/30 p-3">
                <div className="flex items-center gap-2 text-sm font-semibold text-emerald-200">
                  <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                  蜂群已交付完成
                </div>
                {detail.finalSummary && (
                  <p className="line-clamp-3 whitespace-pre-wrap text-[13px] leading-relaxed text-zinc-300">
                    {detail.finalSummary}
                  </p>
                )}
              </div>
            ) : detail.swarm.status === "cancelled" ? (
              <div className="flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/80 p-3 text-sm text-zinc-400">
                <XCircle className="h-5 w-5 text-zinc-500" />
                任务已取消
              </div>
            ) : (
              /* Running state: unmistakable NOW card */
              <div className="space-y-2.5 rounded-xl border border-emerald-800/70 bg-emerald-950/25 p-3">
                <div className="flex items-start gap-2.5">
                  <Loader2 className="mt-0.5 h-5 w-5 shrink-0 animate-spin text-emerald-400" />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="text-xs font-semibold uppercase tracking-wide text-emerald-300">
                      正在进行
                      {stageProgress.total > 0 && stageProgress.currentIdx >= 0
                        ? ` · 第 ${stageProgress.currentIdx + 1}/${stageProgress.total} 步`
                        : ""}
                    </div>
                    <div className="text-sm font-semibold text-zinc-100">
                      {stageProgress.currentStage
                        ? `${stageProgress.currentStage.label} (${stageProgress.currentStage.id})`
                        : "蜂群协同执行中"}
                    </div>
                    {stageProgress.currentStage?.note && (
                      <div className="text-[13px] text-zinc-300">
                        {stageProgress.currentStage.note}
                      </div>
                    )}
                  </div>
                </div>

                {/* Live Active Member Strip */}
                {activeRunningMembers.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    {activeRunningMembers.map((m) => (
                      <button
                        key={m.name}
                        type="button"
                        onClick={() => onSelectSession(m.sessionId)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-800/70 bg-zinc-950/80 px-2.5 py-1 text-xs text-zinc-100 transition hover:border-emerald-600"
                      >
                        <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
                        <span className="font-mono font-semibold">
                          @{m.name}
                        </span>
                        <span className="text-emerald-300">
                          · {formatMemberActivity(m.status, m.phase, m.detail)}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : latestBoardMessage ? (
                  <div className="truncate rounded-lg bg-zinc-950/60 px-2.5 py-1.5 text-xs text-zinc-400">
                    最新板报 @{latestBoardMessage.from}：
                    {latestBoardMessage.text.replace(/\s+/g, " ").slice(0, 120)}
                  </div>
                ) : null}
              </div>
            )}

            {/* 4. NEXT Strip */}
            {detail.swarm.status !== "completed" &&
              detail.swarm.status !== "cancelled" && (
                <div className="flex items-center gap-2 rounded-lg border border-zinc-800/90 bg-zinc-950/70 px-3 py-2 text-[13px]">
                  <ArrowRight className="h-4 w-4 shrink-0 text-sky-400" />
                  <span className="shrink-0 font-medium text-zinc-400">
                    下一步：
                  </span>
                  {stageProgress.nextStage ? (
                    <div className="flex min-w-0 items-center gap-1.5 truncate">
                      <span className="shrink-0 font-semibold text-zinc-100">
                        {stageProgress.nextStage.label}
                      </span>
                      {stageProgress.upcomingStages.length > 1 && (
                        <span className="truncate text-xs text-zinc-500">
                          {stageProgress.upcomingStages
                            .slice(1, 3)
                            .map((s) => `→ ${s.label}`)
                            .join(" ")}
                        </span>
                      )}
                    </div>
                  ) : (
                    <span className="truncate font-medium text-zinc-200">
                      完成后汇总结果并自动回报主会话
                    </span>
                  )}
                </div>
              )}
          </div>

          {/* Sub-Tabs: 流程与成员 | 共享板报 (N) */}
          <div className="flex shrink-0 items-center gap-1 border-b border-zinc-800 bg-zinc-950 px-3.5 pt-2">
            <button
              type="button"
              onClick={() => setSubTab("overview")}
              className={cn(
                "inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition",
                subTab === "overview"
                  ? "border-sky-400 text-zinc-100"
                  : "border-transparent text-zinc-400 hover:text-zinc-200",
              )}
            >
              <Layers className="h-4 w-4" />
              <span>流程与成员</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab("board")}
              className={cn(
                "inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition",
                subTab === "board"
                  ? "border-sky-400 text-zinc-100"
                  : "border-transparent text-zinc-400 hover:text-zinc-200",
              )}
            >
              <MessageSquareText className="h-4 w-4" />
              <span>共享板报 ({detail.messages.length})</span>
            </button>
          </div>

          {/* Sub-tab Body */}
          {subTab === "overview" ? (
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
              {/* 1. Vertical Stage Stepper */}
              {stageProgress.stages.length > 0 && (
                <div className="space-y-2.5">
                  <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
                    完整步骤清单
                  </div>
                  <ol className="space-y-0">
                    {stageProgress.stages.map((stage, idx) => {
                      const isLast = idx === stageProgress.stages.length - 1;
                      const isNext = stageProgress.nextStage?.id === stage.id;
                      const badge = stageStatusBadge(stage.status, isNext);
                      return (
                        <li key={stage.id} className="relative flex gap-3 pb-3.5 last:pb-0">
                          {!isLast && (
                            <span
                              aria-hidden="true"
                              className="absolute left-2.5 top-6 h-[calc(100%-16px)] w-px bg-zinc-800"
                            />
                          )}
                          <div className="relative z-10 mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-zinc-950">
                            {stage.status === "done" ? (
                              <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                            ) : stage.status === "in_progress" ? (
                              <Loader2 className="h-5 w-5 animate-spin text-amber-400" />
                            ) : stage.status === "failed" ? (
                              <XCircle className="h-5 w-5 text-rose-400" />
                            ) : stage.status === "skipped" ? (
                              <Clock className="h-5 w-5 text-zinc-500" />
                            ) : (
                              <span
                                className={cn(
                                  "flex h-5 w-5 items-center justify-center rounded-full border text-xs font-mono",
                                  isNext
                                    ? "border-sky-500 text-sky-300"
                                    : "border-zinc-700 text-zinc-500",
                                )}
                              >
                                {idx + 1}
                              </span>
                            )}
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span
                                className={cn(
                                  "text-sm font-medium",
                                  stage.status === "in_progress" || isNext
                                    ? "text-zinc-100"
                                    : stage.status === "done"
                                      ? "text-zinc-200"
                                      : "text-zinc-400",
                                )}
                              >
                                {stage.label}
                              </span>
                              <span
                                className={cn(
                                  "rounded px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset",
                                  badge.className,
                                )}
                              >
                                {badge.label}
                              </span>
                            </div>
                            {stage.note && (
                              <p className="mt-1 break-words text-xs leading-relaxed text-zinc-400">
                                {stage.note}
                              </p>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                </div>
              )}

              {/* 2. Swarm Members Tree */}
              <div className="space-y-2.5">
                <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
                  蜂群成员 ({liveMembers.length})
                </div>
                <div className="space-y-2">
                  {orchestratorMember && renderMemberCard(orchestratorMember)}
                  {workerMembers.length > 0 && (
                    <div className="ml-2.5 space-y-2 border-l-2 border-zinc-800 pl-3">
                      {workerMembers.map((w) => renderMemberCard(w))}
                    </div>
                  )}
                </div>
              </div>

              {/* 3. Independent Subagents */}
              {renderSubagentsSection()}
            </div>
          ) : (
            /* Tab 2: Shared Message Board */
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex-1 space-y-3 overflow-y-auto p-3.5">
                {loadingDetail && detail.messages.length === 0 ? (
                  <div className="py-10 text-center text-sm text-zinc-500">
                    加载板报中...
                  </div>
                ) : (
                  detail.messages.map((msg) => (
                    <div
                      key={msg.seq}
                      className="space-y-2 rounded-xl border border-zinc-800/80 bg-zinc-900/50 p-3.5"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-zinc-500">
                            #{msg.seq}
                          </span>
                          <span className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-xs font-medium text-zinc-200">
                            @{msg.from}
                          </span>
                        </div>
                        <span className="font-mono text-xs text-zinc-500">
                          {formatTime(msg.timestamp)}
                        </span>
                      </div>
                      <div className="whitespace-pre-wrap break-words text-sm leading-relaxed text-zinc-200">
                        {renderHighlightedText(
                          msg.text,
                          new Set([
                            "user",
                            "all",
                            "orchestrator",
                            ...detail.members.map((m) => m.name.toLowerCase()),
                          ]),
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="flex items-center gap-2 border-t border-zinc-800 bg-zinc-900/40 p-3">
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
                  className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-600 focus:outline-none"
                />
                <Button
                  onClick={() => void handlePostMessage()}
                  disabled={!boardInput.trim() || postingMessage}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3.5 py-2 text-sm font-medium text-zinc-900 transition hover:bg-zinc-200 disabled:opacity-40"
                >
                  <Send className="h-4 w-4" />
                  发送
                </Button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {linkedSubagents.length > 0 ? (
            <div className="space-y-4">
              {renderSubagentsSection()}
              <p className="text-xs text-zinc-500">
                提示：点击子代理卡片可直接查看其完整对话；在主会话中输入{" "}
                <code className="rounded bg-zinc-800 px-1 py-0.5 font-mono text-zinc-300">
                  /tdd-delivery
                </code>{" "}
                可启动蜂群流水线。
              </p>
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 py-12 text-center text-sm text-zinc-500">
              <Network className="h-6 w-6 text-zinc-600" />
              <span>
                {loadingDetail
                  ? "加载蜂群详情中..."
                  : "暂无活跃蜂群任务，可在对话中输入 /tdd-delivery 启动蜂群"}
              </span>
            </div>
          )}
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
          <Network className="h-4 w-4 text-zinc-400" />
        )}
        <span>蜂群</span>
        {badgeCount > 0 && (
          <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-xs">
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
            <Dialog.Close className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100">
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
