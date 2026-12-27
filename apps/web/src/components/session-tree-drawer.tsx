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
import { useEffect, useState } from "react";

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
  onSelect,
}: {
  node: SessionTreeNodeItem;
  depth: number;
  navigatingId: string | null;
  onSelect: (targetId: string) => void;
}) {
  const badge = KIND_BADGE[node.kind];
  const isNavigating = navigatingId === node.id;

  return (
    <div>
      <div
        style={{ paddingLeft: `${Math.min(depth, 8) * 16 + 8}px` }}
        className={cn(
          "group flex items-start justify-between gap-2 rounded-lg border px-2 py-1.5 transition",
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
                "rounded px-1.5 py-0.5 font-mono text-[10px] ring-1",
                badge.className,
              )}
            >
              {badge.label}
            </span>
            <span className="font-mono text-[10px] text-zinc-500">
              {node.id.slice(0, 8)}
            </span>
            {node.isLeaf && (
              <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                当前位置
              </span>
            )}
          </div>
          <p className="mt-1 line-clamp-2 text-xs text-zinc-200">
            {node.preview}
          </p>
        </div>

        {!node.isLeaf && (
          <Button
            disabled={Boolean(navigatingId)}
            onClick={() => onSelect(node.id)}
            className="shrink-0 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 opacity-80 transition hover:border-sky-600 hover:bg-sky-950/60 hover:text-sky-200 group-hover:opacity-100 disabled:opacity-40"
          >
            {isNavigating ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              "切换到此节点"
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
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function SessionTreeDrawer({
  sessionId,
  disabled,
  onNavigate,
}: SessionTreeDrawerProps) {
  const [open, setOpen] = useState(false);
  const [tree, setTree] = useState<SessionTreeResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [navigatingId, setNavigatingId] = useState<string | null>(null);
  const [summarize, setSummarize] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadTree = async () => {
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
  };

  useEffect(() => {
    if (open) {
      void loadTree();
    }
  }, [open, sessionId]);

  const handleSelectNode = async (targetId: string) => {
    if (navigatingId) return;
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
              <span className="font-mono text-[11px] text-zinc-500">
                {sessionId.slice(0, 8)}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Button
                onClick={() => void loadTree()}
                disabled={loading}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40"
              >
                <RefreshCw
                  className={cn("h-3.5 w-3.5", loading && "animate-spin")}
                />
                刷新
              </Button>
              <Dialog.Close className="rounded-lg p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100">
                <X className="h-4 w-4" />
              </Dialog.Close>
            </div>
          </div>

          <div className="border-b border-zinc-800/80 bg-zinc-900/40 px-4 py-2">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
              <input
                type="checkbox"
                checked={summarize}
                onChange={(e) => setSummarize(e.target.checked)}
                className="h-3.5 w-3.5 accent-emerald-400"
              />
              <span>切换时为离开的分支生成摘要（branch_summary）</span>
            </label>
          </div>

          {error && (
            <div className="border-b border-rose-900/70 bg-rose-950/40 px-4 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {loading && !tree ? (
              <div className="flex items-center justify-center gap-2 py-12 text-xs text-zinc-500">
                <Loader2 className="h-4 w-4 animate-spin" />
                加载会话树中...
              </div>
            ) : !tree || tree.roots.length === 0 ? (
              <div className="py-12 text-center text-xs text-zinc-500">
                当前会话暂无消息节点
              </div>
            ) : (
              <div className="space-y-1.5">
                {tree.roots.map((root) => (
                  <TreeNodeRow
                    key={root.id}
                    node={root}
                    depth={0}
                    navigatingId={navigatingId}
                    onSelect={(id) => void handleSelectNode(id)}
                  />
                ))}
              </div>
            )}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
