import { GitDiffPanel } from "@/components/git-diff-drawer";
import { SessionTreePanel } from "@/components/session-tree-drawer";
import { SwarmPanel } from "@/components/swarm-drawer";
import { TasksPanel } from "@/components/tasks-drawer";
import { cn } from "@/lib/utils";
import type {
  BackgroundTaskSummary,
  GitDiffResponse,
  GitRevertRequest,
  NavigateTreeResponse,
  SessionSummary,
  SwarmSummary,
} from "@squared-of-pi/shared";
import {
  GitCompareArrows,
  GitFork,
  Network,
  Terminal,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

export type InspectorTab = "diff" | "swarm" | "tasks" | "tree";

export interface InspectorState {
  open: boolean;
  tab: InspectorTab;
  width: number;
}

const STORAGE_KEY = "squared_of_pi:inspector_dock";
const MIN_WIDTH = 400;
const MAX_WIDTH = 900;
const DEFAULT_WIDTH = 540;
const VALID_TABS: readonly InspectorTab[] = ["diff", "swarm", "tasks", "tree"];

function clampWidth(w: number): number {
  if (!Number.isFinite(w)) return DEFAULT_WIDTH;
  return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(w)));
}

export function loadInspectorState(): InspectorState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { open: false, tab: "diff", width: DEFAULT_WIDTH };
    }
    const parsed = JSON.parse(raw) as Partial<InspectorState>;
    const tab =
      typeof parsed.tab === "string" &&
      (VALID_TABS as readonly string[]).includes(parsed.tab)
        ? (parsed.tab as InspectorTab)
        : "diff";
    return {
      open: Boolean(parsed.open),
      tab,
      width: clampWidth(Number(parsed.width ?? DEFAULT_WIDTH)),
    };
  } catch {
    return { open: false, tab: "diff", width: DEFAULT_WIDTH };
  }
}

export function saveInspectorState(state: InspectorState): void {
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        open: state.open,
        tab: state.tab,
        width: clampWidth(state.width),
      }),
    );
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export interface InspectorDockProps {
  open: boolean;
  activeTab: InspectorTab;
  width: number;
  onSelectTab: (tab: InspectorTab) => void;
  onWidthChange: (width: number) => void;
  onClose: () => void;

  // Diff
  gitDiff: GitDiffResponse | null;
  diffDisabled: boolean;
  onRefreshDiff: () => Promise<void>;
  onRevertGitFile: (req: GitRevertRequest) => Promise<void>;

  // Swarm & Subagents
  swarms: SwarmSummary[];
  sessions: SessionSummary[];
  onRefreshSwarms: () => Promise<void>;
  onSelectSession: (sessionId: string) => void;

  // Tasks
  backgroundTasks: BackgroundTaskSummary[];
  activeSessionId: string | null;
  onRefreshTasks: () => Promise<void>;
  onKillTask: (taskId: string) => Promise<void>;

  // Session Tree
  treeDisabled: boolean;
  onNavigateTree: (
    targetId: string,
    summarize: boolean,
  ) => Promise<NavigateTreeResponse>;
}

export function InspectorDock({
  open,
  activeTab,
  width,
  onSelectTab,
  onWidthChange,
  onClose,
  gitDiff,
  diffDisabled,
  onRefreshDiff,
  onRevertGitFile,
  swarms,
  sessions,
  onRefreshSwarms,
  onSelectSession,
  backgroundTasks,
  activeSessionId,
  onRefreshTasks,
  onKillTask,
  treeDisabled,
  onNavigateTree,
}: InspectorDockProps) {
  const [dragging, setDragging] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  if (!open) return null;

  const diffCount = gitDiff?.totalFiles ?? 0;
  const waitingSwarms = swarms.filter(
    (s) => s.status === "waiting_approval",
  ).length;
  const runningSwarms = swarms.filter((s) => s.status === "running").length;
  const runningSubagents = sessions.filter(
    (s) =>
      !s.swarmId &&
      Boolean(s.parentSessionId || s.subagentRole) &&
      s.runState?.status === "running",
  ).length;
  const activeSwarms = waitingSwarms + runningSwarms + runningSubagents;

  const sessionTasks = activeSessionId
    ? backgroundTasks.filter((t) => t.sessionId === activeSessionId)
    : backgroundTasks;
  const runningTasks = sessionTasks.filter(
    (t) => t.status === "running",
  ).length;

  const handleStartResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = width;

    setDragging(true);
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";

    const onMove = (ev: MouseEvent) => {
      const delta = startX - ev.clientX;
      onWidthChange(clampWidth(startWidth + delta));
    };

    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      setDragging(false);
      cleanupRef.current = null;
    };

    const onUp = () => {
      cleanup();
    };

    cleanupRef.current = cleanup;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  return (
    <aside
      style={{ width: `${clampWidth(width)}px` }}
      className="relative flex h-full shrink-0 flex-col border-l border-zinc-800/80 bg-zinc-950"
    >
      {/* Draggable left resize handle */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="调整右侧检查器宽度"
        onMouseDown={handleStartResize}
        className={cn(
          "absolute -left-1 top-0 z-20 h-full w-2 cursor-col-resize transition",
          dragging ? "bg-sky-500/40" : "hover:bg-sky-500/25",
        )}
      />

      {/* 4-tab bar + close button */}
      <div className="flex shrink-0 items-center justify-between gap-1.5 border-b border-zinc-800/80 px-2.5 py-2">
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
          <button
            type="button"
            onClick={() => onSelectTab("diff")}
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium transition",
              activeTab === "diff"
                ? "bg-zinc-800 text-zinc-100"
                : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200",
            )}
          >
            <GitCompareArrows className="h-4 w-4 text-amber-400" />
            <span>Diff</span>
            {diffCount > 0 && (
              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-xs text-amber-300">
                {diffCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => onSelectTab("swarm")}
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium transition",
              activeTab === "swarm"
                ? "bg-zinc-800 text-zinc-100"
                : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200",
            )}
          >
            {waitingSwarms > 0 ? (
              <span className="inline-flex h-2.5 w-2.5 animate-pulse rounded-full bg-amber-400" />
            ) : runningSwarms > 0 || runningSubagents > 0 ? (
              <span className="inline-flex h-2.5 w-2.5 animate-pulse rounded-full bg-emerald-400" />
            ) : (
              <Network className="h-4 w-4 text-sky-400" />
            )}
            <span>蜂群</span>
            {activeSwarms > 0 && (
              <span
                className={cn(
                  "rounded px-1.5 py-0.5 font-mono text-xs",
                  waitingSwarms > 0
                    ? "bg-amber-500/20 text-amber-200"
                    : "bg-emerald-500/20 text-emerald-200",
                )}
              >
                {activeSwarms}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => onSelectTab("tasks")}
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium transition",
              activeTab === "tasks"
                ? "bg-zinc-800 text-zinc-100"
                : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200",
            )}
          >
            {runningTasks > 0 ? (
              <span className="inline-flex h-2.5 w-2.5 animate-pulse rounded-full bg-emerald-400" />
            ) : (
              <Terminal className="h-4 w-4 text-emerald-400" />
            )}
            <span>任务</span>
            {runningTasks > 0 && (
              <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono text-xs text-emerald-200">
                {runningTasks}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => onSelectTab("tree")}
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium transition",
              activeTab === "tree"
                ? "bg-zinc-800 text-zinc-100"
                : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200",
            )}
          >
            <GitFork className="h-4 w-4 text-emerald-400" />
            <span>分支树</span>
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="关闭检查器"
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
        >
          <X className="h-4.5 w-4.5" />
        </button>
      </div>

      {/* Tab content */}
      <div className="flex min-h-0 flex-1 flex-col">
        {activeTab === "diff" && (
          <GitDiffPanel
            data={gitDiff}
            disabled={diffDisabled}
            onRefresh={onRefreshDiff}
            onRevert={onRevertGitFile}
          />
        )}
        {activeTab === "swarm" && (
          <SwarmPanel
            swarms={swarms}
            sessions={sessions}
            activeSessionId={activeSessionId}
            onRefresh={onRefreshSwarms}
            onSelectSession={onSelectSession}
          />
        )}
        {activeTab === "tasks" && (
          <TasksPanel
            tasks={backgroundTasks}
            activeSessionId={activeSessionId}
            onRefresh={onRefreshTasks}
            onKill={onKillTask}
          />
        )}
        {activeTab === "tree" && (
          <SessionTreePanel
            sessionId={activeSessionId}
            disabled={treeDisabled}
            onNavigate={onNavigateTree}
          />
        )}
      </div>
    </aside>
  );
}
