import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  DirectoryChild,
  GitDiffFile,
  GitDiffFileStatus,
  GitDiffResponse,
  ProjectGitDiff,
  WorkspaceChildrenResponse,
  WorkspaceProject,
} from "@squared-of-pi/shared";
import { detectWorkspaceStack } from "./skill-matcher.js";

const execFileAsync = promisify(execFile);

const MAX_DIFF_CHARS_PER_FILE = 20_000;
const MAX_UNTRACKED_READ_BYTES = 128 * 1024;
const GIT_TIMEOUT_MS = 10_000;

const IGNORED_CHILD_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "target",
  "coverage",
  ".git",
  ".gradle",
]);

export function expandHomeDir(inputPath: string): string {
  if (inputPath === "~") return os.homedir();
  if (inputPath.startsWith("~/")) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

export function listDirectoryChildren(dirInput: string): WorkspaceChildrenResponse {
  const trimmed = dirInput.trim();
  if (!trimmed) {
    throw new Error("父目录路径不能为空");
  }
  const parent = path.resolve(expandHomeDir(trimmed));
  if (!fs.existsSync(parent)) {
    throw new Error(`目录不存在: ${parent}`);
  }
  if (!fs.statSync(parent).isDirectory()) {
    throw new Error(`目标路径不是目录: ${parent}`);
  }

  const entries = fs.readdirSync(parent, { withFileTypes: true });
  const children: DirectoryChild[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith(".")) continue;
    if (IGNORED_CHILD_DIRS.has(entry.name)) continue;

    const childPath = path.join(parent, entry.name);
    const isGitRepo = fs.existsSync(path.join(childPath, ".git"));
    const stack = detectWorkspaceStack(childPath);

    children.push({
      name: entry.name,
      path: childPath,
      isGitRepo,
      stack,
    });
  }

  children.sort((a, b) => {
    if (a.isGitRepo !== b.isGitRepo) return a.isGitRepo ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return { parent, children };
}

async function runGit(
  cwd: string,
  args: string[],
): Promise<{ stdout: string; stderr: string }> {
  const res = await execFileAsync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 4 * 1024 * 1024,
  });
  return { stdout: res.stdout, stderr: res.stderr };
}

function truncateDiff(diff: string): string {
  if (diff.length <= MAX_DIFF_CHARS_PER_FILE) return diff;
  return `${diff.slice(0, MAX_DIFF_CHARS_PER_FILE)}\n... [diff truncated at ${MAX_DIFF_CHARS_PER_FILE} chars]`;
}

function countDiffStats(diff: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) {
      additions += 1;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      deletions += 1;
    }
  }
  return { additions, deletions };
}

function parsePorcelainStatus(code: string): GitDiffFileStatus {
  if (code === "??") return "untracked";
  if (code.includes("R")) return "renamed";
  if (code.includes("D")) return "deleted";
  if (code.includes("A")) return "added";
  return "modified";
}

function parsePorcelainLine(
  line: string,
): { code: string; filePath: string } | null {
  if (line.length < 4) return null;
  const code = line.slice(0, 2);
  let rawPath = line.slice(3).trim();
  if (!rawPath) return null;

  // Handle renames: "old/path -> new/path"
  if (code.includes("R") && rawPath.includes(" -> ")) {
    rawPath = rawPath.split(" -> ").pop()!.trim();
  }
  // Unquote git-quoted paths if surrounded by double quotes
  if (rawPath.startsWith('"') && rawPath.endsWith('"')) {
    rawPath = rawPath.slice(1, -1);
  }
  return { code, filePath: rawPath };
}

function buildUntrackedPreview(projectPath: string, filePath: string): {
  diff: string;
  additions: number;
} {
  const fullPath = path.resolve(projectPath, filePath);
  try {
    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) {
      return { diff: `--- /dev/null\n+++ b/${filePath}\n(non-regular file)`, additions: 0 };
    }
    if (stat.size > MAX_UNTRACKED_READ_BYTES) {
      return {
        diff: `--- /dev/null\n+++ b/${filePath}\n(untracked file too large to preview: ${stat.size} bytes)`,
        additions: 0,
      };
    }
    const content = fs.readFileSync(fullPath, "utf8");
    if (content.includes("\0")) {
      return {
        diff: `--- /dev/null\n+++ b/${filePath}\nBinary file (${stat.size} bytes)`,
        additions: 0,
      };
    }
    const lines = content === "" ? [] : content.split(/\r?\n/);
    const body = lines.map((l) => `+${l}`).join("\n");
    const rawDiff = `--- /dev/null\n+++ b/${filePath}\n@@ -0,0 +1,${lines.length} @@\n${body}`;
    return {
      diff: truncateDiff(rawDiff),
      additions: lines.length,
    };
  } catch {
    return { diff: `--- /dev/null\n+++ b/${filePath}\n(unreadable)`, additions: 0 };
  }
}

async function getProjectGitDiff(
  project: WorkspaceProject,
): Promise<ProjectGitDiff> {
  const base: ProjectGitDiff = {
    projectPath: project.path,
    projectName: project.name,
    relativePath: project.relativePath,
    branch: null,
    isGitRepo: false,
    files: [],
  };

  try {
    const inside = await runGit(project.path, [
      "rev-parse",
      "--is-inside-work-tree",
    ]);
    if (inside.stdout.trim() !== "true") {
      return base;
    }
  } catch {
    return base;
  }

  let branch: string | null = null;
  try {
    const bRes = await runGit(project.path, [
      "rev-parse",
      "--abbrev-ref",
      "HEAD",
    ]);
    branch = bRes.stdout.trim() || null;
  } catch {
    branch = "HEAD";
  }

  let statusOut = "";
  try {
    const sRes = await runGit(project.path, [
      "status",
      "--porcelain=v1",
      "-uall",
    ]);
    statusOut = sRes.stdout;
  } catch {
    return { ...base, isGitRepo: true, branch };
  }

  const entries = statusOut
    .split(/\r?\n/)
    .map(parsePorcelainLine)
    .filter((e): e is { code: string; filePath: string } => e !== null);

  const files: GitDiffFile[] = [];

  for (const entry of entries) {
    const status = parsePorcelainStatus(entry.code);
    if (status === "untracked") {
      const preview = buildUntrackedPreview(project.path, entry.filePath);
      files.push({
        path: entry.filePath,
        status,
        additions: preview.additions,
        deletions: 0,
        diff: preview.diff,
      });
      continue;
    }

    let diffText = "";
    try {
      const dRes = await runGit(project.path, [
        "diff",
        "HEAD",
        "--",
        entry.filePath,
      ]);
      diffText = dRes.stdout;
    } catch {
      // Unborn repository (no HEAD yet): fall back to staged/unstaged diff
      try {
        const dRes = await runGit(project.path, [
          "diff",
          "--cached",
          "--",
          entry.filePath,
        ]);
        diffText = dRes.stdout;
      } catch {
        diffText = "";
      }
    }

    const truncated = truncateDiff(diffText.trimEnd());
    const stats = countDiffStats(diffText);
    files.push({
      path: entry.filePath,
      status,
      additions: stats.additions,
      deletions: stats.deletions,
      diff: truncated,
    });
  }

  return {
    ...base,
    isGitRepo: true,
    branch,
    files,
  };
}

export async function getWorkspaceGitDiff(
  projects: readonly WorkspaceProject[],
): Promise<GitDiffResponse> {
  const results = await Promise.all(projects.map(getProjectGitDiff));
  const totalFiles = results.reduce((acc, p) => acc + p.files.length, 0);
  return {
    projects: results,
    totalFiles,
  };
}

function isWithinDirectory(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Safely reverts a single file within an explicitly allowed workspace project.
 * Uses argv-only `execFile("git", ...)` (zero shell interpolation) and strict `realpathSync` checks.
 */
export async function revertProjectFile(
  allowedProjectPaths: readonly string[],
  projectPath: string,
  filePath: string,
): Promise<void> {
  if (!projectPath.trim()) {
    throw new Error("projectPath is required");
  }
  const cleanFile = filePath.trim();
  if (!cleanFile) {
    throw new Error("filePath is required");
  }
  if (path.isAbsolute(cleanFile)) {
    throw new Error(`filePath must be relative to project root: "${cleanFile}"`);
  }

  const realAllowed = new Set(
    allowedProjectPaths
      .filter((p) => fs.existsSync(p))
      .map((p) => fs.realpathSync(path.resolve(p))),
  );

  const resolvedProject = path.resolve(expandHomeDir(projectPath));
  if (!fs.existsSync(resolvedProject)) {
    throw new Error(`Project path does not exist: "${projectPath}"`);
  }
  const realProject = fs.realpathSync(resolvedProject);
  if (!realAllowed.has(realProject)) {
    throw new Error(`Project is not in active workspace: "${projectPath}"`);
  }

  const candidateTarget = path.resolve(realProject, cleanFile);
  if (!isWithinDirectory(realProject, candidateTarget)) {
    throw new Error(`filePath escapes project root: "${cleanFile}"`);
  }

  if (fs.existsSync(candidateTarget)) {
    const realTarget = fs.realpathSync(candidateTarget);
    if (!isWithinDirectory(realProject, realTarget)) {
      throw new Error(`filePath symlink escapes project root: "${cleanFile}"`);
    }
  }

  const statusRes = await runGit(realProject, [
    "status",
    "--porcelain=v1",
    "--",
    cleanFile,
  ]);
  const firstLine = statusRes.stdout.split(/\r?\n/).find((l) => l.length >= 4);
  if (!firstLine) {
    return;
  }

  const code = firstLine.slice(0, 2);
  if (code === "??") {
    fs.rmSync(candidateTarget, { force: true });
    return;
  }

  if (code === "A ") {
    await runGit(realProject, ["reset", "HEAD", "--", cleanFile]);
    fs.rmSync(candidateTarget, { force: true });
    return;
  }

  await runGit(realProject, ["checkout", "HEAD", "--", cleanFile]);
}
