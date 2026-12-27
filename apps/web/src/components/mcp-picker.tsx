import { Button } from "@base-ui/react/button";
import { Dialog } from "@base-ui/react/dialog";
import { cn } from "@/lib/utils";
import type {
  McpServersResponse,
  UpdateMcpServerRequest,
} from "@squared-of-pi/shared";
import { Loader2, Plug, RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";

export interface McpPickerProps {
  data: McpServersResponse | null;
  disabled: boolean;
  onRefresh: () => Promise<void>;
  onUpdate: (name: string, patch: UpdateMcpServerRequest) => Promise<void>;
}

export function McpPicker({
  data,
  disabled,
  onRefresh,
  onUpdate,
}: McpPickerProps) {
  const [open, setOpen] = useState(false);
  const [updatingName, setUpdatingName] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const enabledCount = useMemo(
    () => data?.servers.filter((s) => s.enabled).length ?? 0,
    [data],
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

  const handlePatch = async (name: string, patch: UpdateMcpServerRequest) => {
    if (updatingName) return;
    setUpdatingName(name);
    setError(null);
    try {
      await onUpdate(name, patch);
    } catch (err) {
      setError(err instanceof Error ? err.message : "更新失败");
    } finally {
      setUpdatingName(null);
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
        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
      >
        <Plug className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
        <span>MCP ({enabledCount})</span>
      </Dialog.Trigger>

      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/60 backdrop-blur-[1px]" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 flex max-h-[82vh] w-full max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border border-zinc-800 bg-zinc-900 p-5 text-zinc-100 shadow-2xl">
          <div className="flex items-start justify-between gap-3">
            <div>
              <Dialog.Title className="text-sm font-semibold">
                MCP 服务器（Pi 原生 MCP + tool_search）
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-xs text-zinc-400">
                推荐使用 <code className="rounded bg-zinc-800 px-1 py-0.5 font-mono text-[11px]">deferred</code> 模式：通过 <code className="rounded bg-zinc-800 px-1 py-0.5 font-mono text-[11px]">tool_search</code> 按需加载工具，避免几十个工具 Schema 占用基础 Token。
              </Dialog.Description>
            </div>
            <Button
              onClick={() => void handleRefresh()}
              disabled={refreshing}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-xs text-zinc-200 transition hover:bg-zinc-700 disabled:opacity-40"
            >
              <RefreshCw
                className={cn("h-3.5 w-3.5", refreshing && "animate-spin")}
              />
              刷新
            </Button>
          </div>

          {data?.configPath && (
            <div className="mt-2 truncate font-mono text-[11px] text-zinc-500">
              配置: {data.configPath}
            </div>
          )}

          <div className="mt-3 min-h-[140px] flex-1 space-y-2.5 overflow-y-auto pr-1">
            {!data || data.servers.length === 0 ? (
              <div className="py-10 text-center text-xs text-zinc-500">
                暂未配置 MCP 服务器（可在 ~/.pi/agent/mcp.json 添加）
              </div>
            ) : (
              data.servers.map((server) => {
                const isUpdating = updatingName === server.name;
                const isUserScope = server.scope === "user";

                return (
                  <div
                    key={`${server.scope}:${server.name}`}
                    className="rounded-xl border border-zinc-800/80 bg-zinc-950/60 p-3.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-xs font-semibold text-zinc-100">
                            {server.name}
                          </span>
                          <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                            {server.transport}
                          </span>
                          <span className="rounded bg-zinc-800/70 px-1.5 py-0.5 text-[10px] text-zinc-400">
                            {server.scope}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[11px] text-sky-300/90">
                          {server.target}
                        </div>
                        {server.description && (
                          <p className="mt-1 text-xs text-zinc-400">
                            {server.description}
                          </p>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        {isUserScope && (
                          <div className="inline-flex overflow-hidden rounded-lg border border-zinc-700 bg-zinc-900 text-[11px]">
                            <button
                              type="button"
                              disabled={isUpdating || !server.enabled}
                              onClick={() =>
                                void handlePatch(server.name, {
                                  exposure: "deferred",
                                })
                              }
                              className={cn(
                                "px-2 py-1 transition disabled:opacity-40",
                                server.exposure === "deferred"
                                  ? "bg-emerald-950/90 text-emerald-200"
                                  : "text-zinc-400 hover:text-zinc-200",
                              )}
                            >
                              按需搜索 (deferred)
                            </button>
                            <button
                              type="button"
                              disabled={isUpdating || !server.enabled}
                              onClick={() =>
                                void handlePatch(server.name, {
                                  exposure: "direct",
                                })
                              }
                              className={cn(
                                "border-l border-zinc-700 px-2 py-1 transition disabled:opacity-40",
                                server.exposure === "direct"
                                  ? "bg-amber-950/90 text-amber-200"
                                  : "text-zinc-400 hover:text-zinc-200",
                              )}
                            >
                              直接注入 (direct)
                            </button>
                          </div>
                        )}

                        {isUserScope && (
                          <Button
                            disabled={isUpdating}
                            onClick={() =>
                              void handlePatch(server.name, {
                                enabled: !server.enabled,
                              })
                            }
                            className={cn(
                              "inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition disabled:opacity-40",
                              server.enabled
                                ? "border-emerald-700/70 bg-emerald-950/60 text-emerald-200 hover:bg-emerald-900/60"
                                : "border-zinc-700 bg-zinc-900 text-zinc-400 hover:bg-zinc-800",
                            )}
                          >
                            {isUpdating && (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            )}
                            {server.enabled ? "已启用" : "已停用"}
                          </Button>
                        )}
                      </div>
                    </div>

                    {server.tools.length > 0 && (
                      <div className="mt-2.5 border-t border-zinc-800/70 pt-2">
                        <div className="mb-1 text-[10px] font-medium text-zinc-500">
                          已发现工具 ({server.tools.length})
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {server.tools.map((tool) => (
                            <span
                              key={tool}
                              className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300 ring-1 ring-zinc-800"
                            >
                              {tool}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {error && (
            <p className="mt-3 rounded-lg border border-rose-900/70 bg-rose-950/40 px-3 py-2 text-xs text-rose-300">
              {error}
            </p>
          )}

          <div className="mt-4 flex justify-end border-t border-zinc-800/80 pt-3">
            <Dialog.Close className="rounded-lg border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 transition hover:bg-zinc-800">
              关闭
            </Dialog.Close>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
