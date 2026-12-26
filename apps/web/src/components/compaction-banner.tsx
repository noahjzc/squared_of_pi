import { Collapsible } from "@base-ui/react/collapsible";
import { Markdown } from "@/components/prompt-kit/markdown";
import { cn } from "@/lib/utils";
import type { CompactionSummaryInfo } from "@squared-of-pi/shared";
import { ChevronRight, Minimize2 } from "lucide-react";
import { useState } from "react";

export interface CompactionBannerProps {
  compaction: CompactionSummaryInfo;
}

export function CompactionBanner({ compaction }: CompactionBannerProps) {
  const [open, setOpen] = useState(false);

  return (
    <Collapsible.Root
      open={open}
      onOpenChange={setOpen}
      className="rounded-xl border border-purple-900/60 bg-purple-950/20 text-xs"
    >
      <Collapsible.Trigger className="flex w-full items-center gap-2 px-3 py-2 text-left text-purple-200 transition hover:bg-purple-950/35">
        <Minimize2 className="h-3.5 w-3.5 shrink-0 text-purple-400" />
        <span className="font-medium">上下文已压缩（Compaction Summary）</span>
        <span className="font-mono text-[11px] text-purple-300/70">
          压缩前 {compaction.tokensBefore.toLocaleString()} tokens
        </span>
        <ChevronRight
          className={cn(
            "ml-auto h-3.5 w-3.5 shrink-0 text-purple-400 transition-transform",
            open && "rotate-90",
          )}
        />
      </Collapsible.Trigger>

      <Collapsible.Panel className="border-t border-purple-900/50 px-4 py-3">
        <Markdown className="text-xs text-zinc-200">
          {compaction.summary}
        </Markdown>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
