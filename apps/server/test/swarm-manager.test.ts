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
import {
  type RunnableSession,
  runManager,
  type StartRunOptions,
} from "../src/run-manager.js";
import {
  parseBoardMentions,
  resolveSwarmProjects,
  SwarmManager,
  swarmManager,
} from "../src/swarm/swarm-manager.js";
import { taskManager } from "../src/task-manager.js";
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

  it("resolveSwarmProjects resolves basename, relative subpath, absolute path, and rejects invalid paths without process.cwd() fallback", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-swarm-proj-"));
    const tradingDir = path.join(tmpRoot, "Trading");
    const financeDir = path.join(tmpRoot, "Finance");
    const subModule = path.join(tradingDir, "domain");
    fs.mkdirSync(subModule, { recursive: true });
    fs.mkdirSync(financeDir, { recursive: true });

    try {
      const baseProjects = [tradingDir, financeDir];

      // Omitted -> returns validated baseProjects
      assert.deepEqual(
        resolveSwarmProjects(undefined, baseProjects),
        baseProjects,
      );

      // Relative basename match (exact + case-insensitive)
      assert.deepEqual(resolveSwarmProjects(["Trading"], baseProjects), [
        tradingDir,
      ]);
      assert.deepEqual(resolveSwarmProjects(["./trading"], baseProjects), [
        tradingDir,
      ]);

      // Relative subpath resolved against workspace common ancestor
      assert.deepEqual(
        resolveSwarmProjects(["Trading/domain"], baseProjects),
        [subModule],
      );

      // Valid absolute path
      assert.deepEqual(resolveSwarmProjects([financeDir], baseProjects), [
        financeDir,
      ]);

      // Non-existent path throws clear error listing available projects
      assert.throws(
        () => resolveSwarmProjects(["NonExistentRepo"], baseProjects),
        /Invalid project path "NonExistentRepo"/,
      );

      // Does NOT fall back to process.cwd() (e.g. "src" inside apps/server)
      assert.throws(
        () => resolveSwarmProjects(["src"], baseProjects),
        /Invalid project path "src"/,
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("auto-notifies @orchestrator on worker abnormal/silent exit, closes orchestrator lifecycle cleanly, recovers orphans on startup, and supports resumeSwarm()", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-swarm-life-"));
    const swarmsDir = path.join(tmpRoot, "swarms");
    const sessions = new Map<string, MockSwarmSession>();
    const runOptionsBySession = new Map<string, StartRunOptions>();
    const liveStatuses = new Map<string, "running" | "done" | "error">();
    const woken: Array<{ sessionId: string; text: string }> = [];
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
        const s = new MockSwarmSession(
          `sess-${context.memberName}-${++counter}`,
        );
        sessions.set(s.sessionId, s);
        return s;
      },
      startMemberRun: (
        session: RunnableSession,
        _prompt: string,
        opts?: StartRunOptions,
      ) => {
        if (opts) runOptionsBySession.set(session.sessionId, opts);
        liveStatuses.set(session.sessionId, "running");
        return `run-${session.sessionId}`;
      },
      abortMemberRun: async (sid: string) => {
        liveStatuses.set(sid, "done");
        return true;
      },
      getMemberRunSummary: (sid: string) => {
        const st = liveStatuses.get(sid);
        if (!st) return undefined;
        return {
          runId: `run-${sid}`,
          status: st,
          startedAt: new Date().toISOString(),
        };
      },
      emitGlobalSwarmUpdate: () => {},
      notifySession: async (
        sessionId: string,
        text: string,
        _resolve: () => Promise<RunnableSession | null>,
        opts?: StartRunOptions,
      ) => {
        woken.push({ sessionId, text });
        if (opts) runOptionsBySession.set(sessionId, opts);
        return "woke" as const;
      },
    });

    try {
      const mgr = new SwarmManager();
      mgr.configureHooks(createHooks());

      const detail = await mgr.startSwarm({
        title: "Lifecycle Swarm",
        workflowId: "tdd-delivery",
        spec: "Test lifecycle closure",
      });
      const swarmId = detail.swarm.id;
      const orchId = detail.members[0]!.sessionId;

      const coder = await mgr.addWorker(swarmId, {
        name: "coder",
        role: "coder",
        brief: "Implement feature",
      });

      // 1) Orchestrator exits cleanly while coder is STILL running -> swarm MUST remain "running"
      liveStatuses.set(orchId, "done");
      runOptionsBySession.get(orchId)?.onFinished?.({
        sessionId: orchId,
        runId: "r1",
        status: "done",
        aborted: false,
        manualAbort: false,
        maxTurnsReached: false,
        assistantText: "Waiting for coder",
        toolCount: 1,
      });
      assert.equal(mgr.getSwarmDetail(swarmId)?.swarm.status, "running");

      // 2) Worker exits silently (without posting to board) -> auto-notifies @orchestrator
      woken.length = 0;
      liveStatuses.set(coder.sessionId, "done");
      runOptionsBySession.get(coder.sessionId)?.onFinished?.({
        sessionId: coder.sessionId,
        runId: "r2",
        status: "done",
        aborted: false,
        manualAbort: false,
        maxTurnsReached: false,
        assistantText: "Forgot to post",
        toolCount: 2,
      });
      // Wait a microtask for async postMessage inside onFinished
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(
        woken.some(
          (w) =>
            w.sessionId === orchId && w.text.includes("[worker_stopped]"),
        ),
      );

      // 3) Orchestrator exits cleanly while NO worker is running -> swarm transitions to "failed"
      liveStatuses.set(orchId, "done");
      runOptionsBySession.get(orchId)?.onFinished?.({
        sessionId: orchId,
        runId: "r3",
        status: "done",
        aborted: false,
        manualAbort: false,
        maxTurnsReached: false,
        assistantText: "Done without calling swarm_complete",
        toolCount: 0,
      });
      const failedDetail = mgr.getSwarmDetail(swarmId);
      assert.equal(failedDetail?.swarm.status, "failed");
      assert.match(
        failedDetail?.swarm.error ?? "",
        /Orchestrator exited without calling swarm_complete/,
      );

      // 4) resumeSwarm() transitions failed -> running and wakes @orchestrator
      woken.length = 0;
      const resumed = await mgr.resumeSwarm(swarmId, "请继续完成 PR 阶段");
      assert.equal(resumed.swarm.status, "running");
      assert.equal(resumed.swarm.error, undefined);
      assert.ok(
        woken.some(
          (w) =>
            w.sessionId === orchId && w.text.includes("请继续完成 PR 阶段"),
        ),
      );

      // 5) Create a second swarm paused in waiting_approval, then simulate server restart!
      const waitingSwarm = await mgr.startSwarm({
        title: "Approval Swarm",
        workflowId: "tdd-delivery",
        spec: "Needs approval",
        autoApprove: false,
      });
      await mgr.requestApproval(waitingSwarm.swarm.id, {
        stageId: "APPROVE_MERGE",
        title: "Merge PR",
        summary: "Green",
      });

      const reloaded = new SwarmManager();
      reloaded.configureHooks(createHooks());

      // Previously "running" swarm must be recovered as "failed" with restart error
      const recoveredRunning = reloaded.getSwarmDetail(swarmId);
      assert.equal(recoveredRunning?.swarm.status, "failed");
      assert.match(recoveredRunning?.swarm.error ?? "", /服务重启/);

      // Previously "waiting_approval" swarm MUST remain "waiting_approval"
      const recoveredWaiting = reloaded.getSwarmDetail(waitingSwarm.swarm.id);
      assert.equal(recoveredWaiting?.swarm.status, "waiting_approval");
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("parseBoardMentions ignores code annotations & npm scopes and filters by validTargets", () => {
    const text = [
      "Updated `@Description` and `@ErrorCode` annotations plus @ahoo-wang/wow-generator.",
      "```kotlin",
      "@Test",
      "@AggregateRoot",
      "fun verify() {}",
      "```",
      "Please check @verifier and ignore @UnknownAnnotation and dev@example.com.",
    ].join("\n");

    const unfiltered = parseBoardMentions(text);
    assert.deepEqual(unfiltered, ["verifier", "unknownannotation"]);

    const filtered = parseBoardMentions(
      text,
      new Set(["all", "user", "orchestrator", "coder", "verifier"]),
    );
    assert.deepEqual(filtered, ["verifier"]);
  });

  it("worker onFinished skips killed workers and bg-task-waiting workers, and never self-wakes on [worker_stopped]", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-swarm-wfix-"));
    const swarmsDir = path.join(tmpRoot, "swarms");
    const sessions = new Map<string, MockSwarmSession>();
    const runOptionsBySession = new Map<string, StartRunOptions>();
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
      startMemberRun: (session, _prompt, opts) => {
        if (opts) runOptionsBySession.set(session.sessionId, opts);
        return `run-${session.sessionId}`;
      },
      abortMemberRun: async () => true,
      getMemberRunSummary: () => undefined,
      emitGlobalSwarmUpdate: () => {},
      notifySession: async (sessionId, text) => {
        woken.push({ sessionId, text });
        return "woke";
      },
    });

    let bgTaskId: string | null = null;
    try {
      const detail = await mgr.startSwarm({
        title: "Worker Guard Test",
        workflowId: "tdd-delivery",
        spec: "Test 3-bug chain",
      });
      const swarmId = detail.swarm.id;
      const orchId = detail.members[0]!.sessionId;

      const coder = await mgr.addWorker(swarmId, {
        name: "coder",
        role: "coder",
        brief: "Work",
      });

      // 1A: Killed worker -> isSessionKilled=true and onFinished does NOT post [worker_stopped]
      await mgr.killWorker(swarmId, "coder");
      assert.equal(mgr.isSessionKilled(coder.sessionId), true);
      woken.length = 0;
      runOptionsBySession.get(coder.sessionId)?.onFinished?.({
        sessionId: coder.sessionId,
        runId: "r-killed",
        status: "aborted",
        aborted: true,
        manualAbort: true,
        maxTurnsReached: false,
        assistantText: "",
        toolCount: 0,
      });
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(woken.length, 0);

      // 1B: Worker exits cleanly while its background task is still running -> NO [worker_stopped]
      const coder2 = await mgr.addWorker(swarmId, {
        name: "coder2",
        role: "coder",
        brief: "Run bg task",
      });
      assert.equal(mgr.isSessionKilled(coder2.sessionId), false);
      const startedTask = taskManager.startTask({
        sessionId: coder2.sessionId,
        command: "sleep 30",
        baseCwd: tmpRoot,
      });
      bgTaskId = startedTask.id;

      woken.length = 0;
      runOptionsBySession.get(coder2.sessionId)?.onFinished?.({
        sessionId: coder2.sessionId,
        runId: "r-bg",
        status: "done",
        aborted: false,
        manualAbort: false,
        maxTurnsReached: false,
        assistantText: "Waiting for bg task",
        toolCount: 1,
      });
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(woken.length, 0);

      // Kill the bg task, then simulate maxTurnsReached -> posts [worker_stopped] waking ONLY @orchestrator (NOT coder2!)
      taskManager.killTask(bgTaskId);
      bgTaskId = null;

      woken.length = 0;
      runOptionsBySession.get(coder2.sessionId)?.onFinished?.({
        sessionId: coder2.sessionId,
        runId: "r-max",
        status: "aborted",
        aborted: true,
        manualAbort: false,
        maxTurnsReached: true,
        error: "Reached maxTurns limit (25)",
        assistantText: "",
        toolCount: 25,
      });
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(woken.length, 1);
      assert.equal(woken[0]?.sessionId, orchId);
      assert.match(woken[0]?.text ?? "", /Worker coder2 ended/);
      assert.doesNotMatch(woken[0]?.text ?? "", /@coder2/);
    } finally {
      if (bgTaskId) taskManager.killTask(bgTaskId);
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
