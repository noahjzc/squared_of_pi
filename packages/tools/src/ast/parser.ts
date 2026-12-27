import { createRequire } from "node:module";
import path from "node:path";
import Parser from "web-tree-sitter";

export type SupportedLanguage =
  | "typescript"
  | "tsx"
  | "javascript"
  | "python"
  | "kotlin"
  | "java"
  | "go"
  | "rust";

const EXTENSION_TO_LANGUAGE: Record<string, SupportedLanguage> = {
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "tsx",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".py": "python",
  ".kt": "kotlin",
  ".kts": "kotlin",
  ".java": "java",
  ".go": "go",
  ".rs": "rust",
};

let initPromise: Promise<void> | null = null;
const languageCache = new Map<SupportedLanguage, Promise<Parser.Language>>();

function resolveWasmDir(): string {
  const req = createRequire(import.meta.url);
  const pkgJsonPath = req.resolve("tree-sitter-wasms/package.json");
  return path.join(path.dirname(pkgJsonPath), "out");
}

async function ensureParserInitialized(): Promise<void> {
  if (!initPromise) {
    initPromise = Parser.init();
  }
  await initPromise;
}

export function detectLanguage(filePath: string): SupportedLanguage | null {
  const ext = path.extname(filePath).toLowerCase();
  return EXTENSION_TO_LANGUAGE[ext] ?? null;
}

export async function loadLanguage(
  language: SupportedLanguage,
): Promise<Parser.Language> {
  await ensureParserInitialized();

  let cached = languageCache.get(language);
  if (!cached) {
    const wasmPath = path.join(resolveWasmDir(), `tree-sitter-${language}.wasm`);
    cached = Parser.Language.load(wasmPath);
    languageCache.set(language, cached);
  }
  return cached;
}

export interface ParsedFile {
  language: SupportedLanguage;
  tree: Parser.Tree;
  dispose: () => void;
}

/**
 * Parses `source` for `filePath` using the corresponding WASM Tree-sitter grammar.
 * Caller must invoke `parsed.dispose()` (or use `withParsedFile`) to free WASM memory.
 */
export async function parseFile(
  filePath: string,
  source: string,
): Promise<ParsedFile | null> {
  const language = detectLanguage(filePath);
  if (!language) return null;

  const grammar = await loadLanguage(language);
  const parser = new Parser();
  parser.setLanguage(grammar);

  const tree = parser.parse(source);
  parser.delete();

  let disposed = false;
  return {
    language,
    tree,
    dispose: () => {
      if (!disposed) {
        disposed = true;
        tree.delete();
      }
    },
  };
}

/**
 * Parses a file, passes `{ language, tree }` to `fn`, and guarantees WASM cleanup.
 */
export async function withParsedFile<T>(
  filePath: string,
  source: string,
  fn: (parsed: ParsedFile) => T,
): Promise<T | null> {
  const parsed = await parseFile(filePath, source);
  if (!parsed) return null;
  try {
    return fn(parsed);
  } finally {
    parsed.dispose();
  }
}
