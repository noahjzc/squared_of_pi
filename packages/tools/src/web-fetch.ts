import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const DEFAULT_MAX_CHARS = 16_000;
const MIN_MAX_CHARS = 500;
const MAX_MAX_CHARS = 40_000;
const DEFAULT_TIMEOUT_MS = 20_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 60_000;
const MAX_RAW_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_PRETTY_JSON_BYTES = 200 * 1024; // 200 KB

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (compatible; SquaredOfPi/1.0; +https://github.com/noahjzc/squared_of_pi)";

const BINARY_CONTENT_TYPE_PREFIXES = [
  "image/",
  "audio/",
  "video/",
  "font/",
];

const BINARY_CONTENT_TYPES = new Set([
  "application/pdf",
  "application/octet-stream",
  "application/zip",
  "application/x-zip-compressed",
  "application/gzip",
]);

const SKIP_SUBTREE_TAGS = new Set([
  "nav",
  "header",
  "footer",
  "aside",
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "iframe",
  "form",
]);

const RAW_TEXT_TAGS = new Set(["script", "style", "noscript", "template"]);

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  copy: "\u00a9",
};

export interface HtmlToMarkdownResult {
  title: string;
  description: string;
  markdown: string;
  isLikelySpaShell: boolean;
}

export interface WebFetchParams {
  url: string;
  maxChars?: number;
  offset?: number;
  timeoutMs?: number;
}

export interface WebFetchOptions {
  fetchImpl?: typeof fetch;
}

export interface WebFetchResult {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  title?: string;
  content: string;
  totalChars: number;
  offset: number;
  truncated: boolean;
  nextOffset?: number;
  isLikelySpaShell?: boolean;
}

interface TextNode {
  kind: "text";
  text: string;
}

interface ElementNode {
  kind: "element";
  tag: string;
  attrs: Record<string, string>;
  children: HtmlNode[];
}

type HtmlNode = TextNode | ElementNode;

export function decodeHtmlEntities(input: string): string {
  if (!input.includes("&")) return input;
  return input.replace(
    /&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));/g,
    (match, hex: string | undefined, dec: string | undefined, name: string | undefined) => {
      if (hex !== undefined) {
        const cp = Number.parseInt(hex, 16);
        if (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff) {
          return String.fromCodePoint(cp);
        }
        return match;
      }
      if (dec !== undefined) {
        const cp = Number.parseInt(dec, 10);
        if (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff) {
          return String.fromCodePoint(cp);
        }
        return match;
      }
      if (name !== undefined) {
        const mapped = NAMED_ENTITIES[name.toLowerCase()];
        if (mapped !== undefined) return mapped;
      }
      return match;
    },
  );
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe =
    /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(raw)) !== null) {
    const rawKey = m[1];
    if (!rawKey) continue;
    const key = rawKey.toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? "";
    attrs[key] = decodeHtmlEntities(val);
  }
  return attrs;
}

function parseHtmlTree(html: string): ElementNode {
  const root: ElementNode = {
    kind: "element",
    tag: "#root",
    attrs: {},
    children: [],
  };
  const stack: ElementNode[] = [root];
  const len = html.length;
  let pos = 0;

  while (pos < len) {
    const lt = html.indexOf("<", pos);
    const parent = stack[stack.length - 1]!;
    if (lt === -1) {
      const text = html.slice(pos);
      if (text) {
        parent.children.push({ kind: "text", text });
      }
      break;
    }

    if (lt > pos) {
      parent.children.push({
        kind: "text",
        text: html.slice(pos, lt),
      });
    }

    // HTML comment <!-- ... -->
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      pos = end === -1 ? len : end + 3;
      continue;
    }

    // Doctype / CDATA / processing instruction
    if (html.startsWith("<!", lt) || html.startsWith("<?", lt)) {
      const end = html.indexOf(">", lt + 2);
      pos = end === -1 ? len : end + 1;
      continue;
    }

    // Closing tag </tag>
    if (html[lt + 1] === "/") {
      const gt = html.indexOf(">", lt + 2);
      if (gt === -1) break;
      const closeTag = html
        .slice(lt + 2, gt)
        .trim()
        .toLowerCase()
        .split(/\s+/)[0];
      if (closeTag) {
        for (let i = stack.length - 1; i >= 1; i--) {
          if (stack[i]?.tag === closeTag) {
            stack.length = i;
            break;
          }
        }
      }
      pos = gt + 1;
      continue;
    }

    // Opening tag <tag ...>
    const tagMatch = /^<([a-zA-Z][a-zA-Z0-9:-]*)/.exec(html.slice(lt));
    if (!tagMatch || !tagMatch[1]) {
      // Stray '<' character in text
      parent.children.push({ kind: "text", text: "<" });
      pos = lt + 1;
      continue;
    }

    const tagName = tagMatch[1].toLowerCase();
    // Scan to closing '>' respecting quoted attribute values
    let cursor = lt + tagMatch[0].length;
    let quote: string | null = null;
    while (cursor < len) {
      const ch = html[cursor];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      cursor++;
    }
    if (cursor >= len) break;

    const rawAttrs = html.slice(lt + tagMatch[0].length, cursor);
    const selfClosing = /\/\s*$/.test(rawAttrs) || VOID_TAGS.has(tagName);
    const cleanAttrs = selfClosing
      ? rawAttrs.replace(/\/\s*$/, "")
      : rawAttrs;

    const node: ElementNode = {
      kind: "element",
      tag: tagName,
      attrs: cleanAttrs.trim() ? parseAttributes(cleanAttrs) : {},
      children: [],
    };
    parent.children.push(node);
    pos = cursor + 1;

    // Raw text tags (script, style, noscript, template): jump straight to </tag>
    if (!selfClosing && RAW_TEXT_TAGS.has(tagName)) {
      const closeRe = new RegExp(`</${tagName}\\s*>`, "i");
      const rest = html.slice(pos);
      const closeMatch = closeRe.exec(rest);
      if (closeMatch) {
        if (closeMatch.index > 0) {
          node.children.push({
            kind: "text",
            text: rest.slice(0, closeMatch.index),
          });
        }
        pos += closeMatch.index + closeMatch[0].length;
      } else {
        pos = len;
      }
      continue;
    }

    if (!selfClosing) {
      stack.push(node);
    }
  }

  return root;
}

function collectRawText(node: HtmlNode): string {
  if (node.kind === "text") return decodeHtmlEntities(node.text);
  return node.children.map(collectRawText).join("");
}

function findFirstByTag(root: ElementNode, tag: string): ElementNode | null {
  for (const child of root.children) {
    if (child.kind !== "element") continue;
    if (child.tag === tag) return child;
    const nested = findFirstByTag(child, tag);
    if (nested) return nested;
  }
  return null;
}

function findMetaDescription(root: ElementNode): string {
  let ogFallback = "";
  const walk = (el: ElementNode): string | null => {
    for (const child of el.children) {
      if (child.kind !== "element") continue;
      if (child.tag === "meta") {
        const name = (child.attrs.name ?? "").toLowerCase();
        const prop = (child.attrs.property ?? "").toLowerCase();
        const content = (child.attrs.content ?? "").trim();
        if (name === "description" && content) return content;
        if (!ogFallback && prop === "og:description" && content) {
          ogFallback = content;
        }
      }
      const found = walk(child);
      if (found) return found;
    }
    return null;
  };
  return walk(root) ?? ogFallback;
}

function findPrimaryContainers(root: ElementNode): ElementNode[] {
  const mains: ElementNode[] = [];
  const articles: ElementNode[] = [];

  const walk = (el: ElementNode) => {
    for (const child of el.children) {
      if (child.kind !== "element") continue;
      if (SKIP_SUBTREE_TAGS.has(child.tag)) continue;
      if (child.tag === "main") {
        mains.push(child);
        continue;
      }
      if (child.tag === "article") {
        articles.push(child);
        continue;
      }
      walk(child);
    }
  };
  walk(root);
  return mains.length > 0 ? mains : articles;
}

function resolveHref(href: string, baseUrl: string): string | null {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("javascript:") ||
    lower.startsWith("data:") ||
    lower.startsWith("vbscript:")
  ) {
    return null;
  }
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      return null;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

interface RenderContext {
  baseUrl: string;
  listStack: Array<{ type: "ul" | "ol"; index: number }>;
}

function collapseInlineWhitespace(text: string): string {
  return text.replace(/[ \t\r\n]+/g, " ");
}

function extractCodeLanguage(el: ElementNode): string {
  const cls = el.attrs.class ?? "";
  const match = /(?:^|\s)(?:language|lang)-([a-zA-Z0-9_+#.-]+)/.exec(cls);
  return match?.[1] ?? "";
}

function renderTable(table: ElementNode, ctx: RenderContext): string {
  const rows: string[][] = [];

  const collectRows = (el: ElementNode) => {
    for (const child of el.children) {
      if (child.kind !== "element") continue;
      if (SKIP_SUBTREE_TAGS.has(child.tag)) continue;
      if (child.tag === "tr") {
        const cells: string[] = [];
        for (const cell of child.children) {
          if (
            cell.kind === "element" &&
            (cell.tag === "th" || cell.tag === "td")
          ) {
            const raw = renderChildren(cell, ctx)
              .replace(/\r?\n+/g, " ")
              .replace(/\s+/g, " ")
              .replace(/\|/g, "\\|")
              .trim();
            cells.push(raw);
          }
        }
        if (cells.length > 0) rows.push(cells);
      } else if (
        child.tag === "thead" ||
        child.tag === "tbody" ||
        child.tag === "tfoot"
      ) {
        collectRows(child);
      }
    }
  };

  collectRows(table);
  if (rows.length === 0) return "";

  const colCount = Math.max(...rows.map((r) => r.length));
  const padRow = (r: string[]) => {
    const padded = [...r];
    while (padded.length < colCount) padded.push("");
    return `| ${padded.join(" | ")} |`;
  };

  const headerRow = rows[0]!;
  const lines: string[] = [
    padRow(headerRow),
    `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`,
    ...rows.slice(1).map(padRow),
  ];
  return `\n\n${lines.join("\n")}\n\n`;
}

function renderChildren(el: ElementNode, ctx: RenderContext): string {
  return el.children.map((child) => renderNode(child, ctx)).join("");
}

function renderNode(node: HtmlNode, ctx: RenderContext): string {
  if (node.kind === "text") {
    return collapseInlineWhitespace(decodeHtmlEntities(node.text));
  }

  const { tag } = node;
  if (SKIP_SUBTREE_TAGS.has(tag)) return "";

  switch (tag) {
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6": {
      const level = Number.parseInt(tag.charAt(1), 10);
      const text = renderChildren(node, ctx).replace(/\s+/g, " ").trim();
      if (!text) return "";
      return `\n\n${"#".repeat(level)} ${text}\n\n`;
    }

    case "pre": {
      const codeChild = node.children.find(
        (c): c is ElementNode => c.kind === "element" && c.tag === "code",
      );
      const lang =
        (codeChild ? extractCodeLanguage(codeChild) : "") ||
        extractCodeLanguage(node);
      const rawCode = collectRawText(codeChild ?? node).replace(/^\n+|\n+$/g, "");
      if (!rawCode) return "";
      const fence = rawCode.includes("```") ? "````" : "```";
      return `\n\n${fence}${lang}\n${rawCode}\n${fence}\n\n`;
    }

    case "code": {
      const codeText = collectRawText(node).replace(/\s+/g, " ").trim();
      if (!codeText) return "";
      if (codeText.includes("`")) {
        return `\`\` ${codeText} \`\``;
      }
      return `\`${codeText}\``;
    }

    case "strong":
    case "b": {
      const inner = renderChildren(node, ctx).trim();
      return inner ? `**${inner}**` : "";
    }

    case "em":
    case "i": {
      const inner = renderChildren(node, ctx).trim();
      return inner ? `*${inner}*` : "";
    }

    case "a": {
      const label = renderChildren(node, ctx).replace(/\s+/g, " ").trim();
      const href = node.attrs.href ?? "";
      const resolved = resolveHref(href, ctx.baseUrl);
      if (!resolved) return label;
      if (!label) return resolved;
      return `[${label}](${resolved})`;
    }

    case "br":
      return "\n";

    case "hr":
      return "\n\n---\n\n";

    case "ul":
    case "ol": {
      ctx.listStack.push({ type: tag, index: 0 });
      const inner = renderChildren(node, ctx);
      ctx.listStack.pop();
      const trimmed = inner.replace(/^\n+|\n+$/g, "");
      if (!trimmed) return "";
      return ctx.listStack.length === 0 ? `\n\n${trimmed}\n\n` : `\n${trimmed}`;
    }

    case "li": {
      const depth = Math.max(1, ctx.listStack.length);
      const top = ctx.listStack[ctx.listStack.length - 1];
      let prefix = "- ";
      if (top && top.type === "ol") {
        top.index += 1;
        prefix = `${top.index}. `;
      }
      const indent = "  ".repeat(depth - 1);
      const inner = renderChildren(node, ctx)
        .replace(/^\s+|\s+$/g, "")
        .replace(/\n{2,}/g, "\n");
      if (!inner) return "";
      const lines = inner.split("\n");
      const first = `${indent}${prefix}${(lines[0] ?? "").trim()}`;
      const rest = lines.slice(1).map((line) => {
        if (/^\s*(?:- |\d+\. )/.test(line)) return line;
        return `${indent}  ${line.trim()}`;
      });
      return `\n${[first, ...rest].join("\n")}`;
    }

    case "blockquote": {
      const inner = normalizeMarkdown(renderChildren(node, ctx));
      if (!inner) return "";
      const quoted = inner
        .split("\n")
        .map((line) => (line ? `> ${line}` : ">"))
        .join("\n");
      return `\n\n${quoted}\n\n`;
    }

    case "table":
      return renderTable(node, ctx);

    case "p":
    case "div":
    case "section":
    case "article":
    case "main": {
      const inner = renderChildren(node, ctx).trim();
      if (!inner) return "";
      return `\n\n${inner}\n\n`;
    }

    default:
      return renderChildren(node, ctx);
  }
}

function normalizeMarkdown(raw: string): string {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  let inFence = false;
  const cleaned = lines.map((line) => {
    const trimmed = line.trim();
    if (/^`{3,}/.test(trimmed)) {
      inFence = !inFence;
      return trimmed;
    }
    if (inFence) return line;
    return line.replace(/[ \t]+$/g, "").replace(/^ (?=\S)/, "");
  });
  return cleaned
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function htmlToMarkdown(
  html: string,
  baseUrl: string,
): HtmlToMarkdownResult {
  const tree = parseHtmlTree(html);
  const titleNode = findFirstByTag(tree, "title");
  const title = titleNode
    ? collapseInlineWhitespace(collectRawText(titleNode)).trim()
    : "";
  const description = findMetaDescription(tree);

  const ctx: RenderContext = { baseUrl, listStack: [] };

  let markdown = "";
  const primaryContainers = findPrimaryContainers(tree);
  if (primaryContainers.length > 0) {
    const primaryMd = normalizeMarkdown(
      primaryContainers.map((c) => renderNode(c, ctx)).join("\n\n"),
    );
    if (primaryMd.length >= 200) {
      markdown = primaryMd;
    }
  }

  if (!markdown) {
    const body = findFirstByTag(tree, "body") ?? tree;
    markdown = normalizeMarkdown(renderNode(body, ctx));
  }

  const isLikelySpaShell =
    markdown.trim().length < 150 &&
    (/<div[^>]+id=["'](root|app|__next|__nuxt)["']/i.test(html) ||
      (html.match(/<script\b/gi)?.length ?? 0) >= 3);

  return {
    title,
    description,
    markdown,
    isLikelySpaShell,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isBinaryContentType(contentType: string): boolean {
  const mime = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  if (!mime) return false;
  if (BINARY_CONTENT_TYPES.has(mime)) return true;
  return BINARY_CONTENT_TYPE_PREFIXES.some((prefix) => mime.startsWith(prefix));
}

async function readResponseTextCapped(
  response: Response,
  maxBytes: number,
): Promise<{ text: string; byteTruncated: boolean }> {
  if (!response.body) {
    const text = await response.text();
    const buf = Buffer.from(text, "utf8");
    if (buf.byteLength <= maxBytes) {
      return { text, byteTruncated: false };
    }
    return {
      text: buf.subarray(0, maxBytes).toString("utf8"),
      byteTruncated: true,
    };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let byteTruncated = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      if (totalBytes + value.byteLength > maxBytes) {
        const remaining = maxBytes - totalBytes;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          totalBytes += remaining;
        }
        byteTruncated = true;
        await reader.cancel().catch(() => {});
        break;
      }

      chunks.push(value);
      totalBytes += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  const decoder = new TextDecoder("utf-8", { fatal: false });
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: decoder.decode(combined), byteTruncated };
}

export async function fetchWebPage(
  params: WebFetchParams,
  options?: WebFetchOptions,
): Promise<WebFetchResult> {
  const rawUrl = params.url?.trim();
  if (!rawUrl) {
    throw new Error("web_fetch requires a non-empty url");
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }

  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(
      `Unsupported URL protocol "${parsedUrl.protocol}". Only http: and https: URLs are allowed.`,
    );
  }

  const maxChars = clamp(
    Math.floor(params.maxChars ?? DEFAULT_MAX_CHARS),
    MIN_MAX_CHARS,
    MAX_MAX_CHARS,
  );
  const offset = Math.max(0, Math.floor(params.offset ?? 0));
  const timeoutMs = clamp(
    Math.floor(params.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    MIN_TIMEOUT_MS,
    MAX_TIMEOUT_MS,
  );

  const fetchFn = options?.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await fetchFn(parsedUrl.toString(), {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        Accept:
          "text/markdown, text/html;q=0.9, application/json;q=0.8, text/plain;q=0.7",
        "User-Agent": DEFAULT_USER_AGENT,
      },
    });
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(
        `web_fetch timed out after ${timeoutMs}ms for ${parsedUrl.toString()}`,
      );
    }
    throw new Error(
      `web_fetch request failed for ${parsedUrl.toString()}: ${err instanceof Error ? err.message : String(err)}`,
    );
  } finally {
    clearTimeout(timer);
  }

  const finalUrl = response.url || parsedUrl.toString();
  const contentType = response.headers.get("content-type") ?? "text/plain";
  const mime = (contentType.split(";")[0] ?? "").trim().toLowerCase();

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(
      `HTTP ${response.status} ${response.statusText || "Error"} fetching ${finalUrl}`,
    );
  }

  if (isBinaryContentType(contentType)) {
    await response.body?.cancel().catch(() => {});
    const contentLength = response.headers.get("content-length");
    const notice = [
      `Binary content detected (${mime || contentType}) at ${finalUrl}.`,
      contentLength ? `Content-Length: ${contentLength} bytes.` : null,
      "Binary responses are not decoded as text.",
    ]
      .filter(Boolean)
      .join(" ");
    return {
      url: parsedUrl.toString(),
      finalUrl,
      status: response.status,
      contentType,
      content: notice,
      totalChars: notice.length,
      offset: 0,
      truncated: false,
    };
  }

  const { text: rawText, byteTruncated } = await readResponseTextCapped(
    response,
    MAX_RAW_BYTES,
  );

  let fullContent: string;
  let title: string | undefined;
  let isLikelySpaShell: boolean | undefined;

  if (mime === "application/json" || mime.endsWith("+json")) {
    if (Buffer.byteLength(rawText, "utf8") <= MAX_PRETTY_JSON_BYTES) {
      try {
        fullContent = JSON.stringify(JSON.parse(rawText), null, 2);
      } catch {
        fullContent = rawText;
      }
    } else {
      fullContent = rawText;
    }
  } else if (mime === "text/markdown" || mime === "text/plain") {
    fullContent = rawText;
  } else if (
    mime === "text/html" ||
    mime === "application/xhtml+xml" ||
    /^\s*<(?:!doctype|html|head|body)\b/i.test(rawText)
  ) {
    const converted = htmlToMarkdown(rawText, finalUrl);
    title = converted.title || undefined;
    isLikelySpaShell = converted.isLikelySpaShell;
    const parts: string[] = [];
    if (converted.description && !converted.markdown.includes(converted.description)) {
      parts.push(`> ${converted.description}`);
    }
    if (converted.markdown) {
      parts.push(converted.markdown);
    }
    if (converted.isLikelySpaShell) {
      parts.push(
        "\n> Note: This page appears to be a JS-rendered SPA shell with minimal static HTML content. Use `chrome-devtools` MCP (discoverable via `tool_search`) to render and inspect JS-heavy pages.",
      );
    }
    fullContent = parts.join("\n\n").trim();
  } else {
    fullContent = rawText;
  }

  if (byteTruncated) {
    fullContent += `\n\n[Response body capped at ${MAX_RAW_BYTES} bytes]`;
  }

  const totalChars = fullContent.length;
  const sliced = fullContent.slice(offset, offset + maxChars);
  const truncated = offset + maxChars < totalChars;
  const nextOffset = truncated ? offset + maxChars : undefined;

  return {
    url: parsedUrl.toString(),
    finalUrl,
    status: response.status,
    contentType,
    ...(title ? { title } : {}),
    content: sliced,
    totalChars,
    offset,
    truncated,
    ...(nextOffset !== undefined ? { nextOffset } : {}),
    ...(isLikelySpaShell !== undefined ? { isLikelySpaShell } : {}),
  };
}

const WebFetchParamsSchema = Type.Object({
  url: Type.String({
    description: "The http:// or https:// URL to fetch.",
  }),
  maxChars: Type.Optional(
    Type.Integer({
      minimum: MIN_MAX_CHARS,
      maximum: MAX_MAX_CHARS,
      description: `Maximum characters to return (default: ${DEFAULT_MAX_CHARS}, range: ${MIN_MAX_CHARS}..${MAX_MAX_CHARS}).`,
    }),
  ),
  offset: Type.Optional(
    Type.Integer({
      minimum: 0,
      description:
        "Character offset into the converted document for paginating long pages (default: 0).",
    }),
  ),
  timeoutMs: Type.Optional(
    Type.Integer({
      minimum: MIN_TIMEOUT_MS,
      maximum: MAX_TIMEOUT_MS,
      description: `Request timeout in milliseconds (default: ${DEFAULT_TIMEOUT_MS}, range: ${MIN_TIMEOUT_MS}..${MAX_TIMEOUT_MS}).`,
    }),
  ),
});

export function createWebFetchTool(options?: WebFetchOptions) {
  return defineTool({
    name: "web_fetch",
    label: "Web Fetch",
    description:
      "Fetch an http/https URL and return clean Markdown (or pretty-printed JSON / plain text). Strips navigation/scripts/styles, resolves relative links, and supports offset pagination.",
    promptSnippet:
      "Fetch a web page, documentation URL, or JSON API and return clean Markdown with offset pagination",
    promptGuidelines: [
      "Use web_fetch first for reading URLs, documentation, and APIs (returns clean Markdown and supports offset pagination)",
      "If web_fetch reports a JS-rendered SPA shell or the page requires login/interactive rendering, fall back to chrome-devtools MCP via tool_search",
    ],
    executionMode: "parallel",
    parameters: WebFetchParamsSchema,
    async execute(_toolCallId, params) {
      const result = await fetchWebPage(params, options);
      const headerLines = [
        `URL: ${result.finalUrl}`,
        result.title ? `Title: ${result.title}` : null,
        `Status: ${result.status} | Content-Type: ${result.contentType}`,
        result.truncated
          ? `Showing chars ${result.offset}..${result.offset + result.content.length} of ${result.totalChars} (pass offset=${result.nextOffset} to continue)`
          : `Chars: ${result.totalChars}`,
      ].filter(Boolean);

      const text = `${headerLines.join("\n")}\n\n${result.content}`;
      return {
        content: [{ type: "text", text }],
        details: {
          url: result.url,
          finalUrl: result.finalUrl,
          status: result.status,
          contentType: result.contentType,
          title: result.title,
          totalChars: result.totalChars,
          offset: result.offset,
          truncated: result.truncated,
          nextOffset: result.nextOffset,
          isLikelySpaShell: result.isLikelySpaShell,
        },
      };
    },
  });
}
