import { cn } from "@/lib/utils";
import { Code2, Eye, List, ListOrdered, Pencil, Quote } from "lucide-react";
import {
  createContext,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  type TextareaHTMLAttributes,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { Markdown } from "./markdown";

interface PromptInputContextValue {
  value: string;
  onValueChange: (value: string) => void;
  isLoading: boolean;
  onSubmit?: () => void;
  maxHeight: number;
  previewMode: boolean;
  setPreviewMode: (next: boolean) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}

const PromptInputContext = createContext<PromptInputContextValue | null>(null);

function usePromptInput() {
  const ctx = useContext(PromptInputContext);
  if (!ctx) {
    throw new Error("PromptInput subcomponents must be used inside PromptInput");
  }
  return ctx;
}

function setSelectionNextFrame(
  el: HTMLTextAreaElement | null,
  start: number,
  end: number = start,
) {
  if (!el) return;
  requestAnimationFrame(() => {
    el.focus();
    el.setSelectionRange(start, end);
  });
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
  const [previewMode, setPreviewMode] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Return to edit mode automatically when input is cleared (e.g. after submit)
  useEffect(() => {
    if (!value && previewMode) {
      setPreviewMode(false);
    }
  }, [value, previewMode]);

  return (
    <PromptInputContext.Provider
      value={{
        value,
        onValueChange,
        isLoading,
        onSubmit,
        maxHeight,
        previewMode,
        setPreviewMode,
        textareaRef,
      }}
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
  const {
    value,
    onValueChange,
    isLoading,
    onSubmit,
    maxHeight,
    previewMode,
    textareaRef,
  } = usePromptInput();

  useEffect(() => {
    const el = textareaRef.current;
    if (!el || previewMode) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
  }, [value, maxHeight, previewMode, textareaRef]);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented || e.nativeEvent.isComposing) return;

    const el = textareaRef.current;
    if (!el) return;

    const start = el.selectionStart;
    const end = el.selectionEnd;

    // Inline formatting shortcuts: Cmd/Ctrl+B (bold) and Cmd/Ctrl+E (inline code)
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
      const lower = e.key.toLowerCase();
      if (lower === "b" || lower === "e") {
        e.preventDefault();
        const wrapper = lower === "b" ? "**" : "`";
        const selected = value.slice(start, end);
        const next =
          value.slice(0, start) +
          wrapper +
          selected +
          wrapper +
          value.slice(end);
        onValueChange(next);
        const cursorStart = start + wrapper.length;
        const cursorEnd = cursorStart + selected.length;
        setSelectionNextFrame(el, cursorStart, cursorEnd);
        return;
      }
    }

    // Tab / Shift+Tab indentation (2 spaces)
    if (e.key === "Tab" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      const lineEndIdx = value.indexOf("\n", end);
      const lineEnd = lineEndIdx === -1 ? value.length : lineEndIdx;
      const block = value.slice(lineStart, lineEnd);
      const lines = block.split("\n");

      if (!e.shiftKey) {
        const indented = lines.map((l) => `  ${l}`).join("\n");
        const next = value.slice(0, lineStart) + indented + value.slice(lineEnd);
        onValueChange(next);
        setSelectionNextFrame(el, start + 2, end + lines.length * 2);
      } else {
        let removedFirst = 0;
        let removedTotal = 0;
        const unindented = lines
          .map((l, idx) => {
            if (l.startsWith("  ")) {
              if (idx === 0) removedFirst = 2;
              removedTotal += 2;
              return l.slice(2);
            }
            if (l.startsWith(" ") || l.startsWith("\t")) {
              if (idx === 0) removedFirst = 1;
              removedTotal += 1;
              return l.slice(1);
            }
            return l;
          })
          .join("\n");
        const next =
          value.slice(0, lineStart) + unindented + value.slice(lineEnd);
        onValueChange(next);
        const nextStart = Math.max(lineStart, start - removedFirst);
        const nextEnd = Math.max(nextStart, end - removedTotal);
        setSelectionNextFrame(el, nextStart, nextEnd);
      }
      return;
    }

    // Smart Shift+Enter continuation for lists, tasks, quotes, and code fences
    if (e.key === "Enter" && e.shiftKey) {
      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      const lineEndIdx = value.indexOf("\n", end);
      const lineEnd = lineEndIdx === -1 ? value.length : lineEndIdx;
      const beforeCursor = value.slice(lineStart, start);
      const afterCursorOnLine = value.slice(end, lineEnd);

      // 1. Fenced code block opening (e.g. ``` or ```ts)
      const fenceMatch = /^(\s*)```([a-zA-Z0-9_-]*)$/.exec(beforeCursor);
      if (fenceMatch && afterCursorOnLine.trim() === "") {
        e.preventDefault();
        const indent = fenceMatch[1] ?? "";
        const insert = `\n${indent}\n${indent}\`\`\``;
        const next = value.slice(0, start) + insert + value.slice(end);
        onValueChange(next);
        setSelectionNextFrame(el, start + 1 + indent.length);
        return;
      }

      // 2. Task list (- [ ] / - [x])
      const taskMatch = /^(\s*)([-*])\s+\[(?: |x|X)\]\s(.*)$/.exec(
        beforeCursor,
      );
      if (taskMatch) {
        e.preventDefault();
        const indent = taskMatch[1] ?? "";
        const bullet = taskMatch[2] ?? "-";
        const body = taskMatch[3] ?? "";
        if (!body.trim() && !afterCursorOnLine.trim()) {
          const next = value.slice(0, lineStart) + value.slice(end);
          onValueChange(next);
          setSelectionNextFrame(el, lineStart);
        } else {
          const insert = `\n${indent}${bullet} [ ] `;
          const next = value.slice(0, start) + insert + value.slice(end);
          onValueChange(next);
          setSelectionNextFrame(el, start + insert.length);
        }
        return;
      }

      // 3. Unordered list (- / *)
      const ulMatch = /^(\s*)([-*])\s(.*)$/.exec(beforeCursor);
      if (ulMatch) {
        e.preventDefault();
        const indent = ulMatch[1] ?? "";
        const bullet = ulMatch[2] ?? "-";
        const body = ulMatch[3] ?? "";
        if (!body.trim() && !afterCursorOnLine.trim()) {
          const next = value.slice(0, lineStart) + value.slice(end);
          onValueChange(next);
          setSelectionNextFrame(el, lineStart);
        } else {
          const insert = `\n${indent}${bullet} `;
          const next = value.slice(0, start) + insert + value.slice(end);
          onValueChange(next);
          setSelectionNextFrame(el, start + insert.length);
        }
        return;
      }

      // 4. Ordered list (1. / 2. ...)
      const olMatch = /^(\s*)(\d+)\.\s(.*)$/.exec(beforeCursor);
      if (olMatch) {
        e.preventDefault();
        const indent = olMatch[1] ?? "";
        const num = Number(olMatch[2]);
        const body = olMatch[3] ?? "";
        if (!body.trim() && !afterCursorOnLine.trim()) {
          const next = value.slice(0, lineStart) + value.slice(end);
          onValueChange(next);
          setSelectionNextFrame(el, lineStart);
        } else {
          const insert = `\n${indent}${num + 1}. `;
          const next = value.slice(0, start) + insert + value.slice(end);
          onValueChange(next);
          setSelectionNextFrame(el, start + insert.length);
        }
        return;
      }

      // 5. Blockquote (> )
      const quoteMatch = /^(\s*)>\s?(.*)$/.exec(beforeCursor);
      if (quoteMatch) {
        e.preventDefault();
        const indent = quoteMatch[1] ?? "";
        const body = quoteMatch[2] ?? "";
        if (!body.trim() && !afterCursorOnLine.trim()) {
          const next = value.slice(0, lineStart) + value.slice(end);
          onValueChange(next);
          setSelectionNextFrame(el, lineStart);
        } else {
          const insert = `\n${indent}> `;
          const next = value.slice(0, start) + insert + value.slice(end);
          onValueChange(next);
          setSelectionNextFrame(el, start + insert.length);
        }
        return;
      }

      return;
    }

    // Normal Enter submits
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!isLoading) {
        onSubmit?.();
      }
    }
  };

  if (previewMode) {
    return (
      <div
        style={{ maxHeight: `${Math.max(maxHeight, 220)}px` }}
        className="min-h-[44px] overflow-y-auto rounded-lg border border-zinc-800/70 bg-zinc-950/60 px-3 py-2 text-sm text-zinc-100"
      >
        {value.trim() ? (
          <Markdown preserveLineBreaks>{value}</Markdown>
        ) : (
          <span className="text-xs italic text-zinc-500">（暂无可预览内容）</span>
        )}
      </div>
    );
  }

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

export function PromptInputMarkdownToolbar() {
  const {
    value,
    onValueChange,
    isLoading,
    previewMode,
    setPreviewMode,
    textareaRef,
  } = usePromptInput();

  const insertLinePrefix = (prefix: string) => {
    if (previewMode) setPreviewMode(false);
    const el = textareaRef.current;
    const start = el ? el.selectionStart : value.length;
    const end = el ? el.selectionEnd : value.length;
    const lineStart = value.lastIndexOf("\n", start - 1) + 1;
    const next = value.slice(0, lineStart) + prefix + value.slice(lineStart);
    onValueChange(next);
    setSelectionNextFrame(el, start + prefix.length, end + prefix.length);
  };

  const insertCodeFence = () => {
    if (previewMode) setPreviewMode(false);
    const el = textareaRef.current;
    const start = el ? el.selectionStart : value.length;
    const end = el ? el.selectionEnd : value.length;
    const selected = value.slice(start, end);
    const needsLeadingNewline = start > 0 && value[start - 1] !== "\n";
    const lead = needsLeadingNewline ? "\n" : "";
    const insert = `${lead}\`\`\`\n${selected}\n\`\`\`\n`;
    const next = value.slice(0, start) + insert + value.slice(end);
    onValueChange(next);
    const cursorPos = start + lead.length + 4 + selected.length;
    setSelectionNextFrame(el, cursorPos);
  };

  const btnClass =
    "inline-flex h-6 items-center justify-center rounded-md px-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40";

  return (
    <div className="flex items-center gap-0.5">
      <button
        type="button"
        disabled={isLoading}
        onClick={() => insertLinePrefix("- ")}
        title="无序列表 (- )"
        aria-label="无序列表"
        className={btnClass}
      >
        <List className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        disabled={isLoading}
        onClick={() => insertLinePrefix("1. ")}
        title="有序列表 (1. )"
        aria-label="有序列表"
        className={btnClass}
      >
        <ListOrdered className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        disabled={isLoading}
        onClick={insertCodeFence}
        title="代码块 (```)"
        aria-label="代码块"
        className={btnClass}
      >
        <Code2 className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        disabled={isLoading}
        onClick={() => insertLinePrefix("> ")}
        title="引用 (> )"
        aria-label="引用"
        className={btnClass}
      >
        <Quote className="h-3.5 w-3.5" />
      </button>

      <span className="mx-1 h-3.5 w-px bg-zinc-800" />

      <button
        type="button"
        disabled={isLoading}
        onClick={() => setPreviewMode(!previewMode)}
        title={previewMode ? "切换回编辑模式" : "预览 Markdown 渲染效果"}
        className={cn(
          "inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition disabled:opacity-40",
          previewMode
            ? "bg-sky-950/70 text-sky-300 ring-1 ring-inset ring-sky-800/70"
            : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100",
        )}
      >
        {previewMode ? (
          <>
            <Pencil className="h-3 w-3" />
            <span>编辑</span>
          </>
        ) : (
          <>
            <Eye className="h-3 w-3" />
            <span>预览</span>
          </>
        )}
      </button>
    </div>
  );
}

export function PromptInputActions({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("mt-1.5 flex items-center justify-between gap-2", className)}
      {...props}
    >
      {children}
    </div>
  );
}
