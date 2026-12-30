import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import {
  createNewSession,
  deleteSession,
  getOrOpenSession,
  getWorkspaceInfo,
  listSessions,
  setWorkspaceProjects,
} from "../src/pi-runtime.js";
import {
  RunManager,
  type RunnableSession,
  runManager,
} from "../src/run-manager.js";
import {
  extractSubagentMetadataFromEntries,
  resolveSubagentProjects,
  SUBAGENT_CUSTOM_ENTRY_TYPE,
  subagentManager,
} from "../src/subagent-manager.js";

class TurnEmittingSession implements RunnableSession {
  readonly sessionId: string;
  readonly model = { provider: "test", id: "mock" };
  readonly messages: unknown[] = [];
  aborted = false;
  private listeners = new Set<(e: AgentSessionEvent) => void>();
  private resolvePrompt: (() => void) | null = null;

  constructor(sessionId: string) {
    this.sessionId = sessionId;
  }

  subscribe(listener: (e: AgentSessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emitTurnStart(): void {
    for (const l of this.listeners) {
      l({ type: "turn_start" } as AgentSessionEvent);
    }
  }

  prompt(_text: string): Promise<void> {
    return new Promise<void>((resolve) => {
      this.resolvePrompt = resolve;
    });
  }

  async followUp(_text: string): Promise<void> {}

  finish(): void {
    this.resolvePrompt?.();
    this.resolvePrompt = null;
  }

  async abort(): Promise<void> {
    this.aborted = true;
    this.finish();
  }
}

describe("Subagents: role tool isolation, guardrails, wakeup, and cascade delete", () => {
  it("enforces strict tool boundaries for research, verifier, coder, and depth <= 1", async () => {
    const originalWorkspace = getWorkspaceInfo();
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagents-"));
    const projA = path.join(tmpRoot, "proj-a");
    fs.mkdirSync(projA, { recursive: true });

    let parentId: string | null = null;
    try {
      await setWorkspaceProjects({ projects: [projA] });
      const { session: parent } = await createNewSession();
      parentId = parent.sessionId;

      // Root session (depth=0) has subagent tools
      const rootTools = new Set(parent.getActiveToolNames());
      assert.equal(rootTools.has("spawn_subagent"), true);
      assert.equal(rootTools.has("message_subagent"), true);
      assert.equal(rootTools.has("manage_subagents"), true);

      // Stub parent prompt so reactive wakeup doesn't make real LLM calls
      const wakeupNotifications: string[] = [];
      (parent as unknown as { prompt: (t: string) => Promise<void> }).prompt =
        async (t: string) => {
          wakeupNotifications.push(t);
        };

      // Spawn research, verifier, coder subagents (abort immediately after checking tools)
      const researchRes = await subagentManager.spawnSubagent(parentId, {
        role: "research",
        title: "Read-only research",
        prompt: "inspect",
      });
      await subagentManager.killSubagent(parentId, researchRes.subagentId);
      await runManager.waitForRun(researchRes.subagentId);

      const researchSession = await getOrOpenSession(researchRes.subagentId);
      assert.ok(researchSession);
      const researchTools = new Set(researchSession.getActiveToolNames());
      assert.equal(researchTools.has("read"), true);
      assert.equal(researchTools.has("repo_map"), true);
      assert.equal(researchTools.has("web_fetch"), true);
      assert.equal(researchTools.has("web_search"), true);
      assert.equal(researchTools.has("write"), false);
      assert.equal(researchTools.has("edit"), false);
      assert.equal(researchTools.has("bash"), false);
      assert.equal(researchTools.has("spawn_subagent"), false);
      assert.equal(researchTools.has("run_background_task"), false);

      // Verify JSONL persistence of squared_of_pi:subagent custom entry
      const jsonlMeta = extractSubagentMetadataFromEntries(
        researchSession.sessionManager.getEntries(),
      );
      assert.ok(jsonlMeta);
      assert.equal(jsonlMeta.parentSessionId, parentId);
      assert.equal(jsonlMeta.role, "research");
      assert.equal(jsonlMeta.title, "Read-only research");
      assert.equal(jsonlMeta.depth, 1);
      assert.ok(
        researchSession.sessionManager
          .getEntries()
          .some(
            (e) =>
              e.type === "custom" &&
              e.customType === SUBAGENT_CUSTOM_ENTRY_TYPE,
          ),
      );

      // Depth <= 1 guardrail: subagent cannot spawn further subagents
      await assert.rejects(
        () =>
          subagentManager.spawnSubagent(researchRes.subagentId, {
            role: "research",
            title: "Nested",
            prompt: "should fail",
          }),
        /depth limit/,
      );

      // Verifier: read + bash + repo_map + background tasks + MCP tool_search, strictly NO edit/write/spawn_subagent
      const verifierRes = await subagentManager.spawnSubagent(parentId, {
        role: "verifier",
        title: "Independent verifier",
        prompt: "verify",
      });
      await subagentManager.killSubagent(parentId, verifierRes.subagentId);
      await runManager.waitForRun(verifierRes.subagentId);

      const verifierSession = await getOrOpenSession(verifierRes.subagentId);
      assert.ok(verifierSession);
      const verifierTools = new Set(verifierSession.getActiveToolNames());
      assert.equal(verifierTools.has("read"), true);
      assert.equal(verifierTools.has("bash"), true);
      assert.equal(verifierTools.has("repo_map"), true);
      assert.equal(verifierTools.has("web_fetch"), true);
      assert.equal(verifierTools.has("web_search"), true);
      assert.equal(verifierTools.has("run_background_task"), true);
      assert.equal(verifierTools.has("manage_background_task"), true);
      assert.equal(verifierTools.has("tool_search"), true);
      assert.equal(verifierTools.has("edit"), false);
      assert.equal(verifierTools.has("write"), false);
      assert.equal(verifierTools.has("spawn_subagent"), false);

      // Coder: read + bash + edit + write, strictly NO spawn_subagent
      const coderRes = await subagentManager.spawnSubagent(parentId, {
        role: "coder",
        title: "Focused coder",
        prompt: "code",
      });
      await subagentManager.killSubagent(parentId, coderRes.subagentId);
      await runManager.waitForRun(coderRes.subagentId);

      const coderSession = await getOrOpenSession(coderRes.subagentId);
      assert.ok(coderSession);
      const coderTools = new Set(coderSession.getActiveToolNames());
      assert.equal(coderTools.has("read"), true);
      assert.equal(coderTools.has("bash"), true);
      assert.equal(coderTools.has("edit"), true);
      assert.equal(coderTools.has("write"), true);
      assert.equal(coderTools.has("spawn_subagent"), false);

      // listSessions() includes parentSessionId and subagentRole
      const all = await listSessions();
      const listedResearch = all.find((s) => s.id === researchRes.subagentId);
      assert.ok(listedResearch);
      assert.equal(listedResearch.parentSessionId, parentId);
      assert.equal(listedResearch.subagentRole, "research");
      assert.equal(listedResearch.subagentTitle, "Read-only research");

      // Reactive wakeup on completion via messageSubagent (stub child prompt)
      (
        researchSession as unknown as { prompt: (t: string) => Promise<void> }
      ).prompt = async () => {
        // Resolve immediately to simulate completed subagent turn
      };
      await subagentManager.messageSubagent(
        parentId,
        researchRes.subagentId,
        "follow up",
      );
      await runManager.waitForRun(researchRes.subagentId);
      await runManager.waitForRun(parentId);
      assert.equal(wakeupNotifications.length, 1);
      assert.match(wakeupNotifications[0] ?? "", /\[Subagent Finished\]/);

      // Cascade delete: deleting parent also deletes all 3 child subagents
      await deleteSession(parentId);
      parentId = null;

      const afterDelete = await listSessions();
      assert.equal(
        afterDelete.some((s) => s.id === researchRes.subagentId),
        false,
      );
      assert.equal(
        afterDelete.some((s) => s.id === verifierRes.subagentId),
        false,
      );
      assert.equal(
        afterDelete.some((s) => s.id === coderRes.subagentId),
        false,
      );
    } finally {
      if (parentId) {
        await deleteSession(parentId);
      }
      await setWorkspaceProjects({
        projects: originalWorkspace.projects.map((p) => p.path),
      });
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("enforces maxTurns guardrail cleanly and reports maxTurnsReached", async () => {
    const rm = new RunManager();
    const session = new TurnEmittingSession("sess-maxturns");

    let finishResult: {
      maxTurnsReached: boolean;
      error?: string;
      manualAbort: boolean;
    } | null = null;

    rm.startRun(session, "looping task", {
      maxTurns: 2,
      onFinished: (res) => {
        finishResult = {
          maxTurnsReached: res.maxTurnsReached,
          error: res.error,
          manualAbort: res.manualAbort,
        };
      },
    });

    session.emitTurnStart(); // turn 1
    assert.equal(session.aborted, false);
    session.emitTurnStart(); // turn 2
    assert.equal(session.aborted, false);
    session.emitTurnStart(); // turn 3 -> exceeds maxTurns=2 -> aborts cleanly

    await rm.waitForRun("sess-maxturns");
    assert.equal(session.aborted, true);
    const res = finishResult as {
      maxTurnsReached: boolean;
      error?: string;
      manualAbort: boolean;
    } | null;
    assert.ok(res);
    assert.equal(res.maxTurnsReached, true);
    assert.equal(res.manualAbort, false);
    assert.match(res.error ?? "", /Reached maxTurns limit \(2\)/);
  });

  it("rejects subagent project scoping that escapes parent workspace", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sub-scope-"));
    const projA = path.join(tmpRoot, "Finance");
    fs.mkdirSync(projA, { recursive: true });

    try {
      const ok = resolveSubagentProjects(tmpRoot, [projA], ["Finance"]);
      assert.deepEqual(ok, [fs.realpathSync(projA)]);

      assert.throws(
        () => resolveSubagentProjects(projA, [projA], [".."]),
        /escapes parent workspace/,
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
