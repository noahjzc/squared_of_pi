import { Collapsible } from "@base-ui/react/collapsible";
import { ToolCard } from "@/components/prompt-kit/tool-card";
import { cn } from "@/lib/utils";
import type { ChatToolActivity } from "@squared-of-pi/shared";
import {
  CheckCircle2,
  ChevronRight,
  Layers,
  Loader2,
  XCircle,
} from "lucide-react";
import { useMemo, useState } from "react";

function formatDuration(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms)}ms`;
}

export interface ToolActivityGroupProps {
  tools: ChatToolActivity[];
  className?: string;
}

export function ToolActivityGroup({
  tools,
  className,
}: ToolActivityGroupProps) {
  const [open, setOpen] = useState(false);

  const summary = useMemo(() => {
    let runningCount = 0;
    let errorCount = 0;
    let doneCount = 0;
    let totalDurationMs = 0;
    let hasDuration = false;
    let lastRunningName: string | null = null;
    const counts = new Map<string, number>();

    for (const t of tools) {
      counts.set(t.toolName, (counts.get(t.toolName) ?? 0) + 1);
      if (t.status === "running") {
        runningCount += 1;
        lastRunningName = t.toolName;
      } else if (t.status === "error") {
        errorCount += 1;
        doneCount += 1;
      } else {
        doneCount += 1;
      }
      if (t.durationMs !== undefined) {
        totalDurationMs += t.durationMs;
        hasDuration = true;
      }
    }

    const sortedCounts = Array.from(counts.entries()).sort((a, b) =>
      b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0]),
    );
    const topTools = sortedCounts.slice(0, 4);
    const extraCount = Math.max(0, sortedCounts.length - topTools.length);

    return {
      runningCount,
      errorCount,
      doneCount,
      totalDurationMs,
      hasDuration,
      lastRunningName,
      topTools,
      extraCount,
    };
  }, [tools]);

  if (tools.length === 0) return null;

  if (tools.length === 1) {
    return <ToolCard tool={tools[0]!} className={className} />;
  }

  const isRunning = summary.runningCount > 0;
  const hasErrors = summary.errorCount > 0;

  const StatusIcon = isRunning
    ? Loader2
    : hasErrors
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
      <Collapsible.Trigger className="flex w-full flex-wrap items-center gap-x-2.5 gap-y-1 px-3 py-2 text-left transition hover:bg-zinc-900">
        <div className="flex items-center gap-2">
          <StatusIcon
            className={cn(
              "h-3.5 w-3.5 shrink-0",
              isRunning && "animate-spin text-amber-400",
              !isRunning && !hasErrors && "text-emerald-400",
              !isRunning && hasErrors && "text-rose-400",
            )}
          />
          <Layers className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
          <span className="font-medium text-zinc-200">
            {isRunning
              ? `正在执行 ${summary.lastRunningName ?? "工具"}（已完成 ${summary.doneCount} / ${tools.length} 次工具调用）`
              : `已执行 ${tools.length} 次工具调用`}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1 font-mono text-[11px] text-zinc-400">
          {summary.topTools.map(([name, count], idx) => (
            <span key={name} className="inline-flex items-center gap-1">
              {idx > 0 && <span className="text-zinc-600">·</span>}
              <span className="rounded bg-zinc-800/90 px-1.5 py-0.5 text-[10px] text-zinc-300">
                {name} ×{count}
              </span>
            </span>
          ))}
          {summary.extraCount > 0 && (
            <span className="rounded bg-zinc-800/70 px-1.5 py-0.5 text-[10px] text-zinc-400">
              +{summary.extraCount}
            </span>
          )}
        </div>

        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {hasErrors && (
            <span className="rounded bg-rose-950/80 px-1.5 py-0.5 text-[10px] font-medium text-rose-300 ring-1 ring-rose-800/60">
              {summary.errorCount} 失败
            </span>
          )}
          {summary.hasDuration && (
            <span className="font-mono text-[11px] text-zinc-500">
              {formatDuration(summary.totalDurationMs)}
            </span>
          )}
          <ChevronRight
            className={cn(
              "h-3.5 w-3.5 text-zinc-500 transition-transform",
              open && "rotate-90",
            )}
          />
        </span>
      </Collapsible.Trigger>

      <Collapsible.Panel className="max-h-[420px] space-y-1.5 overflow-y-auto border-t border-zinc-800/70 bg-zinc-950/40 p-2.5">
        {tools.map((tool) => (
          <ToolCard key={tool.toolCallId} tool={tool} />
        ))}
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
