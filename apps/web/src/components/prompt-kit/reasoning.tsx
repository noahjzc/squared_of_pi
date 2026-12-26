import { Collapsible } from "@base-ui/react/collapsible";
import { cn } from "@/lib/utils";
import { Brain, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";

export interface ReasoningProps {
  content: string;
  isStreaming?: boolean;
  className?: string;
}

export function Reasoning({
  content,
  isStreaming = false,
  className,
}: ReasoningProps) {
  const [open, setOpen] = useState(isStreaming);

  // Auto-open while thinking streams in, auto-collapse once finished
  useEffect(() => {
    if (isStreaming) {
      setOpen(true);
    } else {
      setOpen(false);
    }
  }, [isStreaming]);

  if (!content) return null;

  return (
    <Collapsible.Root
      open={open}
      onOpenChange={setOpen}
      className={cn(
        "rounded-xl border border-zinc-800/80 bg-zinc-900/50 text-xs",
        className,
      )}
    >
      <Collapsible.Trigger className="flex w-full items-center gap-2 px-3 py-2 text-left text-zinc-400 transition hover:text-zinc-200">
        <Brain
          className={cn(
            "h-3.5 w-3.5 shrink-0 text-purple-400",
            isStreaming && "animate-pulse",
          )}
        />
        <span className="font-medium">
          {isStreaming ? "思考中..." : "思考过程"}
        </span>
        <span className="text-[11px] text-zinc-500">
          ({content.length} chars)
        </span>
        <ChevronRight
          className={cn(
            "ml-auto h-3.5 w-3.5 shrink-0 text-zinc-500 transition-transform",
            open && "rotate-90",
          )}
        />
      </Collapsible.Trigger>

      <Collapsible.Panel className="border-t border-zinc-800/70 px-3 py-2.5">
        <div className="max-h-64 overflow-y-auto whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-zinc-400">
          {content}
        </div>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
