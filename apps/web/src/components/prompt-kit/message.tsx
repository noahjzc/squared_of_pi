import { cn } from "@/lib/utils";
import { Check, Copy } from "lucide-react";
import {
  type HTMLAttributes,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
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
  preserveLineBreaks?: boolean;
  copyText?: string;
}

export function MessageContent({
  children,
  markdown = false,
  preserveLineBreaks = false,
  copyText,
  className,
  ...props
}: MessageContentProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    if (!copyText) return;
    try {
      await navigator.clipboard.writeText(copyText);
      setCopied(true);
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 1500);
    } catch {
      // Ignore clipboard errors
    }
  };

  const baseClassName = cn(
    "group/msg relative rounded-2xl px-4 py-2.5 text-[length:inherit] leading-relaxed",
    className,
  );

  const copyButton = copyText ? (
    <button
      type="button"
      onClick={() => void handleCopy()}
      aria-label="复制消息内容"
      className={cn(
        "absolute right-2.5 top-2 inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] backdrop-blur-sm transition",
        copied
          ? "border-emerald-800/80 bg-emerald-950/90 text-emerald-300 opacity-100"
          : "border-zinc-700/80 bg-zinc-900/90 text-zinc-400 opacity-0 hover:text-zinc-100 group-hover/msg:opacity-100",
      )}
    >
      {copied ? (
        <>
          <Check className="h-3 w-3" />
          已复制
        </>
      ) : (
        <>
          <Copy className="h-3 w-3" />
          复制
        </>
      )}
    </button>
  ) : null;

  if (markdown && typeof children === "string") {
    return (
      <div className={baseClassName} {...props}>
        {copyButton}
        <Markdown preserveLineBreaks={preserveLineBreaks}>{children}</Markdown>
      </div>
    );
  }

  return (
    <div className={baseClassName} {...props}>
      {copyButton}
      {children}
    </div>
  );
}
