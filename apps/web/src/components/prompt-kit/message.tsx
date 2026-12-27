import { cn } from "@/lib/utils";
import type { HTMLAttributes, ReactNode } from "react";
import { Markdown } from "./markdown";

export interface MessageProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
}

export function Message({ children, className, ...props }: MessageProps) {
  return (
    <div className={cn("flex gap-3", className)} {...props}>
      {children}
    </div>
  );
}

export interface MessageContentProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  markdown?: boolean;
}

export function MessageContent({
  children,
  markdown = false,
  className,
  ...props
}: MessageContentProps) {
  const baseClassName = cn(
    "rounded-2xl px-4 py-2.5 text-[length:inherit] leading-relaxed",
    className,
  );

  if (markdown && typeof children === "string") {
    return (
      <div className={baseClassName} {...props}>
        <Markdown>{children}</Markdown>
      </div>
    );
  }

  return (
    <div className={baseClassName} {...props}>
      {children}
    </div>
  );
}
