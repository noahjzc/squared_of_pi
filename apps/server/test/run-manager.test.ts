import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { ChatStreamEvent, GlobalRunEvent } from "@squared-of-pi/shared";
import {
  createNewSession,
  deleteSession,
  getOrOpenSession,
  getWorkspaceInfo,
  setWorkspaceProjects,
} from "../src/pi-runtime.js";
import {
  RunConflictError,
  RunManager,
  type RunnableSession,
  runManager,
} from "../src/run-manager.js";

class FakeSession implements RunnableSession {
  readonly sessionId: string;
  readonly model = { provider: "test", id: "fake-model" };
  readonly messages: unknown[] = [];
  aborted = false;
  private listeners = new Set<(event: AgentSessionEvent) => void>();
  private resolvePrompt: (() => void) | null = null;
  private rejectPrompt: ((err: Error) => void) | null = null;

  constructor(sessionId: string) {
    this.sessionId = sessionId;
  }

  subscribe(listener: (event: AgentSessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: AgentSessionEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  prompt(_text: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.resolvePrompt = resolve;
      this.rejectPrompt = reject;
    });
  }

  async followUp(_text: string): Promise<void> {}

  finish(): void {
    this.resolvePrompt?.();
    this.resolvePrompt = null;
    this.rejectPrompt = null;
  }

  fail(err: Error): void {
    this.rejectPrompt?.(err);
    this.resolvePrompt = null;
    this.rejectPrompt = null;
  }

  async abort(): Promise<void> {
    this.aborted = true;
    this.finish();
  }
}

describe("RunManager background execution & concurrency", () => {
  it("runs two different sessions concurrently without blocking each other", async () => {
    const manager = new RunManager();
    const s1 = new FakeSession("sess-a");
    const s2 = new FakeSession("sess-b");

    const globalEvents: GlobalRunEvent[] = [];
    const unsubGlobal = manager.subscribeGlobalRuns((e) =>
      globalEvents.push(e),
    );

    const run1 = manager.startRun(s1, "task A");
    const run2 = manager.startRun(s2, "task B");

    assert.ok(run1);
    assert.ok(run2);
    assert.notEqual(run1, run2);
    assert.equal(manager.isSessionRunning("sess-a"), true);
    assert.equal(manager.isSessionRunning("sess-b"), true);

    s1.emit({
      type: "message_update",
      message: {} as never,
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "A1" } as never,
    });
    s2.emit({
      type: "message_update",
      message: {} as never,
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "B1" } as never,
    });

    // Finish s2 first while s1 stays running
    s2.finish();
    await manager.waitForRun("sess-b");

    assert.equal(manager.isSessionRunning("sess-b"), false);
    assert.equal(manager.getRunSummary("sess-b")?.status, "done");
    assert.equal(manager.isSessionRunning("sess-a"), true);

    s1.finish();
    await manager.waitForRun("sess-a");

    assert.equal(manager.isSessionRunning("sess-a"), false);
    assert.equal(manager.getRunSummary("sess-a")?.status, "done");
    assert.ok(
      globalEvents.some(
        (e) =>
          e.type === "run_update" &&
          e.sessionId === "sess-b" &&
          e.runState.status === "done",
      ),
    );
    unsubGlobal();
  });

  it("rejects starting a second concurrent run on the same session with RunConflictError", async () => {
    const manager = new RunManager();
    const s1 = new FakeSession("sess-conflict");

    manager.startRun(s1, "first prompt");
    assert.throws(
      () => manager.startRun(s1, "second prompt"),
      (err) => err instanceof RunConflictError,
    );

    s1.finish();
    await manager.waitForRun("sess-conflict");

    // Once finished, a new run on the same session succeeds
    const nextRun = manager.startRun(s1, "third prompt");
    assert.ok(nextRun);
    s1.finish();
    await manager.waitForRun("sess-conflict");
  });

  it("detaching all SSE subscribers NEVER aborts the run and re-attaching receives accurate run_snapshot", async () => {
    const manager = new RunManager({
      extractMessages: () => [],
      formatToolArgs: (a) => (typeof a === "string" ? a : JSON.stringify(a)),
      formatToolResult: (r) => (typeof r === "string" ? r : JSON.stringify(r)),
    });
    const s1 = new FakeSession("sess-reconnect");
    manager.startRun(s1, "analyze codebase");

    const firstViewerEvents: ChatStreamEvent[] = [];
    const detachFirst = manager.attachSessionStream("sess-reconnect", (e) =>
      firstViewerEvents.push(e),
    );
    assert.equal(firstViewerEvents[0]?.type, "run_snapshot");

    // Simulate thinking + tool execution + partial text
    s1.emit({
      type: "message_update",
      message: {} as never,
      assistantMessageEvent: {
        type: "thinking_delta",
        contentIndex: 0,
        delta: "inspecting files...",
      } as never,
    });
    s1.emit({
      type: "tool_execution_start",
      toolCallId: "tc-1",
      toolName: "repo_map",
      args: { path: "." },
    } as never);

    // Detach ALL viewers (simulates user switching sessions or closing tab)
    detachFirst();
    assert.equal(s1.aborted, false);
    assert.equal(manager.isSessionRunning("sess-reconnect"), true);

    // More work happens while zero viewers are attached
    s1.emit({
      type: "tool_execution_end",
      toolCallId: "tc-1",
      toolName: "repo_map",
      isError: false,
      result: "ok",
      durationMs: 42,
    } as never);
    s1.emit({
      type: "message_update",
      message: {} as never,
      assistantMessageEvent: {
        type: "text_delta",
        contentIndex: 1,
        delta: "Here is the summary",
      } as never,
    });

    // Re-attach a new viewer -> must immediately get exact accumulated run_snapshot
    const secondViewerEvents: ChatStreamEvent[] = [];
    const detachSecond = manager.attachSessionStream("sess-reconnect", (e) =>
      secondViewerEvents.push(e),
    );

    const snapshot = secondViewerEvents[0];
    assert.equal(snapshot?.type, "run_snapshot");
    if (snapshot?.type === "run_snapshot") {
      assert.equal(snapshot.userPrompt, "analyze codebase");
      assert.equal(snapshot.phase, "responding");
      assert.equal(snapshot.assistant.thinking, "inspecting files...");
      assert.equal(snapshot.assistant.content, "Here is the summary");
      assert.equal(snapshot.assistant.tools?.length, 1);
      assert.equal(snapshot.assistant.tools?.[0]?.status, "done");
      assert.equal(snapshot.assistant.tools?.[0]?.toolName, "repo_map");
    }

    // Explicit abort stops the run cleanly
    const aborted = await manager.abortSessionRun("sess-reconnect");
    assert.equal(aborted, true);
    assert.equal(s1.aborted, true);
    await manager.waitForRun("sess-reconnect");
    assert.equal(manager.getRunSummary("sess-reconnect")?.status, "aborted");
    assert.equal(
      secondViewerEvents[secondViewerEvents.length - 1]?.type,
      "done",
    );
    detachSecond();
  });

  it("setWorkspaceProjects does NOT dispose an actively running session", async () => {
    const originalWorkspace = getWorkspaceInfo();
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-run-ws-"));
    const dirA = path.join(tmpRoot, "proj-a");
    const dirB = path.join(tmpRoot, "proj-b");
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });

    let createdSessionId: string | null = null;
    try {
      await setWorkspaceProjects({ projects: [dirA] });
      const { session } = await createNewSession();
      createdSessionId = session.sessionId;

      let releasePrompt!: () => void;
      let wasAborted = false;
      const origPrompt = session.prompt.bind(session);
      const origAbort = session.abort.bind(session);

      // Stub prompt/abort on this test session to simulate an in-flight run
      (session as unknown as { prompt: () => Promise<void> }).prompt = () =>
        new Promise<void>((resolve) => {
          releasePrompt = resolve;
        });
      (session as unknown as { abort: () => Promise<void> }).abort =
        async () => {
          wasAborted = true;
          releasePrompt?.();
        };

      runManager.startRun(session, "long running background job");
      assert.equal(runManager.isSessionRunning(createdSessionId), true);

      // Switch workspace to dirB while session in dirA is actively running
      await setWorkspaceProjects({ projects: [dirB] });

      assert.equal(wasAborted, false);
      assert.equal(runManager.isSessionRunning(createdSessionId), true);
      const stillCached = await getOrOpenSession(createdSessionId);
      assert.equal(stillCached, session);

      // Cleanly finish the simulated run and restore methods
      releasePrompt();
      await runManager.waitForRun(createdSessionId);
      assert.equal(runManager.getRunSummary(createdSessionId)?.status, "done");

      (session as unknown as { prompt: typeof origPrompt }).prompt = origPrompt;
      (session as unknown as { abort: typeof origAbort }).abort = origAbort;
    } finally {
      if (createdSessionId) {
        await deleteSession(createdSessionId);
      }
      await setWorkspaceProjects({
        projects: originalWorkspace.projects.map((p) => p.path),
      });
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
