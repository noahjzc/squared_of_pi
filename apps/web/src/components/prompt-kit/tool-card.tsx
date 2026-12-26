import { Collapsible } from "@base-ui/react/collapsible";
import { cn } from "@/lib/utils";
import type { ChatToolActivity } from "@squared-of-pi/shared";
import {
  CheckCircle2,
  ChevronRight,
  Loader2,
  Wrench,
  XCircle,
} from "lucide-react";
import { useState } from "react";

function summarizeArgs(args: string | undefined): string {
  if (!args) return "";
  const compact = args.replace(/\s+/g, " ").trim();
  return compact.length > 60 ? `${compact.slice(0, 60)}...` : compact;
}

export interface ToolCardProps {
  tool: ChatToolActivity;
  className?: string;
}

export function ToolCard({ tool, className }: ToolCardProps) {
  const [open, setOpen] = useState(false);

  const StatusIcon =
    tool.status === "running"
      ? Loader2
      : tool.status === "error"
        ? XCircle
        : CheckCircle2;

  return (
    <Collapsible.Root
      open={open}
      onOpenChange={setOpen}
      className={cn(
        "rounded-xl border border-zinc-800/80 bg-zinc-900/60 text-xs",
        className,
      )}
    >
      <Collapsible.Trigger className="flex w-full items-center gap-2 px-3 py-2 text-left transition hover:bg-zinc-900">
        <Wrench className="h-3.5 w-3.5 shrink-0 text-amber-400" />
        <span className="font-mono font-medium text-zinc-200">
          {tool.toolName}
        </span>

        {tool.args && (
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-zinc-500">
            {summarizeArgs(tool.args)}
          </span>
        )}

        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {tool.durationMs !== undefined && (
            <span className="font-mono text-[11px] text-zinc-500">
              {tool.durationMs}ms
            </span>
          )}
          <StatusIcon
            className={cn(
              "h-3.5 w-3.5",
              tool.status === "running" && "animate-spin text-amber-400",
              tool.status === "done" && "text-emerald-400",
              tool.status === "error" && "text-rose-400",
            )}
          />
          <ChevronRight
            className={cn(
              "h-3.5 w-3.5 text-zinc-500 transition-transform",
              open && "rotate-90",
            )}
          />
        </span>
      </Collapsible.Trigger>

      <Collapsible.Panel className="space-y-2 border-t border-zinc-800/70 px-3 py-2.5">
        {tool.args && (
          <div>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Input
            </div>
            <pre className="max-h-48 overflow-auto rounded-lg border border-zinc-800/80 bg-zinc-950 p-2.5 font-mono text-[11px] leading-relaxed text-zinc-300">
              {tool.args}
            </pre>
          </div>
        )}

        {tool.result !== undefined && (
          <div>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Output {tool.status === "error" ? "(Error)" : ""}
            </div>
            <pre
              className={cn(
                "max-h-64 overflow-auto rounded-lg border bg-zinc-950 p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words",
                tool.status === "error"
                  ? "border-rose-900/70 text-rose-300"
                  : "border-zinc-800/80 text-zinc-300",
              )}
            >
              {tool.result}
            </pre>
          </div>
        )}

        {tool.status === "running" && tool.result === undefined && (
          <div className="text-[11px] text-zinc-500">正在执行工具...</div>
        )}
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
