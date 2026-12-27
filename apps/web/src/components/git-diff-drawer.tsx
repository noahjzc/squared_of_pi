import { Button } from "@base-ui/react/button";
import { Dialog } from "@base-ui/react/dialog";
import { cn } from "@/lib/utils";
import type {
  GitDiffFile,
  GitDiffFileStatus,
  GitDiffResponse,
  GitRevertRequest,
} from "@squared-of-pi/shared";
import {
  GitBranch,
  GitCompareArrows,
  Loader2,
  RefreshCw,
  Undo2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

export interface GitDiffDrawerProps {
  data: GitDiffResponse | null;
  disabled: boolean;
  onRefresh: () => Promise<void>;
  onRevert: (req: GitRevertRequest) => Promise<void>;
}

const STATUS_BADGE: Record<
  GitDiffFileStatus,
  { label: string; className: string }
> = {
  modified: {
    label: "M",
    className: "bg-amber-950/80 text-amber-300 ring-amber-800/60",
  },
  added: {
    label: "A",
    className: "bg-emerald-950/80 text-emerald-300 ring-emerald-800/60",
  },
  deleted: {
    label: "D",
    className: "bg-rose-950/80 text-rose-300 ring-rose-800/60",
  },
  renamed: {
    label: "R",
    className: "bg-sky-950/80 text-sky-300 ring-sky-800/60",
  },
  untracked: {
    label: "?",
    className: "bg-violet-950/80 text-violet-300 ring-violet-800/60",
  },
};

function renderUnifiedDiff(diff: string) {
  if (!diff.trim()) {
    return (
      <div className="p-4 text-xs text-zinc-500">
        （无文本差异内容，可能是空文件或权限变更）
      </div>
    );
  }

  return (
    <pre className="p-3 font-mono text-[11px] leading-relaxed">
      {diff.split("\n").map((line, i) => {
        let cls = "text-zinc-300";
        if (line.startsWith("@@")) {
          cls = "bg-cyan-950/40 text-cyan-300";
        } else if (line.startsWith("+") && !line.startsWith("+++")) {
          cls = "bg-emerald-950/40 text-emerald-300";
        } else if (line.startsWith("-") && !line.startsWith("---")) {
          cls = "bg-rose-950/40 text-rose-300";
        } else if (
          line.startsWith("diff ") ||
          line.startsWith("index ") ||
          line.startsWith("---") ||
          line.startsWith("+++")
        ) {
          cls = "text-zinc-500";
        }
        return (
          <div key={i} className={cn("whitespace-pre-wrap break-all px-1.5", cls)}>
            {line || " "}
          </div>
        );
      })}
    </pre>
  );
}

export function GitDiffDrawer({
  data,
  disabled,
  onRefresh,
  onRevert,
}: GitDiffDrawerProps) {
  const [open, setOpen] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [revertingKey, setRevertingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const totalFiles = data?.totalFiles ?? 0;

  const flatEntries = useMemo(() => {
    const list: Array<{
      key: string;
      projectPath: string;
      projectName: string;
      file: GitDiffFile;
    }> = [];
    for (const proj of data?.projects ?? []) {
      for (const file of proj.files) {
        list.push({
          key: `${proj.projectPath}::${file.path}`,
          projectPath: proj.projectPath,
          projectName: proj.projectName,
          file,
        });
      }
    }
    return list;
  }, [data]);

  useEffect(() => {
    if (!open) return;
    if (flatEntries.length === 0) {
      setSelectedKey(null);
      return;
    }
    if (!selectedKey || !flatEntries.some((e) => e.key === selectedKey)) {
      setSelectedKey(flatEntries[0]!.key);
    }
  }, [open, flatEntries, selectedKey]);

  const activeEntry = useMemo(
    () => flatEntries.find((e) => e.key === selectedKey) ?? null,
    [flatEntries, selectedKey],
  );

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setError(null);
    try {
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "刷新失败");
    } finally {
      setRefreshing(false);
    }
  };

  const handleRevert = async (projectPath: string, filePath: string) => {
    const key = `${projectPath}::${filePath}`;
    if (revertingKey) return;
    setRevertingKey(key);
    setError(null);
    try {
      await onRevert({ projectPath, filePath });
    } catch (err) {
      setError(err instanceof Error ? err.message : "撤销失败");
    } finally {
      setRevertingKey(null);
    }
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) void handleRefresh();
      }}
    >
      <Dialog.Trigger
        disabled={disabled}
        className={cn(
          "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition disabled:opacity-40",
          totalFiles > 0
            ? "border-amber-700/70 bg-amber-950/50 text-amber-200 hover:bg-amber-900/50"
            : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100",
        )}
      >
        <GitCompareArrows className="h-3.5 w-3.5 shrink-0" />
        <span>Diff ({totalFiles})</span>
      </Dialog.Trigger>

      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/60 backdrop-blur-[1px]" />
        <Dialog.Popup className="fixed inset-y-0 right-0 z-50 flex w-full max-w-4xl flex-col border-l border-zinc-800 bg-zinc-950 text-zinc-100 shadow-2xl">
          <div className="flex h-12 shrink-0 items-center justify-between border-b border-zinc-800 px-4">
            <div className="flex items-center gap-2">
              <GitCompareArrows className="h-4 w-4 text-amber-400" />
              <Dialog.Title className="text-sm font-semibold">
                实时 Git 变更 ({totalFiles})
              </Dialog.Title>
            </div>
            <div className="flex items-center gap-2">
              <Button
                onClick={() => void handleRefresh()}
                disabled={refreshing}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40"
              >
                <RefreshCw
                  className={cn("h-3.5 w-3.5", refreshing && "animate-spin")}
                />
                刷新
              </Button>
              <Dialog.Close className="rounded-lg p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100">
                <X className="h-4 w-4" />
              </Dialog.Close>
            </div>
          </div>

          {error && (
            <div className="border-b border-rose-900/70 bg-rose-950/40 px-4 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <div className="flex min-h-0 flex-1">
            <div className="w-80 shrink-0 overflow-y-auto border-r border-zinc-800 bg-zinc-900/40 p-3">
              {!data || data.projects.length === 0 ? (
                <div className="py-8 text-center text-xs text-zinc-500">
                  暂无项目
                </div>
              ) : (
                <div className="space-y-4">
                  {data.projects.map((proj) => (
                    <div key={proj.projectPath}>
                      <div className="mb-1.5 flex items-center justify-between gap-2 px-1">
                        <span className="truncate font-mono text-xs font-semibold text-zinc-200">
                          {proj.projectName}
                        </span>
                        {proj.isGitRepo ? (
                          <span className="inline-flex items-center gap-1 rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                            <GitBranch className="h-2.5 w-2.5" />
                            {proj.branch ?? "HEAD"}
                          </span>
                        ) : (
                          <span className="text-[10px] text-zinc-500">
                            非 Git 仓库
                          </span>
                        )}
                      </div>

                      {proj.files.length === 0 ? (
                        <div className="rounded-lg border border-zinc-800/60 bg-zinc-950/40 px-2.5 py-2 text-[11px] text-zinc-500">
                          工作区干净
                        </div>
                      ) : (
                        <div className="space-y-1">
                          {proj.files.map((file) => {
                            const key = `${proj.projectPath}::${file.path}`;
                            const active = key === selectedKey;
                            const badge = STATUS_BADGE[file.status];
                            const isReverting = revertingKey === key;

                            return (
                              <div
                                key={key}
                                className={cn(
                                  "group flex items-center gap-1.5 rounded-lg border px-2 py-1.5 transition",
                                  active
                                    ? "border-sky-700/80 bg-sky-950/40"
                                    : "border-transparent bg-zinc-900/60 hover:border-zinc-800 hover:bg-zinc-800/60",
                                )}
                              >
                                <button
                                  type="button"
                                  onClick={() => setSelectedKey(key)}
                                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                                >
                                  <span
                                    className={cn(
                                      "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded font-mono text-[10px] font-semibold ring-1",
                                      badge.className,
                                    )}
                                  >
                                    {badge.label}
                                  </span>
                                  <span
                                    title={file.path}
                                    className="truncate font-mono text-[11px] text-zinc-200"
                                  >
                                    {file.path}
                                  </span>
                                </button>
                                <span className="shrink-0 font-mono text-[10px]">
                                  <span className="text-emerald-400">
                                    +{file.additions}
                                  </span>
                                  <span className="ml-1 text-rose-400">
                                    -{file.deletions}
                                  </span>
                                </span>
                                <button
                                  type="button"
                                  disabled={Boolean(revertingKey)}
                                  onClick={() =>
                                    void handleRevert(proj.projectPath, file.path)
                                  }
                                  title="撤销该文件变更"
                                  className="shrink-0 rounded p-1 text-zinc-500 transition hover:bg-rose-950/70 hover:text-rose-300 disabled:opacity-40"
                                >
                                  {isReverting ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <Undo2 className="h-3 w-3" />
                                  )}
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="min-w-0 flex-1 overflow-auto bg-zinc-950">
              {activeEntry ? (
                <div>
                  <div className="sticky top-0 flex items-center justify-between border-b border-zinc-800 bg-zinc-900/90 px-4 py-2 backdrop-blur-sm">
                    <div className="min-w-0 truncate font-mono text-xs text-zinc-200">
                      <span className="text-zinc-500">
                        {activeEntry.projectName}/
                      </span>
                      {activeEntry.file.path}
                    </div>
                    <Button
                      disabled={Boolean(revertingKey)}
                      onClick={() =>
                        void handleRevert(
                          activeEntry.projectPath,
                          activeEntry.file.path,
                        )
                      }
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-rose-800/70 bg-rose-950/50 px-2.5 py-1 text-[11px] text-rose-200 transition hover:bg-rose-900/60 disabled:opacity-40"
                    >
                      <Undo2 className="h-3 w-3" />
                      撤销此文件
                    </Button>
                  </div>
                  {renderUnifiedDiff(activeEntry.file.diff)}
                </div>
              ) : (
                <div className="flex h-full items-center justify-center text-xs text-zinc-500">
                  {totalFiles === 0
                    ? "当前所选项目均无未提交变更"
                    : "点击左侧文件查看 Unified Diff"}
                </div>
              )}
            </div>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
