import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import {
  getOrOpenSession,
  getWorkspaceInfo,
  setWorkspaceProjects,
} from "../src/pi-runtime.js";
import { type RunnableSession, runManager } from "../src/run-manager.js";
import {
  parseBoardMentions,
  SwarmManager,
  swarmManager,
} from "../src/swarm/swarm-manager.js";
import {
  listWorkflowPlugins,
  loadWorkflowPlugin,
} from "../src/swarm/workflow-loader.js";

class MockSwarmSession implements RunnableSession {
  readonly sessionId: string;
  readonly model = { provider: "test", id: "mock" };
  readonly messages: unknown[] = [];
  constructor(sessionId: string) {
    this.sessionId = sessionId;
  }
  subscribe(_listener: (e: AgentSessionEvent) => void): () => void {
    return () => {};
  }
  async prompt(_text: string): Promise<void> {}
  async followUp(_text: string): Promise<void> {}
  async abort(): Promise<void> {}
}

describe("Workflow Loader & Swarm Runtime", () => {
  it("discovers built-in tdd-delivery plugin with all 8 stages and SOP markdown", () => {
    const plugins = listWorkflowPlugins();
    const tdd = plugins.find((p) => p.id === "tdd-delivery");
    assert.ok(tdd, "tdd-delivery workflow plugin should be discovered");
    assert.equal(tdd.source, "builtin");
    assert.equal(tdd.defaultApprovalStage, "APPROVE_MERGE");
    assert.deepEqual(
      tdd.stages.map((s) => s.id),
      [
        "SPEC",
        "TEST_RED",
        "IMPLEMENT",
        "VERIFY",
        "PR",
        "CI",
        "APPROVE_MERGE",
        "MERGE_AND_DEV",
      ],
    );

    const loaded = loadWorkflowPlugin("tdd-delivery");
    assert.ok(loaded);
    assert.match(loaded.instructions, /NEVER create a `git worktree`/i);
    assert.match(loaded.instructions, /swarm_request_approval/);
  });

  it("persists state.json + board.jsonl, reloads cleanly after restart, and routes @mentions without self-wakeup", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-swarm-test-"));
    const swarmsDir = path.join(tmpRoot, "swarms");
    const sessions = new Map<string, MockSwarmSession>();
    const wokenSessions: Array<{ sessionId: string; text: string }> = [];
    let counter = 0;

    const createHooks = () => ({
      getSwarmsRootDir: () => swarmsDir,
      getActiveWorkspaceProjects: () => [tmpRoot],
      getSessionProjects: () => [tmpRoot],
      getSession: async (id: string) => sessions.get(id) ?? null,
      deleteSession: async (id: string) => sessions.delete(id),
      createSwarmMemberSession: async ({
        context,
      }: {
        context: { memberName: string };
      }) => {
        const s = new MockSwarmSession(`sess-${context.memberName}-${++counter}`);
        sessions.set(s.sessionId, s);
        return s;
      },
      startMemberRun: () => "mock-run",
      abortMemberRun: async () => true,
      getMemberRunSummary: () => undefined,
      emitGlobalSwarmUpdate: () => {},
      notifySession: async (sessionId: string, text: string) => {
        wokenSessions.push({ sessionId, text });
        return "woke" as const;
      },
    });

    try {
      const mgr = new SwarmManager();
      mgr.configureHooks(createHooks());

      const detail = await mgr.startSwarm({
        title: "Add billing endpoint",
        workflowId: "tdd-delivery",
        spec: "Implement POST /billing with TDD",
      });
      const swarmId = detail.swarm.id;
      assert.equal(detail.swarm.status, "running");
      assert.equal(detail.stages.length, 8);
      assert.equal(detail.messages.length, 1);

      const coder = await mgr.addWorker(swarmId, {
        name: "coder",
        role: "coder",
        brief: "Write failing tests first",
      });
      const verifier = await mgr.addWorker(swarmId, {
        name: "verifier",
        role: "verifier",
        brief: "Verify diffs independently",
      });

      // Clear any prior notices, test @mention routing
      wokenSessions.length = 0;

      // Mentions parser ignores emails and deduplicates
      assert.deepEqual(
        parseBoardMentions("ping @coder and @coder, email dev@example.com"),
        ["coder"],
      );

      // coder posts mentioning @verifier AND itself (@coder) -> ONLY verifier wakes!
      await mgr.postMessage(
        swarmId,
        "coder",
        "@verifier please audit (cc @coder)",
      );
      assert.equal(wokenSessions.length, 1);
      assert.equal(wokenSessions[0]?.sessionId, verifier.sessionId);

      // Kill verifier -> mentioning @verifier must NOT wake killed worker
      wokenSessions.length = 0;
      await mgr.killWorker(swarmId, "verifier");
      await mgr.postMessage(swarmId, "coder", "@verifier ping after kill");
      assert.equal(wokenSessions.length, 0);

      // Verify state.json + board.jsonl reload cleanly in a brand new SwarmManager
      const reloaded = new SwarmManager();
      reloaded.configureHooks(createHooks());
      const reloadedDetail = reloaded.getSwarmDetail(swarmId);
      assert.ok(reloadedDetail);
      assert.equal(reloadedDetail.swarm.title, "Add billing endpoint");
      assert.equal(reloadedDetail.messages.length, detail.messages.length + 4);
      assert.equal(
        reloadedDetail.members.find((m) => m.name === "verifier")?.status,
        "killed",
      );
      assert.ok(coder.sessionId);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("enforces human approval gate when autoApprove=false and auto-passes when autoApprove=true", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-swarm-appr-"));
    const swarmsDir = path.join(tmpRoot, "swarms");
    const sessions = new Map<string, MockSwarmSession>();
    const woken: Array<{ sessionId: string; text: string }> = [];
    let counter = 0;

    const mgr = new SwarmManager();
    mgr.configureHooks({
      getSwarmsRootDir: () => swarmsDir,
      getActiveWorkspaceProjects: () => [tmpRoot],
      getSessionProjects: () => [tmpRoot],
      getSession: async (id) => sessions.get(id) ?? null,
      deleteSession: async (id) => sessions.delete(id),
      createSwarmMemberSession: async ({ context }) => {
        const s = new MockSwarmSession(`sess-${context.memberName}-${++counter}`);
        sessions.set(s.sessionId, s);
        return s;
      },
      startMemberRun: () => "mock-run",
      abortMemberRun: async () => true,
      getMemberRunSummary: () => undefined,
      emitGlobalSwarmUpdate: () => {},
      notifySession: async (sessionId, text) => {
        woken.push({ sessionId, text });
        return "woke";
      },
    });

    try {
      // Case 1: autoApprove = false (default)
      const manual = await mgr.startSwarm({
        title: "Manual gate",
        workflowId: "tdd-delivery",
        spec: "Needs approval",
        autoApprove: false,
      });
      const orchSessionId = manual.members[0]!.sessionId;

      const reqRes = await mgr.requestApproval(manual.swarm.id, {
        stageId: "APPROVE_MERGE",
        title: "Merge PR #10",
        summary: "Tests green, CI green",
      });
      assert.equal(reqRes.approved, false);
      assert.equal(reqRes.autoApproved, false);
      assert.equal(
        mgr.getSwarmDetail(manual.swarm.id)?.swarm.status,
        "waiting_approval",
      );

      woken.length = 0;
      const afterApprove = await mgr.resolveApproval(
        manual.swarm.id,
        "approved",
        "LGTM",
      );
      assert.equal(afterApprove.swarm.status, "running");
      assert.equal(afterApprove.swarm.pendingApproval, undefined);
      assert.equal(
        afterApprove.stages.find((s) => s.id === "APPROVE_MERGE")?.status,
        "done",
      );
      assert.equal(woken.length, 1);
      assert.equal(woken[0]?.sessionId, orchSessionId);
      assert.match(woken[0]?.text ?? "", /\[approval: approved\]/);

      // Case 2: autoApprove = true
      const auto = await mgr.startSwarm({
        title: "Auto gate",
        workflowId: "tdd-delivery",
        spec: "Auto approve",
        autoApprove: true,
      });
      const autoRes = await mgr.requestApproval(auto.swarm.id, {
        stageId: "APPROVE_MERGE",
        title: "Merge PR #11",
        summary: "Auto green",
      });
      assert.equal(autoRes.approved, true);
      assert.equal(autoRes.autoApproved, true);
      assert.equal(mgr.getSwarmDetail(auto.swarm.id)?.swarm.status, "running");
      assert.equal(
        mgr.getSwarmDetail(auto.swarm.id)?.stages.find(
          (s) => s.id === "APPROVE_MERGE",
        )?.status,
        "done",
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("enforces strict role tool isolation for real Swarm orchestrator and workers (no start_swarm on workers)", async () => {
    const originalWorkspace = getWorkspaceInfo();
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-swarm-roles-"));
    const projA = path.join(tmpRoot, "proj-a");
    fs.mkdirSync(projA, { recursive: true });

    let createdSwarmId: string | null = null;
    try {
      await setWorkspaceProjects({ projects: [projA] });
      const detail = await swarmManager.startSwarm({
        title: "Role check",
        workflowId: "tdd-delivery",
        spec: "Verify role isolation",
        projects: [projA],
      });
      createdSwarmId = detail.swarm.id;

      const orchId = detail.members[0]!.sessionId;
      await runManager.abortSessionRun(orchId);
      await runManager.waitForRun(orchId);

      const orchSession = await getOrOpenSession(orchId);
      assert.ok(orchSession);
      const orchTools = new Set(orchSession.getActiveToolNames());
      assert.equal(orchTools.has("swarm_add_worker"), true);
      assert.equal(orchTools.has("swarm_request_approval"), true);
      assert.equal(orchTools.has("edit"), false);
      assert.equal(orchTools.has("write"), false);
      assert.equal(orchTools.has("start_swarm"), false);

      const coder = await swarmManager.addWorker(createdSwarmId, {
        name: "test-coder",
        role: "coder",
        brief: "code",
      });
      const verifier = await swarmManager.addWorker(createdSwarmId, {
        name: "test-verifier",
        role: "verifier",
        brief: "verify",
      });
      const researcher = await swarmManager.addWorker(createdSwarmId, {
        name: "test-researcher",
        role: "research",
        brief: "research",
      });

      await swarmManager.cancelSwarm(createdSwarmId);
      await Promise.all([
        runManager.waitForRun(coder.sessionId),
        runManager.waitForRun(verifier.sessionId),
        runManager.waitForRun(researcher.sessionId),
      ]);

      const coderSession = await getOrOpenSession(coder.sessionId);
      const verifierSession = await getOrOpenSession(verifier.sessionId);
      const researcherSession = await getOrOpenSession(researcher.sessionId);
      assert.ok(coderSession && verifierSession && researcherSession);

      const coderTools = new Set(coderSession.getActiveToolNames());
      assert.equal(coderTools.has("edit"), true);
      assert.equal(coderTools.has("write"), true);
      assert.equal(coderTools.has("swarm_post_message"), true);
      assert.equal(coderTools.has("start_swarm"), false);
      assert.equal(coderTools.has("spawn_subagent"), false);

      const verifierTools = new Set(verifierSession.getActiveToolNames());
      assert.equal(verifierTools.has("read"), true);
      assert.equal(verifierTools.has("bash"), true);
      assert.equal(verifierTools.has("swarm_post_message"), true);
      assert.equal(verifierTools.has("edit"), false);
      assert.equal(verifierTools.has("write"), false);
      assert.equal(verifierTools.has("start_swarm"), false);

      const researchTools = new Set(researcherSession.getActiveToolNames());
      assert.equal(researchTools.has("read"), true);
      assert.equal(researchTools.has("swarm_post_message"), true);
      assert.equal(researchTools.has("bash"), false);
      assert.equal(researchTools.has("edit"), false);
      assert.equal(researchTools.has("write"), false);
      assert.equal(researchTools.has("start_swarm"), false);
    } finally {
      if (createdSwarmId) {
        await swarmManager.deleteSwarm(createdSwarmId);
      }
      await setWorkspaceProjects({
        projects: originalWorkspace.projects.map((p) => p.path),
      });
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
