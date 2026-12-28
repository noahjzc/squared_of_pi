import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  WorkflowPluginSummary,
  WorkflowStageDefinition,
} from "@squared-of-pi/shared";
import { SWARM_ROLES, type SwarmRole } from "./role-prompts.js";

export interface LoadedWorkflowPlugin {
  summary: WorkflowPluginSummary;
  instructions: string;
  rolePrompts: Partial<Record<SwarmRole, string>>;
}

interface RawWorkflowJson {
  id?: unknown;
  name?: unknown;
  description?: unknown;
  defaultApprovalStage?: unknown;
  stages?: unknown;
}

const GENERIC_WORKFLOW: LoadedWorkflowPlugin = {
  summary: {
    id: "generic",
    name: "通用蜂群协作",
    description: "通用的多智能体协作流程：拆解任务、并行执行、独立验收与汇总交付。",
    stages: [
      { id: "PLAN", label: "拆解规划" },
      { id: "EXECUTE", label: "并行执行" },
      { id: "VERIFY", label: "验收审查" },
      { id: "DELIVER", label: "汇总交付" },
    ],
    source: "builtin",
  },
  instructions: [
    "# Generic Swarm Collaboration",
    "- Coordinate via `swarm_post_message` (`@name` wakes that member) and update progress with `swarm_update_stage`.",
    "- Delegate file edits to `coder` workers, read-only exploration to `research` workers, and independent review/testing to `verifier` workers.",
    "- Never poll in a loop — mentioned workers wake automatically and report back to `@orchestrator`.",
    "- When finished, call `swarm_complete` with a concise final summary.",
  ].join("\n"),
  rolePrompts: {},
};

function getBuiltinWorkflowsDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // src/swarm/workflow-loader.ts -> ../../workflows
  return path.resolve(here, "../../workflows");
}

function getUserWorkflowsDir(): string {
  return path.join(os.homedir(), ".pi", "agent", "workflows");
}

function parseStages(raw: unknown): WorkflowStageDefinition[] {
  if (!Array.isArray(raw)) return [];
  const stages: WorkflowStageDefinition[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    const label = typeof rec.label === "string" ? rec.label.trim() : "";
    if (!id || !label) continue;
    const description =
      typeof rec.description === "string" && rec.description.trim()
        ? rec.description.trim()
        : undefined;
    stages.push({ id, label, ...(description ? { description } : {}) });
  }
  return stages;
}

function loadWorkflowFromDir(
  dirPath: string,
  source: "builtin" | "user",
): LoadedWorkflowPlugin | null {
  const jsonPath = path.join(dirPath, "workflow.json");
  const mdPath = path.join(dirPath, "WORKFLOW.md");
  if (!fs.existsSync(jsonPath) || !fs.statSync(jsonPath).isFile()) {
    return null;
  }

  try {
    const raw = JSON.parse(fs.readFileSync(jsonPath, "utf8")) as RawWorkflowJson;
    const id =
      typeof raw.id === "string" && raw.id.trim()
        ? raw.id.trim()
        : path.basename(dirPath);
    const name =
      typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id;
    const description =
      typeof raw.description === "string" ? raw.description.trim() : "";
    const stages = parseStages(raw.stages);
    const defaultApprovalStage =
      typeof raw.defaultApprovalStage === "string" &&
      raw.defaultApprovalStage.trim()
        ? raw.defaultApprovalStage.trim()
        : undefined;

    const instructions =
      fs.existsSync(mdPath) && fs.statSync(mdPath).isFile()
        ? fs.readFileSync(mdPath, "utf8").trim()
        : "";

    const rolePrompts: Partial<Record<SwarmRole, string>> = {};
    const rolesDir = path.join(dirPath, "roles");
    if (fs.existsSync(rolesDir) && fs.statSync(rolesDir).isDirectory()) {
      for (const role of SWARM_ROLES) {
        const rolePath = path.join(rolesDir, `${role}.md`);
        if (fs.existsSync(rolePath) && fs.statSync(rolePath).isFile()) {
          const text = fs.readFileSync(rolePath, "utf8").trim();
          if (text.length > 0) {
            rolePrompts[role] = text;
          }
        }
      }
    }

    return {
      summary: {
        id,
        name,
        description,
        stages,
        ...(defaultApprovalStage ? { defaultApprovalStage } : {}),
        source,
      },
      instructions,
      rolePrompts,
    };
  } catch {
    return null;
  }
}

function scanWorkflowsDir(
  rootDir: string,
  source: "builtin" | "user",
  target: Map<string, LoadedWorkflowPlugin>,
): void {
  if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    return;
  }
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const loaded = loadWorkflowFromDir(path.join(rootDir, entry.name), source);
    if (loaded) {
      target.set(loaded.summary.id, loaded);
    }
  }
}

export function loadAllWorkflowPlugins(options?: {
  builtinDir?: string;
  userDir?: string;
}): LoadedWorkflowPlugin[] {
  const map = new Map<string, LoadedWorkflowPlugin>();
  scanWorkflowsDir(
    options?.builtinDir ?? getBuiltinWorkflowsDir(),
    "builtin",
    map,
  );
  // User workflows override builtin plugins with the same id
  scanWorkflowsDir(options?.userDir ?? getUserWorkflowsDir(), "user", map);
  return Array.from(map.values()).sort((a, b) =>
    a.summary.id.localeCompare(b.summary.id),
  );
}

export function listWorkflowPlugins(options?: {
  builtinDir?: string;
  userDir?: string;
}): WorkflowPluginSummary[] {
  return loadAllWorkflowPlugins(options).map((p) => p.summary);
}

export function loadWorkflowPlugin(
  workflowId?: string,
  options?: { builtinDir?: string; userDir?: string },
): LoadedWorkflowPlugin | null {
  const cleanId = workflowId?.trim();
  if (!cleanId || cleanId === "generic") {
    return GENERIC_WORKFLOW;
  }
  const all = loadAllWorkflowPlugins(options);
  return all.find((p) => p.summary.id === cleanId) ?? null;
}
