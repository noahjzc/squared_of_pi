import fs from "node:fs";
import path from "node:path";
import type {
  SkillSummary,
  WorkspaceSkillsResponse,
} from "@squared-of-pi/shared";

export interface DiscoveredSkillInput {
  name: string;
  description: string;
  filePath: string;
  source?: string;
}

export const STACK_TO_SKILLS: Record<string, readonly string[]> = {
  react: ["vercel-react-best-practices", "vercel-composition-patterns"],
  antd: ["antd", "ant-design"],
  tailwindcss: ["ui-ux-pro-max", "frontend-design", "web-design-guidelines"],
  "base-ui": ["frontend-design", "web-design-guidelines"],
  "react-hook-form": ["dynamic-form-usage"],
  next: ["vercel-react-best-practices", "vercel-react-view-transitions"],
  vite: ["chrome-devtools"],
  "wow-client": ["wow-client"],
  "wow-view-engine": ["wow-view-definition", "wow-view-host"],
  fetcher: ["fetcher-integration"],
  "fetcher-react": ["fetcher-react-hooks"],
  "fetcher-decorator": ["fetcher-decorator-service"],
  "fetcher-eventbus": ["fetcher-eventbus"],
  "fetcher-storage": ["fetcher-storage"],
  "fetcher-eventstream": ["fetcher-llm-streaming"],
  "fetcher-openai": ["fetcher-openai-client"],
  "fetcher-openapi": ["fetcher-openapi-types"],
  "cosec-fetcher": ["cosec-client"],
  playwright: ["webapp-testing"],
  vercel: ["deploy-to-vercel", "vercel-cli-with-tokens"],
  wow: ["wow-develop"],
  cosec: ["cosec-integration"],
  cosid: ["cosid-spring-boot"],
  cosky: ["cosky-integration"],
  cocache: ["cocache-develop"],
  simba: ["simba"],
  coapi: ["coapi-developer"],
  "fluent-assert": ["fluent-assert"],
  gitea: ["gitea-gt"],
};

export function getBuiltinSkillsDir(): string {
  return path.resolve(import.meta.dirname, "../skills");
}

function readTextIfExists(filePath: string, maxBytes = 256 * 1024): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function collectPackageJsonPaths(cwd: string): string[] {
  const paths: string[] = [];
  const rootPkg = path.join(cwd, "package.json");
  if (fs.existsSync(rootPkg)) {
    paths.push(rootPkg);
  }

  for (const parent of ["apps", "packages"]) {
    const dir = path.join(cwd, parent);
    if (!fs.existsSync(dir)) continue;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const subPkg = path.join(dir, entry.name, "package.json");
        if (fs.existsSync(subPkg)) {
          paths.push(subPkg);
        }
      }
    } catch {
      // ignore unreadable workspace dir
    }
  }

  return paths;
}

function scanPackageJsons(cwd: string, tags: Set<string>): void {
  const pkgPaths = collectPackageJsonPaths(cwd);
  const depNames = new Set<string>();
  const keywords = new Set<string>();

  for (const pkgPath of pkgPaths) {
    const raw = readTextIfExists(pkgPath);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      for (const field of [
        "dependencies",
        "devDependencies",
        "peerDependencies",
      ]) {
        const obj = parsed[field];
        if (obj && typeof obj === "object") {
          for (const dep of Object.keys(obj as Record<string, unknown>)) {
            depNames.add(dep.toLowerCase());
          }
        }
      }
      if (Array.isArray(parsed.keywords)) {
        for (const kw of parsed.keywords) {
          if (typeof kw === "string") keywords.add(kw.toLowerCase());
        }
      }
    } catch {
      // ignore malformed package.json
    }
  }

  const hasDep = (name: string) => depNames.has(name);
  const hasDepPrefix = (prefix: string) => {
    for (const d of depNames) {
      if (d.startsWith(prefix)) return true;
    }
    return false;
  };

  if (hasDep("react") || hasDep("react-dom")) tags.add("react");
  if (hasDep("antd") || hasDepPrefix("@ant-design/")) tags.add("antd");
  if (hasDep("tailwindcss") || hasDepPrefix("@tailwindcss/")) {
    tags.add("tailwindcss");
  }
  if (hasDep("@base-ui/react")) tags.add("base-ui");
  if (hasDep("react-hook-form")) tags.add("react-hook-form");
  if (hasDep("next")) tags.add("next");
  if (hasDep("vite") || hasDep("@vitejs/plugin-react")) tags.add("vite");
  if (hasDep("@ahoo-wang/wow-client")) tags.add("wow-client");
  if (hasDep("@ahoo-wang/wow-view-engine")) tags.add("wow-view-engine");
  if (hasDep("@ahoo-wang/fetcher")) tags.add("fetcher");
  if (hasDep("@ahoo-wang/fetcher-react")) tags.add("fetcher-react");
  if (hasDep("@ahoo-wang/fetcher-decorator")) tags.add("fetcher-decorator");
  if (hasDep("@ahoo-wang/fetcher-eventbus")) tags.add("fetcher-eventbus");
  if (hasDep("@ahoo-wang/fetcher-storage")) tags.add("fetcher-storage");
  if (hasDep("@ahoo-wang/fetcher-eventstream")) tags.add("fetcher-eventstream");
  if (hasDep("@ahoo-wang/fetcher-openai")) tags.add("fetcher-openai");
  if (hasDep("@ahoo-wang/fetcher-openapi")) tags.add("fetcher-openapi");
  if (
    hasDep("@ahoo-wang/cosec-fetcher") ||
    hasDep("@ahoo-wang/cosec-react") ||
    hasDep("@linyi/saas-auth-cosec-fetcher")
  ) {
    tags.add("cosec-fetcher");
  }
  if (hasDep("playwright") || hasDep("@playwright/test")) {
    tags.add("playwright");
  }
  if (hasDep("vercel") || hasDepPrefix("@vercel/") || keywords.has("vercel")) {
    tags.add("vercel");
  }
}

function scanJvmBuildFiles(cwd: string, tags: Set<string>): void {
  const buildFiles = [
    "build.gradle.kts",
    "build.gradle",
    "settings.gradle.kts",
    "settings.gradle",
    "gradle/libs.versions.toml",
    "pom.xml",
  ];

  let combined = "";
  let hasKts = false;

  for (const name of buildFiles) {
    const content = readTextIfExists(path.join(cwd, name));
    if (content !== null) {
      combined += `\n${content}`;
      if (name.endsWith(".kts")) hasKts = true;
    }
  }

  if (!combined) return;
  const lower = combined.toLowerCase();

  if (hasKts || /\bkotlin\b/.test(lower)) tags.add("kotlin");
  if (lower.includes("me.ahoo.wow") || /\bwow-[a-z0-9-]+/.test(lower)) {
    tags.add("wow");
  }
  if (lower.includes("me.ahoo.cosec") || /\bcosec-[a-z0-9-]+/.test(lower)) {
    tags.add("cosec");
  }
  if (lower.includes("me.ahoo.cosid") || /\bcosid-[a-z0-9-]+/.test(lower)) {
    tags.add("cosid");
  }
  if (lower.includes("me.ahoo.cosky") || /\bcosky-[a-z0-9-]+/.test(lower)) {
    tags.add("cosky");
  }
  if (lower.includes("me.ahoo.cocache") || /\bcocache-[a-z0-9-]+/.test(lower)) {
    tags.add("cocache");
  }
  if (lower.includes("me.ahoo.simba") || /\bsimba-[a-z0-9-]+/.test(lower)) {
    tags.add("simba");
  }
  if (lower.includes("me.ahoo.coapi") || /\bcoapi-[a-z0-9-]+/.test(lower)) {
    tags.add("coapi");
  }
  if (lower.includes("fluent-assert") || lower.includes("me.ahoo.test")) {
    tags.add("fluent-assert");
  }
}

function scanGitConfig(cwd: string, tags: Set<string>): void {
  const gitConfig = readTextIfExists(path.join(cwd, ".git", "config"));
  if (!gitConfig) return;

  for (const line of gitConfig.split(/\r?\n/)) {
    const trimmed = line.trim().toLowerCase();
    if (!trimmed.startsWith("url")) continue;
    if (trimmed.includes("gitea.") || trimmed.includes("/gitea/")) {
      tags.add("gitea");
      break;
    }
  }
}

/**
 * Deterministic, zero-LLM workspace fingerprint scanner (<10ms).
 */
export function detectWorkspaceStack(cwd: string): string[] {
  const tags = new Set<string>();
  scanPackageJsons(cwd, tags);
  scanJvmBuildFiles(cwd, tags);
  scanGitConfig(cwd, tags);
  return Array.from(tags).sort();
}

export function detectMultiProjectStack(projectPaths: readonly string[]): string[] {
  const tags = new Set<string>();
  for (const projectPath of projectPaths) {
    for (const tag of detectWorkspaceStack(projectPath)) {
      tags.add(tag);
    }
  }
  return Array.from(tags).sort();
}

function isPathInside(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(candidatePath));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function isProjectLocalSkill(
  projectPaths: readonly string[],
  skill: DiscoveredSkillInput,
): boolean {
  if (skill.source === "project") return true;
  for (const p of projectPaths) {
    if (
      isPathInside(path.join(p, ".pi", "skills"), skill.filePath) ||
      isPathInside(path.join(p, ".agents", "skills"), skill.filePath)
    ) {
      return true;
    }
  }
  return false;
}

export function matchWorkspaceSkills(
  cwdOrProjects: string | readonly string[],
  discoveredSkills: readonly DiscoveredSkillInput[],
  manualOverride?: ReadonlySet<string>,
  builtinSkillsDir = getBuiltinSkillsDir(),
  displayCwd?: string,
): WorkspaceSkillsResponse {
  const projectPaths =
    typeof cwdOrProjects === "string" ? [cwdOrProjects] : [...cwdOrProjects];
  const cwd = displayCwd ?? projectPaths[0] ?? "";
  const detectedStack = detectMultiProjectStack(projectPaths);

  const skillToMatchedTags = new Map<string, string[]>();
  for (const tag of detectedStack) {
    const mapped = STACK_TO_SKILLS[tag];
    if (!mapped) continue;
    for (const skillName of mapped) {
      const list = skillToMatchedTags.get(skillName) ?? [];
      list.push(tag);
      skillToMatchedTags.set(skillName, list);
    }
  }

  const summaries: SkillSummary[] = discoveredSkills.map((skill) => {
    const isBuiltin = isPathInside(builtinSkillsDir, skill.filePath);
    const projectLocal = !isBuiltin && isProjectLocalSkill(projectPaths, skill);
    const matchedTags = skillToMatchedTags.get(skill.name) ?? [];

    let autoMatched = false;
    let matchReason: string | undefined;

    if (projectLocal) {
      autoMatched = true;
      matchReason = "project-local";
    } else if (matchedTags.length > 0) {
      autoMatched = true;
      matchReason = `detected: ${matchedTags.join(", ")}`;
    }

    const enabled =
      manualOverride !== undefined
        ? manualOverride.has(skill.name)
        : autoMatched;

    return {
      name: skill.name,
      description: skill.description,
      enabled,
      autoMatched,
      ...(matchReason ? { matchReason } : {}),
      source: isBuiltin ? "builtin" : "discovered",
    };
  });

  summaries.sort((a, b) => {
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    if (a.autoMatched !== b.autoMatched) return a.autoMatched ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return {
    cwd,
    detectedStack,
    skills: summaries,
  };
}
