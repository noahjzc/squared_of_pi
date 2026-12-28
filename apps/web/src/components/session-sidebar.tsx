import { Button } from "@base-ui/react/button";
import { cn } from "@/lib/utils";
import type {
  ChatStreamPhase,
  SessionSummary,
  SubagentRole,
} from "@squared-of-pi/shared";
import {
  ChevronDown,
  ChevronRight,
  MessageSquare,
  PanelLeftClose,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function cwdBasename(cwd: string | undefined): string | null {
  if (!cwd) return null;
  const trimmed = cwd.replace(/\/+$/, "");
  const parts = trimmed.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? null;
}

function formatCompactPhase(
  phase?: ChatStreamPhase,
  detail?: string,
): string {
  switch (phase) {
    case "thinking":
      return "思考中";
    case "responding":
      return "生成中";
    case "tool":
      return detail ? `工具 ${detail}` : "工具中";
    case "compacting":
      return "压缩中";
    case "retrying":
      return "重试中";
    default:
      return "运行中";
  }
}

export const SUBAGENT_ROLE_META: Record<
  SubagentRole,
  { label: string; className: string }
> = {
  research: {
    label: "调研",
    className: "bg-sky-950/80 text-sky-300 ring-sky-800/60",
  },
  coder: {
    label: "编码",
    className: "bg-amber-950/80 text-amber-300 ring-amber-800/60",
  },
  verifier: {
    label: "验收",
    className: "bg-purple-950/80 text-purple-300 ring-purple-800/60",
  },
};

export interface SessionSidebarProps {
  sessions: SessionSummary[];
  activeSessionId: string | null;
  unreadResults: Record<string, "done" | "error">;
  onCreate: () => void;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onRename: (id: string, nextName: string) => Promise<void>;
  onCollapse?: () => void;
}

export function SessionSidebar({
  sessions,
  activeSessionId,
  unreadResults,
  onCreate,
  onSelect,
  onDelete,
  onRename,
  onCollapse,
}: SessionSidebarProps) {
  const [collapsedParents, setCollapsedParents] = useState<
    Record<string, boolean>
  >({});
  const [searchQuery, setSearchQuery] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState("");
  const [savingRename, setSavingRename] = useState(false);

  const { roots, childrenByParent } = useMemo(() => {
    const idSet = new Set(sessions.map((s) => s.id));
    const childMap = new Map<string, SessionSummary[]>();
    const rootList: SessionSummary[] = [];

    for (const s of sessions) {
      if (s.parentSessionId && idSet.has(s.parentSessionId)) {
        const list = childMap.get(s.parentSessionId) ?? [];
        list.push(s);
        childMap.set(s.parentSessionId, list);
      } else {
        rootList.push(s);
      }
    }

    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return { roots: rootList, childrenByParent: childMap };
    }

    const matches = (s: SessionSummary) => {
      const title = (s.subagentTitle || s.title).toLowerCase();
      const ws = (cwdBasename(s.cwd) ?? "").toLowerCase();
      return title.includes(q) || ws.includes(q);
    };

    const filteredRoots: SessionSummary[] = [];
    const filteredChildren = new Map<string, SessionSummary[]>();

    for (const root of rootList) {
      const children = childMap.get(root.id) ?? [];
      const matchingChildren = children.filter(matches);
      if (matches(root)) {
        filteredRoots.push(root);
        filteredChildren.set(root.id, children);
      } else if (matchingChildren.length > 0) {
        filteredRoots.push(root);
        filteredChildren.set(root.id, matchingChildren);
      }
    }

    return { roots: filteredRoots, childrenByParent: filteredChildren };
  }, [sessions, searchQuery]);

  const toggleCollapse = (parentId: string) => {
    setCollapsedParents((prev) => ({
      ...prev,
      [parentId]: !prev[parentId],
    }));
  };

  const startEditing = (item: SessionSummary) => {
    setEditingId(item.id);
    setEditingValue(item.subagentTitle || item.title);
  };

  const cancelEditing = () => {
    setEditingId(null);
    setEditingValue("");
  };

  const commitRename = async (id: string) => {
    const trimmed = editingValue.trim();
    if (!trimmed || savingRename) {
      cancelEditing();
      return;
    }
    setSavingRename(true);
    try {
      await onRename(id, trimmed);
    } catch {
      // ignore transient rename failure
    } finally {
      setSavingRename(false);
      setEditingId(null);
      setEditingValue("");
    }
  };

  const renderSessionItem = (
    item: SessionSummary,
    options?: {
      isChild?: boolean;
      childCount?: number;
      isCollapsed?: boolean;
      onToggleCollapse?: () => void;
    },
  ) => {
    const active = item.id === activeSessionId;
    const isRunning = item.runState?.status === "running";
    const unread = !isRunning ? unreadResults[item.id] : undefined;
    const roleMeta = item.subagentRole
      ? SUBAGENT_ROLE_META[item.subagentRole]
      : null;
    const isEditing = editingId === item.id;

    return (
      <div className="group relative">
        {isEditing ? (
          <div className="rounded-lg border border-sky-500/70 bg-zinc-900 px-2 py-1.5">
            <input
              type="text"
              autoFocus
              value={editingValue}
              disabled={savingRename}
              maxLength={80}
              onChange={(e) => setEditingValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void commitRename(item.id);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  cancelEditing();
                }
              }}
              onBlur={() => void commitRename(item.id)}
              className="w-full bg-transparent text-xs text-zinc-100 focus:outline-none"
            />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => onSelect(item.id)}
            onDoubleClick={(e) => {
              e.stopPropagation();
              startEditing(item);
            }}
            className={cn(
              "flex w-full flex-col rounded-lg text-left transition",
              options?.isChild
                ? "px-2 py-1.5 pr-12"
                : (options?.childCount ?? 0) > 0
                  ? "px-2.5 py-2 pr-20"
                  : "px-2.5 py-2 pr-14",
              active
                ? "bg-zinc-800/90 text-zinc-100"
                : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200",
            )}
          >
            <span className="flex items-center gap-1.5 truncate text-xs font-medium">
              {isRunning ? (
                <span
                  title="后台运行中"
                  className="inline-flex h-2 w-2 shrink-0 animate-pulse rounded-full bg-emerald-400"
                />
              ) : unread === "done" ? (
                <span
                  title="后台任务已完成"
                  className="inline-flex h-2 w-2 shrink-0 rounded-full bg-sky-400"
                />
              ) : unread === "error" ? (
                <span
                  title="后台任务出错"
                  className="inline-flex h-2 w-2 shrink-0 rounded-full bg-rose-400"
                />
              ) : !options?.isChild ? (
                <MessageSquare className="h-3.5 w-3.5 shrink-0 opacity-70" />
              ) : null}

              {roleMeta && (
                <span
                  className={cn(
                    "shrink-0 rounded px-1 py-0.2 text-[10px] font-medium ring-1 ring-inset",
                    roleMeta.className,
                  )}
                >
                  {roleMeta.label}
                </span>
              )}

              <span className="truncate">
                {item.subagentTitle || item.title}
              </span>
            </span>

            <span
              className={cn(
                "mt-1 flex items-center gap-1.5 text-[11px] text-zinc-500",
                options?.isChild ? "pl-1" : "pl-4",
              )}
            >
              {isRunning ? (
                <span className="max-w-[120px] truncate rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                  {formatCompactPhase(
                    item.runState?.phase,
                    item.runState?.detail,
                  )}
                </span>
              ) : unread === "done" ? (
                <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                  完成
                </span>
              ) : unread === "error" ? (
                <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-300">
                  出错
                </span>
              ) : (
                <span>
                  {item.messageCount} 条消息 · {formatShortTime(item.updatedAt)}
                </span>
              )}

              {!options?.isChild && cwdBasename(item.cwd) && (
                <span
                  title={item.cwd}
                  className="max-w-[84px] truncate rounded bg-zinc-800/80 px-1 py-0.5 font-mono text-[10px] text-zinc-400"
                >
                  {cwdBasename(item.cwd)}
                </span>
              )}
            </span>
          </button>
        )}

        {!isEditing && options && (options.childCount ?? 0) > 0 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              options.onToggleCollapse?.();
            }}
            title={options.isCollapsed ? "展开子会话" : "折叠子会话"}
            className="absolute right-12 top-2 inline-flex h-6 items-center gap-0.5 rounded px-1 text-[10px] text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
          >
            {options.isCollapsed ? (
              <ChevronRight className="h-3 w-3" />
            ) : (
              <ChevronDown className="h-3 w-3" />
            )}
            <span>{options.childCount}</span>
          </button>
        )}

        {!isEditing && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              startEditing(item);
            }}
            aria-label="重命名会话"
            title="重命名会话（或双击标题）"
            className="absolute right-7 top-2 inline-flex h-6 w-6 items-center justify-center rounded-md text-zinc-500 opacity-0 transition hover:bg-zinc-800 hover:text-zinc-200 group-hover:opacity-100"
          >
            <Pencil className="h-3 w-3" />
          </button>
        )}

        {!isEditing && (
          <Button
            onClick={() => onDelete(item.id)}
            disabled={isRunning}
            aria-label="删除会话"
            title={isRunning ? "运行中的会话不可删除" : "删除会话"}
            className="absolute right-1.5 top-2 inline-flex h-6 w-6 items-center justify-center rounded-md text-zinc-500 opacity-0 transition hover:bg-zinc-800 hover:text-rose-400 group-hover:opacity-100 disabled:opacity-0"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
    );
  };

  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-zinc-800/80 bg-zinc-950">
      <div className="flex h-12 items-center justify-between border-b border-zinc-800/80 px-3">
        <div className="flex items-center gap-1.5">
          {onCollapse && (
            <button
              type="button"
              onClick={onCollapse}
              aria-label="折叠侧边栏"
              title="折叠侧边栏"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
            >
              <PanelLeftClose className="h-4 w-4" />
            </button>
          )}
          <span className="text-sm font-semibold tracking-tight text-zinc-100">
            Squared of Pi
          </span>
        </div>
        <Button
          onClick={onCreate}
          aria-label="新建对话"
          className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800"
        >
          <Plus className="h-3.5 w-3.5" />
          新建
        </Button>
      </div>

      {/* Session search input */}
      <div className="border-b border-zinc-800/60 px-2 py-2">
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-zinc-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索会话或项目..."
            className="w-full rounded-lg border border-zinc-800 bg-zinc-900/70 py-1 pl-8 pr-7 text-xs text-zinc-200 placeholder:text-zinc-500 focus:border-zinc-600 focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="清除搜索"
              className="absolute right-2 text-zinc-500 hover:text-zinc-300"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2">
        {roots.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-zinc-500">
            {searchQuery ? "无匹配会话" : "暂无历史会话"}
          </p>
        ) : (
          <ul className="space-y-1">
            {roots.map((root) => {
              const children = childrenByParent.get(root.id) ?? [];
              const hasRunningChild = children.some(
                (c) => c.runState?.status === "running",
              );
              const isCollapsed =
                Boolean(collapsedParents[root.id]) &&
                !hasRunningChild &&
                !searchQuery;

              return (
                <li key={root.id}>
                  {renderSessionItem(root, {
                    childCount: children.length,
                    isCollapsed,
                    onToggleCollapse: () => toggleCollapse(root.id),
                  })}

                  {children.length > 0 && !isCollapsed && (
                    <ul className="ml-3.5 mt-1 space-y-1 border-l border-zinc-800/80 pl-2">
                      {children.map((child) => (
                        <li key={child.id}>
                          {renderSessionItem(child, { isChild: true })}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
