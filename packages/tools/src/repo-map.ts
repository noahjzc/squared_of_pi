import fs from "node:fs";
import path from "node:path";
import ignore, { type Ignore } from "ignore";
import { detectLanguage } from "./ast/parser.js";
import { type CodeSymbol, extractSymbols } from "./ast/symbols.js";

export interface RepoMapOptions {
  /** Subdirectory or file path relative to `cwd` (default: "."). */
  path?: string;
  /** Maximum number of source files to include (default: 40, cap: 100). */
  maxFiles?: number;
  /** Maximum directory traversal depth (default: 4, cap: 10). */
  depth?: number;
  /** Maximum output character budget (default: 12000). */
  maxChars?: number;
}

export interface RepoMapResult {
  root: string;
  filesScanned: number;
  filesShown: number;
  truncated: boolean;
  text: string;
}

const DEFAULT_MAX_FILES = 40;
const HARD_MAX_FILES = 100;
const DEFAULT_DEPTH = 4;
const HARD_MAX_DEPTH = 10;
const DEFAULT_MAX_CHARS = 12_000;
const MAX_FILE_BYTES = 512 * 1024; // skip huge generated files (>512 KB)

const ALWAYS_IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".gradle",
  "target",
  ".pi-sessions",
  ".cache",
  "jobs",
  "coverage",
  ".next",
  ".turbo",
  "__pycache__",
  ".venv",
  "venv",
]);

const ALWAYS_IGNORED_FILES = new Set([
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "Cargo.lock",
  "poetry.lock",
  "composer.lock",
  "Gemfile.lock",
]);

function toPosix(relPath: string): string {
  return relPath.split(path.sep).join("/");
}

function isWithinRoot(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function resolveSafeTarget(cwd: string, requestedPath?: string): {
  resolvedCwd: string;
  targetPath: string;
  displayRoot: string;
} {
  const resolvedCwd = fs.realpathSync(path.resolve(cwd));
  const rawRel = requestedPath?.trim() || ".";

  if (path.isAbsolute(rawRel)) {
    throw new Error(`Path must be relative to workspace root: "${rawRel}"`);
  }

  const candidate = path.resolve(resolvedCwd, rawRel);
  if (!isWithinRoot(resolvedCwd, candidate)) {
    throw new Error(`Path escapes workspace root: "${rawRel}"`);
  }

  if (!fs.existsSync(candidate)) {
    throw new Error(`Path does not exist: "${rawRel}"`);
  }

  const realTarget = fs.realpathSync(candidate);
  if (!isWithinRoot(resolvedCwd, realTarget)) {
    throw new Error(`Path symlink escapes workspace root: "${rawRel}"`);
  }

  const relFromCwd = toPosix(path.relative(resolvedCwd, realTarget));
  return {
    resolvedCwd,
    targetPath: realTarget,
    displayRoot: relFromCwd || ".",
  };
}

function loadGitignore(cwd: string): Ignore {
  const ig = ignore();
  const gitignorePath = path.join(cwd, ".gitignore");
  if (fs.existsSync(gitignorePath)) {
    try {
      ig.add(fs.readFileSync(gitignorePath, "utf8"));
    } catch {
      // Ignore unreadable .gitignore
    }
  }
  return ig;
}

function collectSourceFiles(
  resolvedCwd: string,
  targetPath: string,
  ig: Ignore,
  maxDepth: number,
): string[] {
  const stat = fs.statSync(targetPath);
  if (stat.isFile()) {
    return detectLanguage(targetPath) ? [targetPath] : [];
  }

  const files: string[] = [];

  function walk(dir: string, currentDepth: number): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;

      const fullPath = path.join(dir, entry.name);
      const relFromCwd = toPosix(path.relative(resolvedCwd, fullPath));

      if (entry.isDirectory()) {
        if (ALWAYS_IGNORED_DIRS.has(entry.name)) continue;
        if (relFromCwd && ig.ignores(`${relFromCwd}/`)) continue;
        if (currentDepth < maxDepth) {
          walk(fullPath, currentDepth + 1);
        }
        continue;
      }

      if (!entry.isFile()) continue;
      if (ALWAYS_IGNORED_FILES.has(entry.name)) continue;
      if (relFromCwd && ig.ignores(relFromCwd)) continue;
      if (!detectLanguage(entry.name)) continue;

      try {
        const fstat = fs.statSync(fullPath);
        if (fstat.size > MAX_FILE_BYTES) continue;
      } catch {
        continue;
      }

      files.push(fullPath);
    }
  }

  walk(targetPath, 0);
  return files;
}

function formatSymbols(symbols: CodeSymbol[], indent = "  "): string[] {
  const lines: string[] = [];
  for (const sym of symbols) {
    lines.push(`${indent}L${sym.startLine}: ${sym.signature}`);
    if (sym.children && sym.children.length > 0) {
      lines.push(...formatSymbols(sym.children, `${indent}  `));
    }
  }
  return lines;
}

export async function generateRepoMap(
  cwd: string,
  options: RepoMapOptions = {},
): Promise<RepoMapResult> {
  const { resolvedCwd, targetPath, displayRoot } = resolveSafeTarget(
    cwd,
    options.path,
  );

  const maxFiles = Math.max(
    1,
    Math.min(options.maxFiles ?? DEFAULT_MAX_FILES, HARD_MAX_FILES),
  );
  const depth = Math.max(
    1,
    Math.min(options.depth ?? DEFAULT_DEPTH, HARD_MAX_DEPTH),
  );
  const maxChars = Math.max(500, options.maxChars ?? DEFAULT_MAX_CHARS);

  const ig = loadGitignore(resolvedCwd);
  const allFiles = collectSourceFiles(resolvedCwd, targetPath, ig, depth);
  const filesScanned = allFiles.length;

  const sections: string[] = [];
  let charCount = 0;
  let filesShown = 0;
  let truncated = false;

  const headerReserve = 120;
  const footerReserve = 100;
  const bodyBudget = maxChars - headerReserve - footerReserve;

  for (const filePath of allFiles) {
    if (filesShown >= maxFiles) {
      truncated = true;
      break;
    }

    let source: string;
    try {
      source = fs.readFileSync(filePath, "utf8");
    } catch {
      continue;
    }

    // Skip binary files containing null bytes
    if (source.includes("\0")) continue;

    const lineCount = source === "" ? 0 : source.split("\n").length;
    const relPath = toPosix(path.relative(resolvedCwd, filePath));

    let symbolLines: string[] = [];
    try {
      const extracted = await extractSymbols(filePath, source);
      if (extracted && extracted.symbols.length > 0) {
        symbolLines = formatSymbols(extracted.symbols);
      }
    } catch {
      // Fall back to file header only if parsing fails
    }

    const blockLines = [`${relPath} (${lineCount} lines)`];
    if (symbolLines.length > 0) {
      blockLines.push(...symbolLines);
    } else {
      blockLines.push("  (no top-level symbols)");
    }
    const block = blockLines.join("\n");

    if (charCount + block.length + 2 > bodyBudget && filesShown > 0) {
      truncated = true;
      break;
    }

    sections.push(block);
    charCount += block.length + 2;
    filesShown += 1;
  }

  const header = `# Repo Map: ${displayRoot} (${filesShown}/${filesScanned} files, depth<=${depth})`;
  const parts = [header];
  if (sections.length === 0) {
    parts.push("(no supported source files found)");
  } else {
    parts.push(sections.join("\n\n"));
  }
  if (truncated) {
    parts.push(
      `... [truncated: showed ${filesShown}/${filesScanned} files; narrow with path="..." or increase maxFiles]`,
    );
  }

  return {
    root: displayRoot,
    filesScanned,
    filesShown,
    truncated,
    text: parts.join("\n\n"),
  };
}
