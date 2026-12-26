import { Button } from "@base-ui/react/button";
import { Dialog } from "@base-ui/react/dialog";
import { FolderOpen, Loader2 } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";

function shortenPath(fullPath: string): string {
  const parts = fullPath.split("/").filter(Boolean);
  if (parts.length <= 2) return fullPath;
  return `…/${parts.slice(-2).join("/")}`;
}

export interface WorkspacePickerProps {
  cwd: string;
  disabled: boolean;
  onChange: (nextCwd: string) => Promise<void>;
}

export function WorkspacePicker({
  cwd,
  disabled,
  onChange,
}: WorkspacePickerProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(cwd);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setDraft(cwd);
      setError(null);
    }
  }, [open, cwd]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft.trim() || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onChange(draft.trim());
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
        title={cwd}
        className="inline-flex max-w-[260px] items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 font-mono text-[11px] text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
      >
        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-sky-400" />
        <span className="truncate">{shortenPath(cwd)}</span>
      </Dialog.Trigger>

      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/60 backdrop-blur-[1px]" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 w-full max-w-lg -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-zinc-800 bg-zinc-900 p-5 text-zinc-100 shadow-2xl">
          <Dialog.Title className="text-sm font-semibold">
            切换工作目录（cwd）
          </Dialog.Title>
          <Dialog.Description className="mt-1 text-xs text-zinc-400">
            Pi 的工具（read / bash / edit / write）、项目规则发现（AGENTS.md）与会话列表都会绑定到该目录。支持
            <code className="mx-1 rounded bg-zinc-800 px-1 py-0.5 font-mono text-[11px]">
              ~/...
            </code>
            路径。
          </Dialog.Description>

          <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3">
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="/Users/yourname/workspace/your-repo"
              autoFocus
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
            />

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
                disabled={saving || !draft.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-900 transition hover:bg-zinc-200 disabled:opacity-40"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                确认切换
              </Button>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
