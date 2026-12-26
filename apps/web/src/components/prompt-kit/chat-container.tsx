import { cn } from "@/lib/utils";
import type { HTMLAttributes, ReactNode } from "react";
import { StickToBottom } from "use-stick-to-bottom";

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
      className={cn("relative flex overflow-y-auto", className)}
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
