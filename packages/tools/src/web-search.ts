import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { decodeHtmlEntities } from "./web-fetch.js";

export type WebSearchProvider =
  | "tavily"
  | "brave"
  | "firecrawl"
  | "serper"
  | "bocha"
  | "searxng"
  | "duckduckgo";

export interface WebSearchItem {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchParams {
  query: string;
  maxResults?: number;
  domain?: string;
  provider?: WebSearchProvider;
}

export interface WebSearchOptions {
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
}

export interface WebSearchResult {
  provider: WebSearchProvider;
  query: string;
  results: WebSearchItem[];
}

const VALID_PROVIDERS: readonly WebSearchProvider[] = [
  "tavily",
  "bocha",
  "brave",
  "firecrawl",
  "serper",
  "searxng",
  "duckduckgo",
];

const DEFAULT_MAX_RESULTS = 5;
const MIN_MAX_RESULTS = 1;
const MAX_MAX_RESULTS = 10;
const SEARCH_TIMEOUT_MS = 15_000;

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DDG_CONFIG_HINT =
  "Configure one of these in apps/server/.env for reliable search: BOCHA_API_KEY, TAVILY_API_KEY, BRAVE_API_KEY, FIRECRAWL_API_KEY, SERPER_API_KEY, or SEARXNG_URL.";

function isValidProvider(value: string): value is WebSearchProvider {
  return (VALID_PROVIDERS as readonly string[]).includes(value);
}

export function detectWebSearchProvider(
  env: Record<string, string | undefined> = process.env,
): WebSearchProvider {
  const explicit = env.WEB_SEARCH_PROVIDER?.trim().toLowerCase();
  if (explicit && explicit !== "auto" && isValidProvider(explicit)) {
    return explicit;
  }

  if (env.TAVILY_API_KEY?.trim()) return "tavily";
  if (env.BOCHA_API_KEY?.trim()) return "bocha";
  if (env.BRAVE_API_KEY?.trim()) return "brave";
  if (env.FIRECRAWL_API_KEY?.trim()) return "firecrawl";
  if (env.SERPER_API_KEY?.trim()) return "serper";
  if (env.SEARXNG_URL?.trim()) return "searxng";
  return "duckduckgo";
}

function normalizeDomain(domain?: string): string | undefined {
  if (!domain) return undefined;
  const cleaned = domain
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .trim();
  return cleaned || undefined;
}

function buildDomainQuery(query: string, domain?: string): string {
  if (!domain) return query;
  if (/\bsite:/i.test(query)) return query;
  return `${query} site:${domain}`;
}

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs = SEARCH_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ""))
    .replace(/\s+/g, " ")
    .trim();
}

function unwrapDuckDuckGoUrl(rawHref: string): string {
  const decoded = decodeHtmlEntities(rawHref).trim();
  if (!decoded) return "";
  try {
    const normalized = decoded.startsWith("//")
      ? `https:${decoded}`
      : decoded;
    const parsed = new URL(normalized, "https://html.duckduckgo.com");
    const uddg = parsed.searchParams.get("uddg");
    if (uddg) {
      return uddg;
    }
    return parsed.toString();
  } catch {
    return decoded;
  }
}

function parseDuckDuckGoHtml(html: string, maxResults: number): WebSearchItem[] {
  const items: WebSearchItem[] = [];
  const linkRe =
    /<a\b[^>]*class=["'][^"']*\bresult__a\b[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const altLinkRe =
    /<a\b[^>]*href=["']([^"']+)["'][^>]*class=["'][^"']*\bresult__a\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;

  const matches: Array<{ index: number; href: string; titleHtml: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html)) !== null) {
    if (m[1] !== undefined && m[2] !== undefined) {
      matches.push({ index: m.index, href: m[1], titleHtml: m[2] });
    }
  }
  if (matches.length === 0) {
    while ((m = altLinkRe.exec(html)) !== null) {
      if (m[1] !== undefined && m[2] !== undefined) {
        matches.push({ index: m.index, href: m[1], titleHtml: m[2] });
      }
    }
  }

  for (let i = 0; i < matches.length && items.length < maxResults; i++) {
    const cur = matches[i]!;
    const nextMatch = matches[i + 1];
    const nextIdx = nextMatch ? nextMatch.index : html.length;
    const slice = html.slice(cur.index, nextIdx);

    const snippetMatch =
      /<(?:a|div|span)\b[^>]*class=["'][^"']*\bresult__snippet\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|span)>/i.exec(
        slice,
      );

    const url = unwrapDuckDuckGoUrl(cur.href);
    const title = stripTags(cur.titleHtml);
    const snippet = snippetMatch?.[1] ? stripTags(snippetMatch[1]) : "";

    if (url && title) {
      items.push({ title, url, snippet });
    }
  }

  return items;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

async function searchTavily(
  query: string,
  maxResults: number,
  domain: string | undefined,
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch,
): Promise<WebSearchItem[]> {
  const apiKey = env.TAVILY_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("TAVILY_API_KEY is not set in apps/server/.env");
  }
  const body: Record<string, unknown> = {
    api_key: apiKey,
    query,
    max_results: maxResults,
    search_depth: "basic",
  };
  if (domain) body.include_domains = [domain];

  const res = await fetchWithTimeout(fetchFn, "https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`Tavily search failed with HTTP ${res.status}`);
  }
  const json = asRecord(await res.json());
  const raw = Array.isArray(json.results) ? json.results : [];
  return raw
    .slice(0, maxResults)
    .map((entry) => {
      const r = asRecord(entry);
      return {
        title: asString(r.title),
        url: asString(r.url),
        snippet: asString(r.content),
      };
    })
    .filter((item) => item.title && item.url);
}

async function searchBocha(
  query: string,
  maxResults: number,
  domain: string | undefined,
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch,
): Promise<WebSearchItem[]> {
  const apiKey = env.BOCHA_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("BOCHA_API_KEY is not set in apps/server/.env");
  }
  const res = await fetchWithTimeout(
    fetchFn,
    "https://api.bochaai.com/v1/web-search",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query: buildDomainQuery(query, domain),
        count: maxResults,
        summary: true,
      }),
    },
  );
  if (!res.ok) {
    throw new Error(`Bocha search failed with HTTP ${res.status}`);
  }
  const json = asRecord(await res.json());
  const data = asRecord(json.data);
  const webPages = asRecord(data.webPages);
  const raw = Array.isArray(webPages.value) ? webPages.value : [];
  return raw
    .slice(0, maxResults)
    .map((entry) => {
      const r = asRecord(entry);
      return {
        title: asString(r.name),
        url: asString(r.url),
        snippet: asString(r.summary) || asString(r.snippet),
      };
    })
    .filter((item) => item.title && item.url);
}

async function searchBrave(
  query: string,
  maxResults: number,
  domain: string | undefined,
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch,
): Promise<WebSearchItem[]> {
  const apiKey = env.BRAVE_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("BRAVE_API_KEY is not set in apps/server/.env");
  }
  const url = new URL("https://api.search.brave.com/res/v1/web/search");
  url.searchParams.set("q", buildDomainQuery(query, domain));
  url.searchParams.set("count", String(maxResults));

  const res = await fetchWithTimeout(fetchFn, url.toString(), {
    method: "GET",
    headers: {
      Accept: "application/json",
      "X-Subscription-Token": apiKey,
    },
  });
  if (!res.ok) {
    throw new Error(`Brave search failed with HTTP ${res.status}`);
  }
  const json = asRecord(await res.json());
  const web = asRecord(json.web);
  const raw = Array.isArray(web.results) ? web.results : [];
  return raw
    .slice(0, maxResults)
    .map((entry) => {
      const r = asRecord(entry);
      return {
        title: asString(r.title),
        url: asString(r.url),
        snippet: asString(r.description),
      };
    })
    .filter((item) => item.title && item.url);
}

async function searchFirecrawl(
  query: string,
  maxResults: number,
  domain: string | undefined,
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch,
): Promise<WebSearchItem[]> {
  const apiKey = env.FIRECRAWL_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("FIRECRAWL_API_KEY is not set in apps/server/.env");
  }
  const res = await fetchWithTimeout(
    fetchFn,
    "https://api.firecrawl.dev/v1/search",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query: buildDomainQuery(query, domain),
        limit: maxResults,
      }),
    },
  );
  if (!res.ok) {
    throw new Error(`Firecrawl search failed with HTTP ${res.status}`);
  }
  const json = asRecord(await res.json());
  const raw = Array.isArray(json.data) ? json.data : [];
  return raw
    .slice(0, maxResults)
    .map((entry) => {
      const r = asRecord(entry);
      return {
        title: asString(r.title),
        url: asString(r.url),
        snippet: asString(r.description) || asString(r.markdown).slice(0, 300),
      };
    })
    .filter((item) => item.title && item.url);
}

async function searchSerper(
  query: string,
  maxResults: number,
  domain: string | undefined,
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch,
): Promise<WebSearchItem[]> {
  const apiKey = env.SERPER_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("SERPER_API_KEY is not set in apps/server/.env");
  }
  const res = await fetchWithTimeout(
    fetchFn,
    "https://google.serper.dev/search",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-KEY": apiKey,
      },
      body: JSON.stringify({
        q: buildDomainQuery(query, domain),
        num: maxResults,
      }),
    },
  );
  if (!res.ok) {
    throw new Error(`Serper search failed with HTTP ${res.status}`);
  }
  const json = asRecord(await res.json());
  const raw = Array.isArray(json.organic) ? json.organic : [];
  return raw
    .slice(0, maxResults)
    .map((entry) => {
      const r = asRecord(entry);
      return {
        title: asString(r.title),
        url: asString(r.link),
        snippet: asString(r.snippet),
      };
    })
    .filter((item) => item.title && item.url);
}

async function searchSearxng(
  query: string,
  maxResults: number,
  domain: string | undefined,
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch,
): Promise<WebSearchItem[]> {
  const baseUrl = env.SEARXNG_URL?.trim();
  if (!baseUrl) {
    throw new Error("SEARXNG_URL is not set in apps/server/.env");
  }
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/search`;
  const url = new URL(endpoint);
  url.searchParams.set("q", buildDomainQuery(query, domain));
  url.searchParams.set("format", "json");

  const res = await fetchWithTimeout(fetchFn, url.toString(), {
    method: "GET",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`SearXNG search failed with HTTP ${res.status}`);
  }
  const json = asRecord(await res.json());
  const raw = Array.isArray(json.results) ? json.results : [];
  return raw
    .slice(0, maxResults)
    .map((entry) => {
      const r = asRecord(entry);
      return {
        title: asString(r.title),
        url: asString(r.url),
        snippet: asString(r.content),
      };
    })
    .filter((item) => item.title && item.url);
}

async function searchDuckDuckGo(
  query: string,
  maxResults: number,
  domain: string | undefined,
  fetchFn: typeof fetch,
): Promise<WebSearchItem[]> {
  const effectiveQuery = buildDomainQuery(query, domain);
  const body = new URLSearchParams({ q: effectiveQuery }).toString();

  let res: Response;
  try {
    res = await fetchWithTimeout(fetchFn, "https://html.duckduckgo.com/html/", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "text/html",
        "User-Agent": DEFAULT_USER_AGENT,
      },
      body,
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(
      `DuckDuckGo search was unreachable or timed out (${reason}). ${DDG_CONFIG_HINT}`,
    );
  }

  if (!res.ok || res.status === 202) {
    throw new Error(
      `DuckDuckGo search returned HTTP ${res.status} (likely rate-limited or blocked). ${DDG_CONFIG_HINT}`,
    );
  }

  const html = await res.text();
  if (/anomaly-modal|botnet|captcha|bots use duckduckgo/i.test(html)) {
    throw new Error(
      `DuckDuckGo returned a bot/rate-limit challenge. ${DDG_CONFIG_HINT}`,
    );
  }

  const items = parseDuckDuckGoHtml(html, maxResults);
  if (items.length === 0) {
    throw new Error(
      `DuckDuckGo returned zero parseable results (unreachable, rate-limited, or no matches). ${DDG_CONFIG_HINT}`,
    );
  }
  return items;
}

export async function searchWeb(
  params: WebSearchParams,
  options?: WebSearchOptions,
): Promise<WebSearchResult> {
  const query = params.query?.trim();
  if (!query) {
    throw new Error("web_search requires a non-empty query");
  }

  const maxResults = Math.min(
    MAX_MAX_RESULTS,
    Math.max(MIN_MAX_RESULTS, Math.floor(params.maxResults ?? DEFAULT_MAX_RESULTS)),
  );
  const env = options?.env ?? process.env;
  const fetchFn = options?.fetchImpl ?? fetch;
  const provider = params.provider ?? detectWebSearchProvider(env);
  const domain = normalizeDomain(params.domain);

  let results: WebSearchItem[];
  switch (provider) {
    case "tavily":
      results = await searchTavily(query, maxResults, domain, env, fetchFn);
      break;
    case "bocha":
      results = await searchBocha(query, maxResults, domain, env, fetchFn);
      break;
    case "brave":
      results = await searchBrave(query, maxResults, domain, env, fetchFn);
      break;
    case "firecrawl":
      results = await searchFirecrawl(query, maxResults, domain, env, fetchFn);
      break;
    case "serper":
      results = await searchSerper(query, maxResults, domain, env, fetchFn);
      break;
    case "searxng":
      results = await searchSearxng(query, maxResults, domain, env, fetchFn);
      break;
    case "duckduckgo":
      results = await searchDuckDuckGo(query, maxResults, domain, fetchFn);
      break;
  }

  return {
    provider,
    query,
    results,
  };
}

const WebSearchParamsSchema = Type.Object({
  query: Type.String({
    description: "Search query string.",
  }),
  maxResults: Type.Optional(
    Type.Integer({
      minimum: MIN_MAX_RESULTS,
      maximum: MAX_MAX_RESULTS,
      description: `Maximum number of results to return (default: ${DEFAULT_MAX_RESULTS}, range: ${MIN_MAX_RESULTS}..${MAX_MAX_RESULTS}).`,
    }),
  ),
  domain: Type.Optional(
    Type.String({
      description:
        "Optional domain filter to restrict search results (e.g. 'react.dev' or 'developer.mozilla.org').",
    }),
  ),
  provider: Type.Optional(
    Type.Union(
      [
        Type.Literal("tavily"),
        Type.Literal("bocha"),
        Type.Literal("brave"),
        Type.Literal("firecrawl"),
        Type.Literal("serper"),
        Type.Literal("searxng"),
        Type.Literal("duckduckgo"),
      ],
      {
        description:
          "Optional search provider override (defaults to auto-detecting configured provider or duckduckgo fallback).",
      },
    ),
  ),
});

export function createWebSearchTool(options?: WebSearchOptions) {
  return defineTool({
    name: "web_search",
    label: "Web Search",
    description:
      "Search the web using the configured search provider (Tavily, Bocha, Brave, Firecrawl, Serper, SearXNG, or zero-key DuckDuckGo fallback) and return ranked titles, URLs, and snippets.",
    promptSnippet:
      "Search the web for documentation, APIs, error messages, or current information across pluggable search providers",
    promptGuidelines: [
      "Use web_search to discover relevant documentation, issues, or references, then call web_fetch on the most promising URLs to read full page content",
    ],
    executionMode: "parallel",
    parameters: WebSearchParamsSchema,
    async execute(_toolCallId, params) {
      const result = await searchWeb(params, options);
      const lines = [
        `Web search results (${result.provider}) for "${result.query}":`,
        "",
      ];
      if (result.results.length === 0) {
        lines.push("No results found.");
      } else {
        result.results.forEach((item, idx) => {
          lines.push(`${idx + 1}. **${item.title}**`);
          lines.push(`   ${item.url}`);
          if (item.snippet) {
            lines.push(`   ${item.snippet}`);
          }
        });
      }

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        details: {
          provider: result.provider,
          query: result.query,
          count: result.results.length,
        },
      };
    },
  });
}
