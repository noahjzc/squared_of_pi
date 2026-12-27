import { Button } from "@base-ui/react/button";
import { Dialog } from "@base-ui/react/dialog";
import type {
  UpdateSkillsRequest,
  WorkspaceSkillsResponse,
} from "@squared-of-pi/shared";
import { Loader2, RotateCcw, Search, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

export interface SkillsPickerProps {
  data: WorkspaceSkillsResponse | null;
  disabled: boolean;
  onUpdate: (req: UpdateSkillsRequest) => Promise<void>;
}

export function SkillsPicker({ data, disabled, onUpdate }: SkillsPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const enabledCount = useMemo(
    () => data?.skills.filter((s) => s.enabled).length ?? 0,
    [data],
  );

  useEffect(() => {
    if (open && data) {
      setSelected(
        new Set(data.skills.filter((s) => s.enabled).map((s) => s.name)),
      );
      setQuery("");
      setError(null);
    }
  }, [open, data]);

  const filteredSkills = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    if (!q) return data.skills;
    return data.skills.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        (s.matchReason?.toLowerCase().includes(q) ?? false),
    );
  }, [data, query]);

  const toggleSkill = (name: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) {
        next.delete(name);
      } else {
        next.add(name);
      }
      return next;
    });
  };

  const handleApply = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await onUpdate({ enabledNames: Array.from(selected) });
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await onUpdate({ resetToAuto: true });
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "重置失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        disabled={disabled || !data}
        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
      >
        <Sparkles className="h-3.5 w-3.5 shrink-0 text-amber-400" />
        <span>Skills ({enabledCount})</span>
      </Dialog.Trigger>

      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/60 backdrop-blur-[1px]" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 flex max-h-[82vh] w-full max-w-xl -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border border-zinc-800 bg-zinc-900 p-5 text-zinc-100 shadow-2xl">
          <Dialog.Title className="text-sm font-semibold">
            工作区 Skills 挂载（按技术栈自动匹配）
          </Dialog.Title>
          <Dialog.Description className="mt-1 text-xs text-zinc-400">
            只将勾选的 Skills 注入 System Prompt，避免无关全局 Skills 消耗 Token。当前已选{" "}
            <span className="font-mono text-zinc-200">{selected.size}</span> /{" "}
            <span className="font-mono text-zinc-400">
              {data?.skills.length ?? 0}
            </span>
            。
          </Dialog.Description>

          {data && data.detectedStack.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-zinc-500">检测到技术栈:</span>
              {data.detectedStack.map((tag) => (
                <span
                  key={tag}
                  className="rounded-full border border-sky-800/60 bg-sky-950/60 px-2 py-0.5 font-mono text-[10px] text-sky-300"
                >
                  {tag}
                </span>
              ))}
            </div>
          )}

          <div className="relative mt-3">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索 Skill 名称或描述..."
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 py-1.5 pl-8 pr-3 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
            />
          </div>

          <div className="mt-3 min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
            {filteredSkills.length === 0 ? (
              <div className="py-8 text-center text-xs text-zinc-500">
                没有匹配的 Skill
              </div>
            ) : (
              filteredSkills.map((skill) => {
                const checked = selected.has(skill.name);
                return (
                  <label
                    key={skill.name}
                    className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-zinc-800/80 bg-zinc-950/60 px-3 py-2 transition hover:border-zinc-700 hover:bg-zinc-800/40"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleSkill(skill.name)}
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-sky-400"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-xs font-medium text-zinc-100">
                          {skill.name}
                        </span>
                        {skill.autoMatched && (
                          <span className="rounded bg-emerald-950/80 px-1.5 py-0.5 text-[10px] text-emerald-300 ring-1 ring-emerald-800/60">
                            auto
                            {skill.matchReason ? ` · ${skill.matchReason}` : ""}
                          </span>
                        )}
                        {skill.source === "builtin" && (
                          <span className="rounded bg-amber-950/70 px-1.5 py-0.5 text-[10px] text-amber-300 ring-1 ring-amber-800/50">
                            builtin
                          </span>
                        )}
                      </div>
                      {skill.description && (
                        <p className="mt-0.5 line-clamp-2 text-[11px] text-zinc-400">
                          {skill.description}
                        </p>
                      )}
                    </div>
                  </label>
                );
              })
            )}
          </div>

          {error && (
            <p className="mt-3 rounded-lg border border-rose-900/70 bg-rose-950/40 px-3 py-2 text-xs text-rose-300">
              {error}
            </p>
          )}

          <div className="mt-4 flex items-center justify-between gap-2 border-t border-zinc-800/80 pt-3">
            <Button
              onClick={() => void handleReset()}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              重置为自动匹配
            </Button>

            <div className="flex items-center gap-2">
              <Dialog.Close className="rounded-lg border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 transition hover:bg-zinc-800">
                取消
              </Dialog.Close>
              <Button
                onClick={() => void handleApply()}
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-900 transition hover:bg-zinc-200 disabled:opacity-40"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                应用
              </Button>
            </div>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
