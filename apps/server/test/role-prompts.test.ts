import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  BUILTIN_SWARM_ROLE_PROMPTS,
  composeSwarmRolePrompt,
  loadBaseSwarmRolePrompt,
  SWARM_ROLES,
} from "../src/swarm/role-prompts.js";
import { loadWorkflowPlugin } from "../src/swarm/workflow-loader.js";

describe("Layered Swarm Role Prompt System", () => {
  it("provides concise builtin contracts for all 4 Swarm roles with key invariants", () => {
    assert.deepEqual(SWARM_ROLES, [
      "orchestrator",
      "coder",
      "verifier",
      "research",
    ]);

    assert.match(BUILTIN_SWARM_ROLE_PROMPTS.orchestrator, /swarm_update_stage/);
    assert.match(BUILTIN_SWARM_ROLE_PROMPTS.orchestrator, /\[worker_stopped\]/);
    assert.match(
      BUILTIN_SWARM_ROLE_PROMPTS.orchestrator,
      /Mention discipline/i,
    );

    assert.match(BUILTIN_SWARM_ROLE_PROMPTS.coder, /git worktree/i);
    assert.match(BUILTIN_SWARM_ROLE_PROMPTS.coder, /swarm_post_message/);

    assert.match(BUILTIN_SWARM_ROLE_PROMPTS.verifier, /sed -i/);
    assert.match(BUILTIN_SWARM_ROLE_PROMPTS.verifier, /git diff/);
    assert.match(BUILTIN_SWARM_ROLE_PROMPTS.verifier, /\[verified\]/);

    assert.match(BUILTIN_SWARM_ROLE_PROMPTS.research, /file:line/);
    assert.match(BUILTIN_SWARM_ROLE_PROMPTS.research, /swarm_post_message/);
  });

  it("supports user role overrides in userRolesDir/<role>.md and falls back to builtin on empty files", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-roles-test-"));
    try {
      fs.writeFileSync(
        path.join(tmpDir, "coder.md"),
        "Custom coder role rules for team",
      );
      fs.writeFileSync(path.join(tmpDir, "verifier.md"), "   \n\t  ");

      assert.equal(
        loadBaseSwarmRolePrompt("coder", { userRolesDir: tmpDir }),
        "Custom coder role rules for team",
      );
      assert.equal(
        loadBaseSwarmRolePrompt("verifier", { userRolesDir: tmpDir }),
        BUILTIN_SWARM_ROLE_PROMPTS.verifier,
      );
      assert.equal(
        loadBaseSwarmRolePrompt("research", { userRolesDir: tmpDir }),
        BUILTIN_SWARM_ROLE_PROMPTS.research,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("loads tdd-delivery rolePrompts for coder and verifier while generic has empty rolePrompts", () => {
    const tdd = loadWorkflowPlugin("tdd-delivery");
    assert.ok(tdd);
    assert.ok(tdd.rolePrompts.coder);
    assert.ok(tdd.rolePrompts.verifier);
    assert.match(tdd.rolePrompts.coder, /TEST_RED/);
    assert.match(tdd.rolePrompts.coder, /IMPLEMENT/);
    assert.match(tdd.rolePrompts.verifier, /git diff/);
    assert.match(tdd.rolePrompts.verifier, /\[verified\]/);

    const generic = loadWorkflowPlugin("generic");
    assert.ok(generic);
    assert.deepEqual(generic.rolePrompts, {});
  });

  it("loads frontend-delivery workflow plugin with all 7 stages and coder/verifier rolePrompts", () => {
    const fe = loadWorkflowPlugin("frontend-delivery");
    assert.ok(fe);
    assert.equal(fe.summary.id, "frontend-delivery");
    assert.equal(fe.summary.name, "前端交付流水线");
    assert.equal(fe.summary.defaultApprovalStage, "APPROVE_MERGE");
    assert.deepEqual(
      fe.summary.stages.map((s) => s.id),
      [
        "SPEC",
        "IMPLEMENT",
        "QUALITY_GATES",
        "BROWSER_VERIFY",
        "PR",
        "CI",
        "APPROVE_MERGE",
      ],
    );
    assert.match(fe.instructions, /BROWSER_VERIFY/);
    assert.match(fe.instructions, /git worktree/i);
    assert.match(fe.instructions, /chrome-devtools/);

    assert.ok(fe.rolePrompts.coder);
    assert.ok(fe.rolePrompts.verifier);
    assert.match(fe.rolePrompts.coder, /pnpm/);
    assert.match(fe.rolePrompts.coder, /DynamicForm/);
    assert.match(fe.rolePrompts.verifier, /chrome-devtools/);
    assert.match(fe.rolePrompts.verifier, /tool_search/);
    assert.match(fe.rolePrompts.verifier, /run_background_task/);
    assert.match(fe.rolePrompts.verifier, /\[verified\]/);
  });

  it("composes layered Swarm role prompts cleanly without leaking standalone subagent wording", () => {
    const tdd = loadWorkflowPlugin("tdd-delivery");
    assert.ok(tdd);

    const coderPrompt = composeSwarmRolePrompt({
      swarmId: "swarm-123",
      memberName: "coder",
      role: "coder",
      workflowId: "tdd-delivery",
      workflowRolePrompt: tdd.rolePrompts.coder,
    });
    assert.match(
      coderPrompt,
      /<swarm_role role="coder" member="coder" swarmId="swarm-123" workflow="tdd-delivery">/,
    );
    assert.match(coderPrompt, /Role Contract — Swarm Coder:/);
    assert.match(
      coderPrompt,
      /<workflow_role_guidance workflow="tdd-delivery">/,
    );
    assert.match(coderPrompt, /TEST_RED/);
    assert.doesNotMatch(coderPrompt, /<workflow_sop/);
    assert.doesNotMatch(coderPrompt, /delegated by a parent session/i);

    const orchPrompt = composeSwarmRolePrompt({
      swarmId: "swarm-123",
      memberName: "orchestrator",
      role: "orchestrator",
      workflowId: "tdd-delivery",
      workflowInstructions: tdd.instructions,
    });
    assert.match(orchPrompt, /Role Contract — Swarm Orchestrator:/);
    assert.match(orchPrompt, /<workflow_sop workflow="tdd-delivery">/);
    assert.doesNotMatch(orchPrompt, /delegated by a parent session/i);
  });
});
