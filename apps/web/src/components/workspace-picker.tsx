import { Button } from "@base-ui/react/button";
import { Dialog } from "@base-ui/react/dialog";
import { fetchWorkspaceChildren } from "@/lib/sessions-api";
import type { DirectoryChild, WorkspaceProject } from "@squared-of-pi/shared";
import { FolderGit2, FolderOpen, FolderSearch, Loader2, Plus, X } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";

function shortenPath(fullPath: string): string {
  const parts = fullPath.split("/").filter(Boolean);
  if (parts.length <= 2) return fullPath;
  return `…/${parts.slice(-2).join("/")}`;
}

function parentDirOf(p: string): string {
  const normalized = p.replace(/\/+$/, "");
  const idx = normalized.lastIndexOf("/");
  if (idx <= 0) return "/";
  return normalized.slice(0, idx);
}

function baseNameOf(p: string): string {
  const normalized = p.replace(/\/+$/, "");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

export interface WorkspacePickerProps {
  cwd: string;
  projects: WorkspaceProject[];
  disabled: boolean;
  onChange: (projects: string[]) => Promise<void>;
}

export function WorkspacePicker({
  cwd,
  projects,
  disabled,
  onChange,
}: WorkspacePickerProps) {
  const [open, setOpen] = useState(false);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [manualInput, setManualInput] = useState("");
  const [browseDir, setBrowseDir] = useState("");
  const [children, setChildren] = useState<DirectoryChild[]>([]);
  const [browsing, setBrowsing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      const initial =
        projects.length > 0 ? projects.map((p) => p.path) : [cwd];
      setSelectedPaths(initial);
      setManualInput("");
      setBrowseDir(
        projects.length > 1 ? cwd : parentDirOf(initial[0] ?? cwd),
      );
      setChildren([]);
      setError(null);
    }
  }, [open, cwd, projects]);

  const triggerLabel =
    projects.length > 1
      ? `${projects[0]!.name} +${projects.length - 1}`
      : projects.length === 1
        ? projects[0]!.name
        : shortenPath(cwd);

  const triggerTitle =
    projects.length > 1
      ? `cwd: ${cwd}\nprojects:\n${projects.map((p) => `- ${p.path}`).join("\n")}`
      : cwd;

  const addManualPath = () => {
    const trimmed = manualInput.trim();
    if (!trimmed) return;
    setSelectedPaths((prev) =>
      prev.includes(trimmed) ? prev : [...prev, trimmed],
    );
    setManualInput("");
    setError(null);
  };

  const removePath = (target: string) => {
    setSelectedPaths((prev) =>
      prev.length <= 1 ? prev : prev.filter((p) => p !== target),
    );
  };

  const toggleChildPath = (childPath: string) => {
    setSelectedPaths((prev) => {
      if (prev.includes(childPath)) {
        if (prev.length <= 1) return prev;
        return prev.filter((p) => p !== childPath);
      }
      return [...prev, childPath];
    });
  };

  const handleBrowse = async () => {
    if (!browseDir.trim() || browsing) return;
    setBrowsing(true);
    setError(null);
    try {
      const res = await fetchWorkspaceChildren(browseDir.trim());
      setBrowseDir(res.parent);
      setChildren(res.children);
    } catch (err) {
      setError(err instanceof Error ? err.message : "浏览目录失败");
      setChildren([]);
    } finally {
      setBrowsing(false);
    }
  };

  const handleApply = async (e: FormEvent) => {
    e.preventDefault();
    if (selectedPaths.length === 0 || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onChange(selectedPaths);
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "切换失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        disabled={disabled}
        title={triggerTitle}
        className="inline-flex max-w-[260px] items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 font-mono text-[11px] text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
      >
        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-sky-400" />
        <span className="truncate">{triggerLabel}</span>
      </Dialog.Trigger>

      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/60 backdrop-blur-[1px]" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 flex max-h-[84vh] w-full max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border border-zinc-800 bg-zinc-900 p-5 text-zinc-100 shadow-2xl">
          <Dialog.Title className="text-sm font-semibold">
            工作区项目（支持多选）
          </Dialog.Title>
          <Dialog.Description className="mt-1 text-xs text-zinc-400">
            单选时直接绑定该项目为 cwd；多选时自动取公共父目录为 cwd，并仅针对所选项目加载技术栈、Skills、工具与 Git Diff。
          </Dialog.Description>

          <form
            onSubmit={(e) => void handleApply(e)}
            className="mt-4 flex min-h-0 flex-1 flex-col gap-4"
          >
            <div>
              <div className="mb-1.5 text-[11px] font-medium text-zinc-400">
                已选项目 ({selectedPaths.length})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {selectedPaths.map((p) => (
                  <span
                    key={p}
                    title={p}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-sky-800/60 bg-sky-950/50 px-2 py-1 font-mono text-[11px] text-sky-200"
                  >
                    <span>{baseNameOf(p)}</span>
                    {selectedPaths.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removePath(p)}
                        className="text-sky-400 transition hover:text-white"
                        aria-label={`移除 ${p}`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </span>
                ))}
              </div>
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addManualPath();
                  }
                }}
                placeholder="手动输入目录路径（支持 ~/...）"
                className="min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
              />
              <Button
                type="button"
                onClick={addManualPath}
                disabled={!manualInput.trim()}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs text-zinc-200 transition hover:bg-zinc-700 disabled:opacity-40"
              >
                <Plus className="h-3.5 w-3.5" />
                添加目录
              </Button>
            </div>

            <div className="flex min-h-0 flex-1 flex-col rounded-xl border border-zinc-800 bg-zinc-950/60 p-3">
              <div className="flex gap-2">
                <input
                  type="text"
                  value={browseDir}
                  onChange={(e) => setBrowseDir(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleBrowse();
                    }
                  }}
                  placeholder="输入父目录快速多选子项目（如 ~/workspace/code/linyi/saas）"
                  className="min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
                />
                <Button
                  type="button"
                  onClick={() => void handleBrowse()}
                  disabled={browsing || !browseDir.trim()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs text-zinc-200 transition hover:bg-zinc-700 disabled:opacity-40"
                >
                  {browsing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FolderSearch className="h-3.5 w-3.5" />
                  )}
                  浏览父目录
                </Button>
              </div>

              <div className="mt-2.5 min-h-[120px] flex-1 space-y-1 overflow-y-auto pr-1">
                {children.length === 0 ? (
                  <div className="py-6 text-center text-xs text-zinc-500">
                    点击「浏览父目录」列出子项目并勾选（如多微服务联调）
                  </div>
                ) : (
                  children.map((child) => {
                    const checked = selectedPaths.includes(child.path);
                    return (
                      <label
                        key={child.path}
                        className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-zinc-800/70 bg-zinc-900/60 px-2.5 py-1.5 transition hover:border-zinc-700 hover:bg-zinc-800/50"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleChildPath(child.path)}
                            className="h-3.5 w-3.5 shrink-0 accent-sky-400"
                          />
                          {child.isGitRepo ? (
                            <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                          ) : (
                            <FolderOpen className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                          )}
                          <span className="truncate font-mono text-xs text-zinc-200">
                            {child.name}
                          </span>
                        </div>
                        <div className="flex shrink-0 flex-wrap gap-1">
                          {child.stack.slice(0, 4).map((tag) => (
                            <span
                              key={tag}
                              className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      </label>
                    );
                  })
                )}
              </div>
            </div>

            {error && (
              <p className="rounded-lg border border-rose-900/70 bg-rose-950/40 px-3 py-2 text-xs text-rose-300">
                {error}
              </p>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <Dialog.Close className="rounded-lg border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 transition hover:bg-zinc-800">
                取消
              </Dialog.Close>
              <Button
                type="submit"
                disabled={saving || selectedPaths.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-900 transition hover:bg-zinc-200 disabled:opacity-40"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                确认应用
              </Button>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
