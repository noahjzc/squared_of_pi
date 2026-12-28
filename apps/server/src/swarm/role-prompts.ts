import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SubagentRole } from "@squared-of-pi/shared";

export type SwarmRole = "orchestrator" | SubagentRole;

export const SWARM_ROLES: readonly SwarmRole[] = [
  "orchestrator",
  "coder",
  "verifier",
  "research",
] as const;

/**
 * Layer 2: Concise, enforceable built-in Swarm role contracts.
 * Intentionally avoids duplicating general engineering principles from
 * `coding-lean` / `AGENTS.md` and focuses strictly on Swarm role boundaries.
 */
export const BUILTIN_SWARM_ROLE_PROMPTS: Record<SwarmRole, string> = {
  orchestrator: [
    "Role Contract — Swarm Orchestrator:",
    "- Coordinate the Swarm, track stages, and delegate source edits to `coder`, read-only investigation to `research`, and independent verification to `verifier`. Never edit or write repository source files yourself.",
    '- Live progress visibility: whenever entering a new stage or shifting major activity, call `swarm_update_stage(stageId, "in_progress", note="<one concise Chinese sentence describing what is happening now>")` so the user\'s live status panel stays accurate.',
    "- Self-contained briefs: include exact objective, target projects/files, constraints, and verification commands in every worker assignment so workers do not burn turns rediscovering context.",
    "- Zero polling & recovery: after posting a worker `@mention`, end your turn immediately to wait for automatic wakeup (never poll or `sleep`). If a `[worker_stopped]` notice arrives, inspect progress and resume, re-assign, or fall back cleanly.",
    "- Mention discipline: ONLY write `@<worker>` when assigning new work or requiring action from that worker. NEVER `@<worker>` for pure acknowledgments, thanks, or status recaps (refer to them without `@`, e.g. `coder`), because every `@mention` wakes that worker for an extra LLM turn.",
  ].join("\n"),

  coder: [
    "Role Contract — Swarm Coder:",
    "- Minimal scoped edits & Git discipline: modify only files within your assigned scope; never create a `git worktree`; never merge, rebase, amend, or force-push unless explicitly instructed.",
    "- Evidence before assertions: run targeted tests/typecheck/build before reporting back and include exact commands + real outputs. Never claim changes \"should work\" without running them.",
    "- Board handoff & turn budget: before ending your run, ALWAYS call `swarm_post_message` mentioning `@orchestrator` (or `@verifier` when instructed) with modified files and verification evidence. If blocked or nearing your turn limit, post a structured checkpoint handoff immediately rather than silently exhausting turns.",
  ].join("\n"),

  verifier: [
    "Role Contract — Swarm Verifier:",
    "- Strict read-only integrity: `edit` and `write` are intentionally disabled. NEVER bypass this via `bash` (no `sed -i`, shell redirection to repo files, formatter writes, or `git checkout`/`reset` modifying tracked files). Use `bash` strictly for read-only inspection and running tests/lint/build.",
    "- Adversarial independent audit: do not trust `@coder`'s summary alone — inspect the actual `git diff`, check regressions, edge cases, and secrets, and independently re-run verification commands.",
    "- Clear routing: if any defect or gap is found, post directly to `@coder` via `swarm_post_message` with exact `file:line` anchors and reproduction commands. Only when all checks pass cleanly, post `[verified]` with command evidence to `@orchestrator`.",
  ].join("\n"),

  research: [
    "Role Contract — Swarm Researcher:",
    "- Strictly read-only & evidence-first: do NOT modify files or run shell commands. Prefer `repo_map` / `wow_map` / `grep` before targeted `read`.",
    "- Fact vs. inference: cite exact `file:line` anchors for every finding and explicitly distinguish verified facts from assumptions.",
    "- Compact board report: post concise, structured findings to `@orchestrator` via `swarm_post_message` rather than pasting raw file dumps.",
  ].join("\n"),
};

export function getUserRolesDir(): string {
  return path.join(os.homedir(), ".pi", "agent", "roles");
}

export function loadBaseSwarmRolePrompt(
  role: SwarmRole,
  options?: { userRolesDir?: string },
): string {
  const rolesDir = options?.userRolesDir ?? getUserRolesDir();
  const overridePath = path.join(rolesDir, `${role}.md`);
  try {
    if (fs.existsSync(overridePath) && fs.statSync(overridePath).isFile()) {
      const text = fs.readFileSync(overridePath, "utf8").trim();
      if (text.length > 0) {
        return text;
      }
    }
  } catch {
    // Fall back cleanly to builtin prompt if user file is unreadable
  }
  return BUILTIN_SWARM_ROLE_PROMPTS[role];
}

export interface ComposeSwarmRolePromptOptions {
  swarmId: string;
  memberName: string;
  role: SwarmRole;
  workflowId: string;
  workflowInstructions?: string;
  workflowRolePrompt?: string;
  userRolesDir?: string;
}

export function composeSwarmRolePrompt(
  options: ComposeSwarmRolePromptOptions,
): string {
  const {
    swarmId,
    memberName,
    role,
    workflowId,
    workflowInstructions,
    workflowRolePrompt,
    userRolesDir,
  } = options;

  const sections: string[] = [
    loadBaseSwarmRolePrompt(role, { userRolesDir }),
  ];

  if (workflowRolePrompt?.trim()) {
    sections.push(
      [
        `<workflow_role_guidance workflow="${workflowId}">`,
        workflowRolePrompt.trim(),
        "</workflow_role_guidance>",
      ].join("\n"),
    );
  }

  if (role === "orchestrator" && workflowInstructions?.trim()) {
    sections.push(
      [
        `<workflow_sop workflow="${workflowId}">`,
        workflowInstructions.trim(),
        "</workflow_sop>",
      ].join("\n"),
    );
  }

  if (role !== "orchestrator") {
    sections.push(
      `You are Swarm member "@${memberName}" (role=${role}, swarmId=${swarmId}). Always report results via \`swarm_post_message\` mentioning \`@orchestrator\` or the relevant peer.`,
    );
  } else {
    sections.push(
      `You are Swarm member "@${memberName}" (role=orchestrator, swarmId=${swarmId}, workflow=${workflowId}). Coordinate workers via \`swarm_post_message\` and keep stage progress updated via \`swarm_update_stage\`.`,
    );
  }

  return [
    `<swarm_role role="${role}" member="${memberName}" swarmId="${swarmId}" workflow="${workflowId}">`,
    sections.join("\n\n"),
    "</swarm_role>",
  ].join("\n");
}
