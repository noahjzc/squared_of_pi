import { Button } from "@base-ui/react/button";
import { cn } from "@/lib/utils";
import type { SessionSummary } from "@squared-of-pi/shared";
import { MessageSquare, Plus, Trash2 } from "lucide-react";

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

export interface SessionSidebarProps {
  sessions: SessionSummary[];
  activeSessionId: string | null;
  disabled: boolean;
  onCreate: () => void;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
}

export function SessionSidebar({
  sessions,
  activeSessionId,
  disabled,
  onCreate,
  onSelect,
  onDelete,
}: SessionSidebarProps) {
  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-zinc-800/80 bg-zinc-950">
      <div className="flex h-12 items-center justify-between border-b border-zinc-800/80 px-3">
        <span className="text-sm font-semibold tracking-tight text-zinc-100">
          Squared of Pi
        </span>
        <Button
          onClick={onCreate}
          disabled={disabled}
          aria-label="新建对话"
          className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-40"
        >
          <Plus className="h-3.5 w-3.5" />
          新建
        </Button>
      </div>

      <div className="flex-1 overflow-y-auto p-2">
        {sessions.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-zinc-500">
            暂无历史会话
          </p>
        ) : (
          <ul className="space-y-1">
            {sessions.map((item) => {
              const active = item.id === activeSessionId;
              return (
                <li key={item.id} className="group relative">
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onSelect(item.id)}
                    className={cn(
                      "flex w-full flex-col rounded-lg px-2.5 py-2 pr-8 text-left transition disabled:opacity-60",
                      active
                        ? "bg-zinc-800/90 text-zinc-100"
                        : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200",
                    )}
                  >
                    <span className="flex items-center gap-1.5 truncate text-xs font-medium">
                      <MessageSquare className="h-3.5 w-3.5 shrink-0 opacity-70" />
                      <span className="truncate">{item.title}</span>
                    </span>
                    <span className="mt-1 flex items-center gap-1.5 pl-5 text-[11px] text-zinc-500">
                      <span>
                        {item.messageCount} 条消息 ·{" "}
                        {formatShortTime(item.updatedAt)}
                      </span>
                      {cwdBasename(item.cwd) && (
                        <span
                          title={item.cwd}
                          className="max-w-[84px] truncate rounded bg-zinc-800/80 px-1 py-0.5 font-mono text-[10px] text-zinc-400"
                        >
                          {cwdBasename(item.cwd)}
                        </span>
                      )}
                    </span>
                  </button>

                  <Button
                    onClick={() => onDelete(item.id)}
                    disabled={disabled}
                    aria-label="删除会话"
                    className="absolute right-1.5 top-2 inline-flex h-6 w-6 items-center justify-center rounded-md text-zinc-500 opacity-0 transition hover:bg-zinc-800 hover:text-rose-400 group-hover:opacity-100 disabled:opacity-0"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
