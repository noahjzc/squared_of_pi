import { Dialog } from "@base-ui/react/dialog";
import { fetchModels } from "@/lib/sessions-api";
import type { ModelOption, ModelsResponse } from "@squared-of-pi/shared";
import { Brain, Check, Cpu, Loader2, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(tokens);
}

export interface ModelPickerProps {
  activeModel: string | null;
  connected: boolean;
  disabled: boolean;
  onSelect: (provider: string, modelId: string) => Promise<void>;
}

export function ModelPicker({
  activeModel,
  connected,
  disabled,
  onSelect,
}: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<ModelsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [switchingKey, setSwitchingKey] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setError(null);
    setLoading(true);
    void fetchModels()
      .then((res) => setData(res))
      .catch((err) =>
        setError(err instanceof Error ? err.message : "加载模型列表失败"),
      )
      .finally(() => setLoading(false));
  }, [open]);

  const filtered = useMemo(() => {
    const list = data?.models ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (m) =>
        m.id.toLowerCase().includes(q) ||
        m.provider.toLowerCase().includes(q) ||
        m.name.toLowerCase().includes(q),
    );
  }, [data, query]);

  const handlePick = async (m: ModelOption) => {
    const key = `${m.provider}/${m.id}`;
    if (switchingKey) return;
    setSwitchingKey(key);
    setError(null);
    try {
      await onSelect(m.provider, m.id);
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "切换模型失败");
    } finally {
      setSwitchingKey(null);
    }
  };

  if (!connected) {
    return <span className="text-rose-400">后端未连接</span>;
  }

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        disabled={disabled}
        title="点击切换模型"
        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 font-mono text-[11px] transition hover:border-zinc-700 hover:bg-zinc-800 disabled:opacity-40"
      >
        <Cpu className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
        {activeModel ? (
          <span className="text-emerald-400">{activeModel}</span>
        ) : (
          <span className="text-amber-400">未检测到模型/API Key</span>
        )}
      </Dialog.Trigger>

      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/60 backdrop-blur-[1px]" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 flex max-h-[80vh] w-full max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border border-zinc-800 bg-zinc-900 p-5 text-zinc-100 shadow-2xl">
          <Dialog.Title className="text-sm font-semibold">
            切换模型
          </Dialog.Title>
          <Dialog.Description className="mt-1 text-xs text-zinc-400">
            仅列出当前已配置凭证的可用模型。切换实时生效，不丢失当前会话历史。
          </Dialog.Description>

          <div className="relative mt-3">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索 provider 或模型 ID..."
              autoFocus
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 py-1.5 pl-8 pr-3 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
            />
          </div>

          <div className="mt-3 min-h-[160px] flex-1 space-y-1.5 overflow-y-auto pr-1">
            {loading ? (
              <div className="flex items-center justify-center gap-2 py-10 text-xs text-zinc-500">
                <Loader2 className="h-4 w-4 animate-spin" />
                加载可用模型中...
              </div>
            ) : filtered.length === 0 ? (
              <div className="py-10 text-center text-xs text-zinc-500">
                没有匹配的可用模型
              </div>
            ) : (
              filtered.map((m) => {
                const fullId = `${m.provider}/${m.id}`;
                const isActive = fullId === (data?.activeModel ?? activeModel);
                const isSwitching = switchingKey === fullId;

                return (
                  <button
                    key={fullId}
                    type="button"
                    disabled={Boolean(switchingKey)}
                    onClick={() => void handlePick(m)}
                    className="flex w-full items-center justify-between gap-2 rounded-xl border border-zinc-800/80 bg-zinc-950/60 px-3 py-2 text-left transition hover:border-zinc-700 hover:bg-zinc-800/60 disabled:opacity-50"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-mono text-xs font-medium text-zinc-100">
                          {fullId}
                        </span>
                        {isActive && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                        )}
                        {isSwitching && (
                          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-400" />
                        )}
                      </div>
                      {m.name && m.name !== m.id && (
                        <div className="truncate text-[11px] text-zinc-500">
                          {m.name}
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {m.reasoning && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-violet-950/80 px-1.5 py-0.5 text-[10px] text-violet-300 ring-1 ring-violet-800/60">
                          <Brain className="h-2.5 w-2.5" />
                          reasoning
                        </span>
                      )}
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                        {formatContextWindow(m.contextWindow)}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {error && (
            <p className="mt-3 rounded-lg border border-rose-900/70 bg-rose-950/40 px-3 py-2 text-xs text-rose-300">
              {error}
            </p>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
