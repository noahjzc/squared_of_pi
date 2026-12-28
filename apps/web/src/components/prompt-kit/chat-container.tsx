import { cn } from "@/lib/utils";
import { ArrowDown } from "lucide-react";
import type { HTMLAttributes, ReactNode } from "react";
import { StickToBottom, useStickToBottomContext } from "use-stick-to-bottom";

export interface ChatContainerRootProps {
  children: ReactNode;
  className?: string;
}

export function ChatContainerRoot({
  children,
  className,
}: ChatContainerRootProps) {
  return (
    <StickToBottom
      className={cn("relative flex flex-col overflow-y-auto", className)}
      resize="smooth"
      initial="instant"
      role="log"
    >
      {children}
    </StickToBottom>
  );
}

export interface ChatContainerContentProps
  extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
}

export function ChatContainerContent({
  children,
  className,
  ...props
}: ChatContainerContentProps) {
  return (
    <StickToBottom.Content
      className={cn("flex w-full flex-col", className)}
      {...props}
    >
      {children}
    </StickToBottom.Content>
  );
}

export function ChatContainerScrollAnchor({
  className,
}: {
  className?: string;
}) {
  return (
    <div
      className={cn("h-px w-full shrink-0 scroll-mt-4", className)}
      aria-hidden="true"
    />
  );
}

export function ChatScrollToBottomButton({
  className,
}: {
  className?: string;
}) {
  const { isAtBottom, scrollToBottom } = useStickToBottomContext();
  if (isAtBottom) return null;

  return (
    <button
      type="button"
      onClick={() => void scrollToBottom()}
      className={cn(
        "absolute bottom-4 left-1/2 z-20 inline-flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-full border border-zinc-700/90 bg-zinc-900/95 px-3 py-1.5 text-xs font-medium text-zinc-200 shadow-lg backdrop-blur transition hover:border-zinc-600 hover:bg-zinc-800",
        className,
      )}
    >
      <ArrowDown className="h-3.5 w-3.5 shrink-0" />
      <span>回到底部</span>
    </button>
  );
}
