import { Button } from "@base-ui/react/button";
import { Dialog } from "@base-ui/react/dialog";
import { fetchSessionTree } from "@/lib/sessions-api";
import { cn } from "@/lib/utils";
import type {
  NavigateTreeResponse,
  SessionTreeNodeItem,
  SessionTreeNodeKind,
  SessionTreeResponse,
} from "@squared-of-pi/shared";
import { GitFork, Loader2, RefreshCw, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

export interface SessionTreePanelProps {
  sessionId: string | null;
  disabled?: boolean;
  onNavigate: (
    targetId: string,
    summarize: boolean,
  ) => Promise<NavigateTreeResponse>;
}

export interface SessionTreeDrawerProps {
  sessionId: string;
  disabled: boolean;
  onNavigate: (
    targetId: string,
    summarize: boolean,
  ) => Promise<NavigateTreeResponse>;
}

const KIND_BADGE: Record<
  SessionTreeNodeKind,
  { label: string; className: string }
> = {
  user: {
    label: "user",
    className: "bg-sky-950/80 text-sky-300 ring-sky-800/60",
  },
  assistant: {
    label: "assistant",
    className: "bg-emerald-950/80 text-emerald-300 ring-emerald-800/60",
  },
  compaction: {
    label: "compaction",
    className: "bg-fuchsia-950/80 text-fuchsia-300 ring-fuchsia-800/60",
  },
  branch_summary: {
    label: "summary",
    className: "bg-amber-950/80 text-amber-300 ring-amber-800/60",
  },
  model_change: {
    label: "model",
    className: "bg-violet-950/80 text-violet-300 ring-violet-800/60",
  },
  toolResult: {
    label: "tool",
    className: "bg-zinc-800 text-zinc-400 ring-zinc-700",
  },
  other: {
    label: "other",
    className: "bg-zinc-800 text-zinc-400 ring-zinc-700",
  },
};

function TreeNodeRow({
  node,
  depth,
  navigatingId,
  disabled,
  onSelect,
}: {
  node: SessionTreeNodeItem;
  depth: number;
  navigatingId: string | null;
  disabled: boolean;
  onSelect: (targetId: string) => void;
}) {
  const badge = KIND_BADGE[node.kind];
  const isNavigating = navigatingId === node.id;

  return (
    <div>
      <div
        style={{ paddingLeft: `${Math.min(depth, 8) * 14 + 10}px` }}
        className={cn(
          "group flex items-start justify-between gap-2 rounded-lg border px-2.5 py-2 transition",
          node.isLeaf
            ? "border-emerald-700/70 bg-emerald-950/30"
            : node.isOnActiveBranch
              ? "border-zinc-800/90 bg-zinc-900/70"
              : "border-transparent bg-zinc-950/40 opacity-75 hover:border-zinc-800 hover:opacity-100",
        )}
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={cn(
                "rounded px-1.5 py-0.5 font-mono text-xs ring-1",
                badge.className,
              )}
            >
              {badge.label}
            </span>
            <span className="font-mono text-xs text-zinc-500">
              {node.id.slice(0, 8)}
            </span>
            {node.isLeaf && (
              <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-xs font-medium text-emerald-300">
                当前位置
              </span>
            )}
          </div>
          <p className="mt-1.5 line-clamp-2 text-sm text-zinc-200">
            {node.preview}
          </p>
        </div>

        {!node.isLeaf && (
          <Button
            disabled={Boolean(navigatingId) || disabled}
            onClick={() => onSelect(node.id)}
            className="shrink-0 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-300 opacity-85 transition hover:border-sky-600 hover:bg-sky-950/60 hover:text-sky-200 group-hover:opacity-100 disabled:opacity-40"
          >
            {isNavigating ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              "切换"
            )}
          </Button>
        )}
      </div>

      {node.children.length > 0 && (
        <div className="mt-1 space-y-1">
          {node.children.map((child) => (
            <TreeNodeRow
              key={child.id}
              node={child}
              depth={depth + 1}
              navigatingId={navigatingId}
              disabled={disabled}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function SessionTreePanel({
  sessionId,
  disabled = false,
  onNavigate,
}: SessionTreePanelProps) {
  const [tree, setTree] = useState<SessionTreeResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [navigatingId, setNavigatingId] = useState<string | null>(null);
  const [summarize, setSummarize] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadTree = useCallback(async () => {
    if (!sessionId) {
      setTree(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await fetchSessionTree(sessionId);
      setTree(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载分支树失败");
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    void loadTree();
  }, [loadTree]);

  const handleSelectNode = async (targetId: string) => {
    if (navigatingId || disabled) return;
    setNavigatingId(targetId);
    setError(null);
    try {
      const res = await onNavigate(targetId, summarize);
      setTree(res.tree);
    } catch (err) {
      setError(err instanceof Error ? err.message : "切换分支失败");
    } finally {
      setNavigatingId(null);
    }
  };

  if (!sessionId) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-sm text-zinc-500">
        请先选择或创建一个会话
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between border-b border-zinc-800/80 bg-zinc-900/30 px-3.5 py-2.5">
        <span className="font-mono text-xs text-zinc-300">
          会话 {sessionId.slice(0, 8)}
        </span>
        <Button
          onClick={() => void loadTree()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40"
        >
          <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />
          刷新
        </Button>
      </div>

      <div className="border-b border-zinc-800/80 bg-zinc-900/20 px-3.5 py-2">
        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
          <input
            type="checkbox"
            checked={summarize}
            onChange={(e) => setSummarize(e.target.checked)}
            className="h-4 w-4 accent-emerald-400"
          />
          <span>切换时为离开的分支生成摘要（branch_summary）</span>
        </label>
      </div>

      {error && (
        <div className="border-b border-rose-900/70 bg-rose-950/40 px-3.5 py-2 text-sm text-rose-300">
          {error}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-3.5">
        {loading && !tree ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-zinc-500">
            <Loader2 className="h-4 w-4 animate-spin" />
            加载会话树中...
          </div>
        ) : !tree || tree.roots.length === 0 ? (
          <div className="py-12 text-center text-sm text-zinc-500">
            当前会话暂无消息节点
          </div>
        ) : (
          <div className="space-y-2">
            {tree.roots.map((root) => (
              <TreeNodeRow
                key={root.id}
                node={root}
                depth={0}
                navigatingId={navigatingId}
                disabled={disabled}
                onSelect={(id) => void handleSelectNode(id)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function SessionTreeDrawer({
  sessionId,
  disabled,
  onNavigate,
}: SessionTreeDrawerProps) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        disabled={disabled}
        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
      >
        <GitFork className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
        <span>分支树</span>
      </Dialog.Trigger>

      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/60 backdrop-blur-[1px]" />
        <Dialog.Popup className="fixed inset-y-0 right-0 z-50 flex w-full max-w-2xl flex-col border-l border-zinc-800 bg-zinc-950 text-zinc-100 shadow-2xl">
          <div className="flex h-12 shrink-0 items-center justify-between border-b border-zinc-800 px-4">
            <div className="flex items-center gap-2">
              <GitFork className="h-4 w-4 text-emerald-400" />
              <Dialog.Title className="text-sm font-semibold">
                会话分支树（/tree）
              </Dialog.Title>
            </div>
            <Dialog.Close className="rounded-lg p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <SessionTreePanel
            sessionId={sessionId}
            disabled={disabled}
            onNavigate={onNavigate}
          />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
