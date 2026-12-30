import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  detectWebSearchProvider,
  fetchWebPage,
  htmlToMarkdown,
  searchWeb,
} from "../src/index.js";

describe("htmlToMarkdown", () => {
  it("prioritizes <main>/<article>, strips nested noise tags, and preserves headings/code/links/lists/tables/entities", () => {
    const html = `<!doctype html>
<html>
  <head>
    <title>Docs &amp; Guide &#8212; Example</title>
    <meta name="description" content="Fast &quot;zero-dep&quot; guide &copy; 2026" />
    <style>.nav { color: red; }</style>
    <script>const x = "<main>fake</main>"; console.log(x);</script>
  </head>
  <body>
    <header>
      <nav>
        <div><a href="/home">Top Nav Link</a></div>
      </nav>
    </header>
    <aside><p>Sidebar promo</p></aside>
    <main>
      <h1>Getting Started</h1>
      <p>Use <code>pnpm install</code> &amp; visit <a href="/docs/api">API Docs</a> or <a href="javascript:alert(1)">Ignore JS</a> or <a href="#sec">Anchor</a>.</p>
      <h2>Code Sample</h2>
      <pre><code class="language-ts">const a = 1;
const b = a &lt; 2 ? "ok" : "no";
</code></pre>
      <blockquote><p>Important note &hellip; stay minimal.</p></blockquote>
      <ul>
        <li>First item
          <ol>
            <li>Nested one</li>
            <li>Nested two</li>
          </ol>
        </li>
        <li>Second item</li>
      </ul>
      <table>
        <thead><tr><th>Tool</th><th>Role</th></tr></thead>
        <tbody><tr><td>web_fetch</td><td>Read URLs &amp; docs</td></tr></tbody>
      </table>
      <p>Extra paragraph to ensure main content exceeds two hundred characters so main priority is exercised cleanly without falling back to body.</p>
    </main>
    <footer><p>Copyright Footer</p></footer>
  </body>
</html>`;

    const res = htmlToMarkdown(html, "https://example.com/guide/intro");
    assert.equal(res.title, "Docs & Guide \u2014 Example");
    assert.equal(res.description, 'Fast "zero-dep" guide \u00a9 2026');
    assert.equal(res.isLikelySpaShell, false);

    // Noise stripped
    assert.doesNotMatch(res.markdown, /Top Nav Link/);
    assert.doesNotMatch(res.markdown, /Sidebar promo/);
    assert.doesNotMatch(res.markdown, /Copyright Footer/);
    assert.doesNotMatch(res.markdown, /console\.log/);
    assert.doesNotMatch(res.markdown, /\.nav/);

    // Structure preserved
    assert.match(res.markdown, /# Getting Started/);
    assert.match(res.markdown, /`pnpm install`/);
    assert.match(res.markdown, /\[API Docs\]\(https:\/\/example\.com\/docs\/api\)/);
    assert.match(res.markdown, /Ignore JS/);
    assert.doesNotMatch(res.markdown, /javascript:/);
    assert.match(res.markdown, /```ts\nconst a = 1;\nconst b = a < 2 \? "ok" : "no";\n```/);
    assert.match(res.markdown, /> Important note \u2026 stay minimal\./);
    assert.match(res.markdown, /- First item/);
    assert.match(res.markdown, /  1\. Nested one/);
    assert.match(res.markdown, /  2\. Nested two/);
    assert.match(res.markdown, /\| Tool \| Role \|/);
    assert.match(res.markdown, /\| web_fetch \| Read URLs & docs \|/);
  });

  it("detects likely JS-rendered SPA shells", () => {
    const spaHtml = `<!doctype html>
<html>
  <head><title>App</title></head>
  <body>
    <div id="root"></div>
    <script src="/a.js"></script>
    <script src="/b.js"></script>
    <script src="/c.js"></script>
  </body>
</html>`;
    const res = htmlToMarkdown(spaHtml, "https://spa.example.com/");
    assert.equal(res.isLikelySpaShell, true);
  });
});

describe("fetchWebPage", () => {
  it("rejects non-http(s) protocols", async () => {
    await assert.rejects(
      () => fetchWebPage({ url: "file:///etc/passwd" }),
      /Only http: and https: URLs are allowed/,
    );
    await assert.rejects(
      () => fetchWebPage({ url: "javascript:alert(1)" }),
      /Only http: and https: URLs are allowed/,
    );
  });

  it("returns clean metadata notice for binary responses (application/pdf)", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), {
        status: 200,
        headers: {
          "content-type": "application/pdf",
          "content-length": "4096",
        },
      });

    const res = await fetchWebPage(
      { url: "https://example.com/spec.pdf" },
      { fetchImpl: mockFetch },
    );
    assert.equal(res.status, 200);
    assert.match(res.content, /Binary content detected \(application\/pdf\)/);
    assert.match(res.content, /4096 bytes/);
  });

  it("pretty-prints JSON and passes through text/markdown directly with offset/maxChars pagination", async () => {
    const jsonFetch: typeof fetch = async () =>
      new Response('{"a":1,"b":[2,3]}', {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    const jsonRes = await fetchWebPage(
      { url: "https://api.example.com/data" },
      { fetchImpl: jsonFetch },
    );
    assert.equal(jsonRes.content, '{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}');

    const longMd = `# Doc\n\n${"x".repeat(1200)}`;
    const mdFetch: typeof fetch = async () =>
      new Response(longMd, {
        status: 200,
        headers: { "content-type": "text/markdown" },
      });

    const page1 = await fetchWebPage(
      { url: "https://example.com/doc.md", maxChars: 500, offset: 0 },
      { fetchImpl: mdFetch },
    );
    assert.equal(page1.truncated, true);
    assert.equal(page1.content.length, 500);
    assert.equal(page1.nextOffset, 500);

    const page2 = await fetchWebPage(
      { url: "https://example.com/doc.md", maxChars: 500, offset: 500 },
      { fetchImpl: mdFetch },
    );
    assert.equal(page2.offset, 500);
    assert.equal(page2.truncated, true);
    assert.equal(page2.nextOffset, 1000);
  });

  it("throws clear error on HTTP 404", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response("Not Found", { status: 404, statusText: "Not Found" });

    await assert.rejects(
      () =>
        fetchWebPage(
          { url: "https://example.com/missing" },
          { fetchImpl: mockFetch },
        ),
      /HTTP 404 Not Found/,
    );
  });
});

describe("detectWebSearchProvider", () => {
  it("follows auto-priority order, honors explicit WEB_SEARCH_PROVIDER, and falls back to duckduckgo", () => {
    assert.equal(detectWebSearchProvider({}), "duckduckgo");
    assert.equal(
      detectWebSearchProvider({ SEARXNG_URL: "http://localhost:8080" }),
      "searxng",
    );
    assert.equal(
      detectWebSearchProvider({
        SERPER_API_KEY: "k",
        SEARXNG_URL: "http://localhost:8080",
      }),
      "serper",
    );
    assert.equal(
      detectWebSearchProvider({
        FIRECRAWL_API_KEY: "k",
        SERPER_API_KEY: "k",
      }),
      "firecrawl",
    );
    assert.equal(
      detectWebSearchProvider({
        BRAVE_API_KEY: "k",
        FIRECRAWL_API_KEY: "k",
      }),
      "brave",
    );
    assert.equal(
      detectWebSearchProvider({
        BOCHA_API_KEY: "k",
        BRAVE_API_KEY: "k",
      }),
      "bocha",
    );
    assert.equal(
      detectWebSearchProvider({
        TAVILY_API_KEY: "k",
        BOCHA_API_KEY: "k",
      }),
      "tavily",
    );
    assert.equal(
      detectWebSearchProvider({
        WEB_SEARCH_PROVIDER: "bocha",
        TAVILY_API_KEY: "k",
        BOCHA_API_KEY: "k",
      }),
      "bocha",
    );
    assert.equal(
      detectWebSearchProvider({
        WEB_SEARCH_PROVIDER: "auto",
        BRAVE_API_KEY: "k",
      }),
      "brave",
    );
  });
});

describe("searchWeb multi-provider adapters", () => {
  it("supports Tavily with native include_domains", async () => {
    let capturedBody = "";
    const mockFetch: typeof fetch = async (_input, init) => {
      capturedBody = String(init?.body ?? "");
      return new Response(
        JSON.stringify({
          results: [
            { title: "React Hooks", url: "https://react.dev/hooks", content: "Hooks guide" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const res = await searchWeb(
      { query: "useEffect", domain: "react.dev", maxResults: 3 },
      { env: { TAVILY_API_KEY: "tvly-test" }, fetchImpl: mockFetch },
    );
    assert.equal(res.provider, "tavily");
    assert.equal(res.results.length, 1);
    assert.equal(res.results[0]?.url, "https://react.dev/hooks");
    assert.match(capturedBody, /"include_domains":\["react\.dev"\]/);
  });

  it("supports Bocha, Brave, Firecrawl, Serper, and SearXNG adapters", async () => {
    // Bocha
    const bochaRes = await searchWeb(
      { query: "vite build", provider: "bocha" },
      {
        env: { BOCHA_API_KEY: "bocha-test" },
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              data: {
                webPages: {
                  value: [
                    { name: "Vite", url: "https://vite.dev", summary: "Fast bundler" },
                  ],
                },
              },
            }),
            { status: 200 },
          ),
      },
    );
    assert.equal(bochaRes.provider, "bocha");
    assert.equal(bochaRes.results[0]?.title, "Vite");
    assert.equal(bochaRes.results[0]?.snippet, "Fast bundler");

    // Brave
    const braveRes = await searchWeb(
      { query: "ts", domain: "typescriptlang.org", provider: "brave" },
      {
        env: { BRAVE_API_KEY: "brave-test" },
        fetchImpl: async (input) => {
          assert.match(String(input), /site%3Atypescriptlang\.org/);
          return new Response(
            JSON.stringify({
              web: {
                results: [
                  { title: "TS Docs", url: "https://typescriptlang.org/docs", description: "TypeScript docs" },
                ],
              },
            }),
            { status: 200 },
          );
        },
      },
    );
    assert.equal(braveRes.provider, "brave");
    assert.equal(braveRes.results[0]?.snippet, "TypeScript docs");

    // Firecrawl
    const fcRes = await searchWeb(
      { query: "pi", provider: "firecrawl" },
      {
        env: { FIRECRAWL_API_KEY: "fc-test" },
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              data: [
                { title: "Firecrawl Item", url: "https://firecrawl.dev", markdown: "Scraped content" },
              ],
            }),
            { status: 200 },
          ),
      },
    );
    assert.equal(fcRes.provider, "firecrawl");
    assert.equal(fcRes.results[0]?.snippet, "Scraped content");

    // Serper
    const serperRes = await searchWeb(
      { query: "node", provider: "serper" },
      {
        env: { SERPER_API_KEY: "serper-test" },
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              organic: [
                { title: "Node.js", link: "https://nodejs.org", snippet: "JS runtime" },
              ],
            }),
            { status: 200 },
          ),
      },
    );
    assert.equal(serperRes.provider, "serper");
    assert.equal(serperRes.results[0]?.url, "https://nodejs.org");

    // SearXNG
    const searxRes = await searchWeb(
      { query: "rust", provider: "searxng" },
      {
        env: { SEARXNG_URL: "http://localhost:8080/" },
        fetchImpl: async (input) => {
          assert.match(String(input), /^http:\/\/localhost:8080\/search\?/);
          return new Response(
            JSON.stringify({
              results: [
                { title: "Rust Lang", url: "https://rust-lang.org", content: "Systems language" },
              ],
            }),
            { status: 200 },
          );
        },
      },
    );
    assert.equal(searxRes.provider, "searxng");
    assert.equal(searxRes.results[0]?.snippet, "Systems language");
  });

  it("parses DuckDuckGo HTML including uddg redirect unwrap and gives actionable guidance on challenge/timeout", async () => {
    const ddgHtml = `
      <div class="result">
        <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Freact.dev%2Flearn&amp;rut=123">Learn <b>React</b></a>
        <a class="result__snippet">Official React documentation &amp; tutorial.</a>
      </div>
    `;
    const okRes = await searchWeb(
      { query: "react" },
      {
        env: {},
        fetchImpl: async () =>
          new Response(ddgHtml, {
            status: 200,
            headers: { "content-type": "text/html" },
          }),
      },
    );
    assert.equal(okRes.provider, "duckduckgo");
    assert.equal(okRes.results.length, 1);
    assert.equal(okRes.results[0]?.title, "Learn React");
    assert.equal(okRes.results[0]?.url, "https://react.dev/learn");
    assert.equal(okRes.results[0]?.snippet, "Official React documentation & tutorial.");

    // Bot challenge guidance
    await assert.rejects(
      () =>
        searchWeb(
          { query: "react" },
          {
            env: {},
            fetchImpl: async () =>
              new Response('<div class="anomaly-modal">Unfortunately, bots use DuckDuckGo too.</div>', {
                status: 200,
              }),
          },
        ),
      /BOCHA_API_KEY.*TAVILY_API_KEY/,
    );

    // Network/timeout guidance
    await assert.rejects(
      () =>
        searchWeb(
          { query: "react" },
          {
            env: {},
            fetchImpl: async () => {
              throw new Error("The operation was aborted");
            },
          },
        ),
      /unreachable or timed out.*apps\/server\/\.env/,
    );
  });
});
