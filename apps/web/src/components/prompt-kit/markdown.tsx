import { cn } from "@/lib/utils";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import markdownLang from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { Check, Copy } from "lucide-react";
import {
  isValidElement,
  memo,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

// Register core languages once (fast bundle, zero WASM startup lag)
hljs.registerLanguage("kotlin", kotlin);
hljs.registerLanguage("kt", kotlin);
hljs.registerLanguage("kts", kotlin);
hljs.registerLanguage("java", java);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("ts", typescript);
hljs.registerLanguage("tsx", typescript);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("js", javascript);
hljs.registerLanguage("jsx", javascript);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("html", xml);
hljs.registerLanguage("python", python);
hljs.registerLanguage("py", python);
hljs.registerLanguage("bash", bash);
hljs.registerLanguage("sh", bash);
hljs.registerLanguage("shell", bash);
hljs.registerLanguage("zsh", bash);
hljs.registerLanguage("json", json);
hljs.registerLanguage("yaml", yaml);
hljs.registerLanguage("yml", yaml);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("diff", diff);
hljs.registerLanguage("css", css);
hljs.registerLanguage("markdown", markdownLang);
hljs.registerLanguage("md", markdownLang);
hljs.registerLanguage("go", go);
hljs.registerLanguage("rust", rust);
hljs.registerLanguage("rs", rust);

function extractTextFromNode(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractTextFromNode).join("");
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractTextFromNode(node.props.children);
  }
  return "";
}

function CodeBlock({
  language,
  code,
}: {
  language: string | null;
  code: string;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  const highlightedHtml = useMemo(() => {
    const cleanLang = language?.toLowerCase() ?? "";
    if (cleanLang && hljs.getLanguage(cleanLang)) {
      try {
        return hljs.highlight(code, {
          language: cleanLang,
          ignoreIllegals: true,
        }).value;
      } catch {
        return null;
      }
    }
    return null;
  }, [code, language]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 1500);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  return (
    <div className="my-2.5 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950">
      <div className="flex items-center justify-between border-b border-zinc-800/80 bg-zinc-900/70 px-3 py-1.5">
        <span className="font-mono text-[11px] uppercase tracking-wide text-zinc-400">
          {language || "text"}
        </span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className={cn(
            "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition",
            copied
              ? "text-emerald-400"
              : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200",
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
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-[0.86em] leading-relaxed text-zinc-200">
        {highlightedHtml !== null ? (
          <code
            className="hljs block"
            dangerouslySetInnerHTML={{ __html: highlightedHtml }}
          />
        ) : (
          <code className="block">{code}</code>
        )}
      </pre>
    </div>
  );
}

const markdownComponents: Partial<Components> = {
  pre: ({ children }) => {
    let language: string | null = null;
    let rawCode = "";

    if (
      isValidElement<{ className?: string; children?: ReactNode }>(children)
    ) {
      const match = /language-([^\s]+)/.exec(children.props.className ?? "");
      language = match?.[1] ?? null;
      rawCode = extractTextFromNode(children.props.children);
    } else {
      rawCode = extractTextFromNode(children);
    }

    const trimmed = rawCode.replace(/\n$/, "");
    return <CodeBlock language={language} code={trimmed} />;
  },
  code: ({ className, children, ...props }) => {
    const isBlock = Boolean(className?.includes("language-"));
    if (isBlock) {
      return (
        <code className={cn("font-mono text-[0.88em]", className)} {...props}>
          {children}
        </code>
      );
    }
    return (
      <code
        className="rounded bg-zinc-800/90 px-1.5 py-0.5 font-mono text-[0.86em] text-zinc-100"
        {...props}
      >
        {children}
      </code>
    );
  },
  h1: ({ children }) => (
    <h1 className="mb-2.5 mt-4 border-b border-zinc-800/70 pb-1 text-[1.28em] font-semibold text-zinc-50 first:mt-0">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="mb-2 mt-3.5 text-[1.14em] font-semibold text-zinc-100 first:mt-0">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mb-1.5 mt-3 text-[1.04em] font-semibold text-zinc-200 first:mt-0">
      {children}
    </h3>
  ),
  p: ({ children }) => (
    <p className="mb-2.5 leading-relaxed last:mb-0">{children}</p>
  ),
  ul: ({ children }) => (
    <ul className="mb-2.5 list-disc space-y-1 pl-5">{children}</ul>
  ),
  ol: ({ children }) => (
    <ol className="mb-2.5 list-decimal space-y-1 pl-5">{children}</ol>
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-2.5 border-l-2 border-sky-500/70 bg-zinc-900/60 py-1.5 pl-3 pr-2 text-zinc-300">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-3 border-zinc-800" />,
  table: ({ children }) => (
    <div className="my-2.5 overflow-x-auto rounded-lg border border-zinc-800">
      <table className="w-full border-collapse text-[0.9em]">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="bg-zinc-900/90">{children}</thead>,
  tbody: ({ children }) => (
    <tbody className="divide-y divide-zinc-800/70">{children}</tbody>
  ),
  tr: ({ children }) => (
    <tr className="transition hover:bg-zinc-900/40">{children}</tr>
  ),
  th: ({ children }) => (
    <th className="border-b border-zinc-800 px-3 py-1.5 text-left font-medium text-zinc-200">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="px-3 py-1.5 text-zinc-300">{children}</td>
  ),
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-sky-400 underline underline-offset-2 hover:text-sky-300"
    >
      {children}
    </a>
  ),
};

function preserveSoftBreaks(md: string): string {
  const lines = md.split("\n");
  let inFence = false;
  const out: string[] = [];

  const isStructural = (line: string) =>
    /^\s*(?:```|~~~|#{1,6}\s|>\s?|[-*+]\s|\d+\.\s|\||---+\s*$|\*\*\*+\s*$)/.test(
      line,
    );

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    const next = lines[i + 1];
    if (
      !inFence &&
      line.trim().length > 0 &&
      next !== undefined &&
      next.trim().length > 0 &&
      !isStructural(line) &&
      !isStructural(next) &&
      !line.endsWith("  ")
    ) {
      out.push(`${line}  `);
    } else {
      out.push(line);
    }
  }
  return out.join("\n");
}

export interface MarkdownProps {
  children: string;
  className?: string;
  preserveLineBreaks?: boolean;
}

export const Markdown = memo(function Markdown({
  children,
  className,
  preserveLineBreaks = false,
}: MarkdownProps) {
  const content = useMemo(
    () => (preserveLineBreaks ? preserveSoftBreaks(children) : children),
    [children, preserveLineBreaks],
  );

  return (
    <div
      className={cn(
        "break-words text-[length:inherit] text-zinc-100",
        className,
      )}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={markdownComponents}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
