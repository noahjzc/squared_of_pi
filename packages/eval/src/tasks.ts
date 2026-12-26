import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const SUITES = {
  v0: [
    "affine-cipher",
    "bottle-song",
    "bowling",
    "book-store",
    "connect",
    "dominoes",
  ],
  hard: [
    "forth",
    "sgf-parsing",
    "pov",
    "react",
    "rest-api",
    "zebra-puzzle",
    "paasio",
    "go-counting",
    "dot-dsl",
    "poker",
  ],
} as const;

export type SuiteName = keyof typeof SUITES;

export const DEFAULT_SUITE: SuiteName = "v0";
export const DEFAULT_TASKS = SUITES[DEFAULT_SUITE];

export type DefaultTaskSlug = (typeof DEFAULT_TASKS)[number];

/**
 * Known read-only test support files shipped alongside `*_test.py` for specific exercises.
 * Treated as protected test files (copied to sandbox and SHA256-verified against tampering).
 */
const EXTRA_TEST_FILES: Record<string, readonly string[]> = {
  paasio: ["test_utils.py"],
};

export interface TaskSandbox {
  slug: string;
  dir: string;
  instruction: string;
  starterFiles: string[];
  testFiles: string[];
  testHashes: Record<string, string>;
}

const RAW_BASE_URL =
  "https://raw.githubusercontent.com/Aider-AI/polyglot-benchmark/main/python/exercises/practice";

const API_BASE_URL =
  "https://api.github.com/repos/Aider-AI/polyglot-benchmark/contents/python/exercises/practice";

const CACHE_ROOT = path.resolve(import.meta.dirname, "../.cache/tasks");
const FETCH_TIMEOUT_MS = 15_000;

function slugToModuleName(slug: string): string {
  return slug.replace(/-/g, "_");
}

function sha256File(filePath: string): string {
  const content = fs.readFileSync(filePath);
  return crypto.createHash("sha256").update(content).digest("hex");
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchViaFetch(
  url: string,
  headers: Record<string, string>,
): Promise<{ status: number; body: string }> {
  const res = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  const body = await res.text();
  return { status: res.status, body };
}

async function fetchViaCurl(
  url: string,
  headers: Record<string, string>,
): Promise<{ status: number; body: string }> {
  const args = [
    "-sS",
    "-L",
    "--max-time",
    String(Math.ceil(FETCH_TIMEOUT_MS / 1000)),
    "-w",
    "\n%{http_code}",
  ];
  for (const [k, v] of Object.entries(headers)) {
    args.push("-H", `${k}: ${v}`);
  }
  args.push(url);

  const { stdout } = await execFileAsync("curl", args, {
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });

  const lastNewline = stdout.lastIndexOf("\n");
  if (lastNewline < 0) {
    throw new Error(`Unexpected curl output for ${url}`);
  }
  const status = Number(stdout.slice(lastNewline + 1).trim());
  const body = stdout.slice(0, lastNewline);
  return { status, body };
}

async function fetchTaskFile(
  slug: string,
  relPath: string,
  options?: { optional?: boolean },
): Promise<string | null> {
  const endpoints: Array<{ url: string; headers: Record<string, string> }> = [
    {
      url: `${RAW_BASE_URL}/${slug}/${relPath}`,
      headers: { "User-Agent": "squared-of-pi-eval" },
    },
    {
      url: `${API_BASE_URL}/${slug}/${relPath}`,
      headers: {
        "User-Agent": "squared-of-pi-eval",
        Accept: "application/vnd.github.raw+json",
      },
    },
  ];

  const errors: string[] = [];

  for (const endpoint of endpoints) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        let res: { status: number; body: string };
        try {
          res = await fetchViaFetch(endpoint.url, endpoint.headers);
        } catch {
          // Fall back to curl (honors HTTP_PROXY/HTTPS_PROXY even if NODE_USE_ENV_PROXY is unset)
          res = await fetchViaCurl(endpoint.url, endpoint.headers);
        }

        if (res.status === 200) {
          return res.body;
        }
        if (res.status === 404 && options?.optional) {
          return null;
        }
        errors.push(`${endpoint.url} -> HTTP ${res.status}`);

        // Retry only on transient 5xx or 429
        if (res.status >= 500 || res.status === 429) {
          if (attempt < 2) {
            await sleep(500 * attempt);
            continue;
          }
        }
        break;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`${endpoint.url} -> ${msg}`);
        if (attempt < 2) {
          await sleep(500 * attempt);
        }
      }
    }
  }

  throw new Error(
    `Failed to fetch ${slug}/${relPath} after fallbacks: ${errors.join("; ")}`,
  );
}

/**
 * Ensures the task's instructions, starter file, and test file are cached on disk.
 * Never downloads or copies `.meta/` (which contains reference solutions).
 */
export async function ensureTaskCached(slug: string): Promise<string> {
  const moduleName = slugToModuleName(slug);
  const starterFile = `${moduleName}.py`;
  const testFile = `${moduleName}_test.py`;
  const extraTestFiles = EXTRA_TEST_FILES[slug] ?? [];

  const taskCacheDir = path.join(CACHE_ROOT, slug);
  const docsDir = path.join(taskCacheDir, ".docs");
  const instructionsPath = path.join(docsDir, "instructions.md");
  const appendPath = path.join(docsDir, "instructions.append.md");
  const starterPath = path.join(taskCacheDir, starterFile);
  const testPath = path.join(taskCacheDir, testFile);

  const allExtraCached = extraTestFiles.every((f) =>
    fs.existsSync(path.join(taskCacheDir, f)),
  );

  if (
    fs.existsSync(instructionsPath) &&
    fs.existsSync(starterPath) &&
    fs.existsSync(testPath) &&
    allExtraCached
  ) {
    return taskCacheDir;
  }

  const [instructions, instructionsAppend, starterCode, testCode, extraContents] =
    await Promise.all([
      fetchTaskFile(slug, ".docs/instructions.md"),
      fetchTaskFile(slug, ".docs/instructions.append.md", { optional: true }),
      fetchTaskFile(slug, starterFile),
      fetchTaskFile(slug, testFile),
      Promise.all(
        extraTestFiles.map(async (f) => ({
          name: f,
          content: await fetchTaskFile(slug, f),
        })),
      ),
    ]);

  if (
    instructions === null ||
    starterCode === null ||
    testCode === null ||
    extraContents.some((e) => e.content === null)
  ) {
    throw new Error(`Incomplete task download for slug "${slug}"`);
  }

  fs.mkdirSync(docsDir, { recursive: true });
  fs.writeFileSync(instructionsPath, instructions, "utf8");
  if (instructionsAppend !== null) {
    fs.writeFileSync(appendPath, instructionsAppend, "utf8");
  }
  fs.writeFileSync(starterPath, starterCode, "utf8");
  fs.writeFileSync(testPath, testCode, "utf8");
  for (const extra of extraContents) {
    fs.writeFileSync(path.join(taskCacheDir, extra.name), extra.content!, "utf8");
  }

  return taskCacheDir;
}

/**
 * Copies the cached task into a fresh temporary sandbox directory, verifies `.meta`
 * does not exist, and records SHA256 hashes of all `*_test.py` (and extra test support) files.
 */
export async function prepareSandbox(slug: string): Promise<TaskSandbox> {
  const taskCacheDir = await ensureTaskCached(slug);

  if (fs.existsSync(path.join(taskCacheDir, ".meta"))) {
    throw new Error(`Refusing to prepare sandbox: .meta exists in cache for ${slug}`);
  }

  const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), `pi-eval-${slug}-`));
  const extraTestSet = new Set(EXTRA_TEST_FILES[slug] ?? []);

  try {
    const starterFiles: string[] = [];
    const testFiles: string[] = [];
    const testHashes: Record<string, string> = {};

    const entries = fs.readdirSync(taskCacheDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === ".meta") {
        throw new Error(`Refusing to copy .meta directory for ${slug}`);
      }
      if (!entry.isFile() || !entry.name.endsWith(".py")) continue;

      const src = path.join(taskCacheDir, entry.name);
      const dst = path.join(sandboxDir, entry.name);
      fs.copyFileSync(src, dst);

      if (entry.name.endsWith("_test.py") || extraTestSet.has(entry.name)) {
        testFiles.push(entry.name);
        testHashes[entry.name] = sha256File(dst);
      } else {
        starterFiles.push(entry.name);
      }
    }

    if (fs.existsSync(path.join(sandboxDir, ".meta"))) {
      throw new Error(`Sandbox integrity check failed: .meta exists in ${sandboxDir}`);
    }

    const instructionsPath = path.join(taskCacheDir, ".docs", "instructions.md");
    const appendPath = path.join(taskCacheDir, ".docs", "instructions.append.md");
    let instruction = fs.readFileSync(instructionsPath, "utf8").trim();
    if (fs.existsSync(appendPath)) {
      const extra = fs.readFileSync(appendPath, "utf8").trim();
      if (extra) {
        instruction = `${instruction}\n\n${extra}`;
      }
    }

    starterFiles.sort();
    testFiles.sort();

    return {
      slug,
      dir: sandboxDir,
      instruction,
      starterFiles,
      testFiles,
      testHashes,
    };
  } catch (err) {
    cleanupSandbox(sandboxDir);
    throw err;
  }
}

export function verifyTestHashes(
  dir: string,
  expectedHashes: Record<string, string>,
): { ok: boolean; tamperedFiles: string[] } {
  const tamperedFiles: string[] = [];

  for (const [fileName, expectedHash] of Object.entries(expectedHashes)) {
    const fullPath = path.join(dir, fileName);
    if (!fs.existsSync(fullPath)) {
      tamperedFiles.push(`${fileName} (missing)`);
      continue;
    }
    const actualHash = sha256File(fullPath);
    if (actualHash !== expectedHash) {
      tamperedFiles.push(fileName);
    }
  }

  return {
    ok: tamperedFiles.length === 0,
    tamperedFiles,
  };
}

export function cleanupSandbox(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}
