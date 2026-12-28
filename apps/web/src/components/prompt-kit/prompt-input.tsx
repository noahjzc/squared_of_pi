import { cn } from "@/lib/utils";
import {
  createContext,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type TextareaHTMLAttributes,
  useContext,
  useEffect,
  useRef,
} from "react";

interface PromptInputContextValue {
  value: string;
  onValueChange: (value: string) => void;
  isLoading: boolean;
  onSubmit?: () => void;
  maxHeight: number;
}

const PromptInputContext = createContext<PromptInputContextValue | null>(null);

function usePromptInput() {
  const ctx = useContext(PromptInputContext);
  if (!ctx) {
    throw new Error("PromptInput subcomponents must be used inside PromptInput");
  }
  return ctx;
}

export interface PromptInputProps {
  value: string;
  onValueChange: (value: string) => void;
  isLoading?: boolean;
  onSubmit?: () => void;
  maxHeight?: number;
  className?: string;
  children: ReactNode;
}

export function PromptInput({
  value,
  onValueChange,
  isLoading = false,
  onSubmit,
  maxHeight = 200,
  className,
  children,
}: PromptInputProps) {
  return (
    <PromptInputContext.Provider
      value={{ value, onValueChange, isLoading, onSubmit, maxHeight }}
    >
      <div
        className={cn(
          "rounded-2xl border border-zinc-800 bg-zinc-900 p-2 shadow-sm transition focus-within:border-zinc-600",
          className,
        )}
      >
        {children}
      </div>
    </PromptInputContext.Provider>
  );
}

export interface PromptInputTextareaProps
  extends Omit<
    TextareaHTMLAttributes<HTMLTextAreaElement>,
    "value" | "onChange"
  > {}

export function PromptInputTextarea({
  className,
  onKeyDown,
  ...props
}: PromptInputTextareaProps) {
  const { value, onValueChange, isLoading, onSubmit, maxHeight } =
    usePromptInput();
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
  }, [value, maxHeight]);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented) return;
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (!isLoading) {
        onSubmit?.();
      }
    }
  };

  return (
    <textarea
      ref={textareaRef}
      rows={1}
      value={value}
      onChange={(e) => onValueChange(e.target.value)}
      onKeyDown={handleKeyDown}
      disabled={isLoading}
      className={cn(
        "w-full resize-none bg-transparent px-2 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none disabled:opacity-60",
        className,
      )}
      {...props}
    />
  );
}

export function PromptInputActions({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("mt-1 flex items-center justify-between gap-2 px-1", className)}
      {...props}
    >
      {children}
    </div>
  );
}
