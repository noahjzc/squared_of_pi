import "../src/env.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  createNewSession,
  deleteSession,
  getSessionDetail,
  getSessionTree,
  getWorkspaceCwd,
  getWorkspaceProjectPaths,
  listAvailableModels,
  listSessions,
  navigateSessionTree,
  setWorkspaceProjects,
  switchModel,
} from "../src/pi-runtime.js";

describe("Live Model Switcher & Native Session Tree (/tree)", () => {
  it("lists configured available models (including deepseek/deepseek-flash) and switches model live", async () => {
    const prevSessionDir = process.env.PI_SESSION_DIR;
    const tmpSessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-model-test-"));
    process.env.PI_SESSION_DIR = tmpSessionDir;

    try {
      const listed = await listAvailableModels();
      assert.ok(listed.models.length > 0, "should list at least one available model");

      const flash = listed.models.find(
        (m) => m.provider === "deepseek" && m.id === "deepseek-flash",
      );
      assert.ok(flash, "should include deepseek/deepseek-flash");

      // Pick another available model if present, otherwise re-select flash
      const target =
        listed.models.find((m) => !(m.provider === "deepseek" && m.id === "deepseek-flash")) ??
        flash;

      const { session, summary } = await createNewSession();
      const switched = await switchModel(target.provider, target.id, summary.id);
      assert.equal(switched.activeModel, `${target.provider}/${target.id}`);
      assert.equal(
        session.model ? `${session.model.provider}/${session.model.id}` : null,
        `${target.provider}/${target.id}`,
      );

      // Restore deepseek/deepseek-flash
      await switchModel("deepseek", "deepseek-flash", summary.id);
      await deleteSession(summary.id);
    } finally {
      if (prevSessionDir === undefined) delete process.env.PI_SESSION_DIR;
      else process.env.PI_SESSION_DIR = prevSessionDir;
      fs.rmSync(tmpSessionDir, { recursive: true, force: true });
    }
  });

  it("projects session tree and navigates branches via session.navigateTree()", async () => {
    const prevSessionDir = process.env.PI_SESSION_DIR;
    const tmpSessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-tree-test-"));
    process.env.PI_SESSION_DIR = tmpSessionDir;

    try {
      const { session, summary } = await createNewSession();

      // Append a synthetic user -> assistant -> user -> assistant chain directly via SessionManager
      const now = Date.now();
      const u1 = session.sessionManager.appendMessage({
        role: "user",
        content: [{ type: "text", text: "First question" }],
        timestamp: now,
      });
      const a1 = session.sessionManager.appendMessage({
        role: "assistant",
        content: [{ type: "text", text: "First answer" }],
        api: "openai-completions",
        provider: "deepseek",
        model: "deepseek-flash",
        usage: {
          input: 10,
          output: 5,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 15,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: now + 1,
      });
      const u2 = session.sessionManager.appendMessage({
        role: "user",
        content: [{ type: "text", text: "Second question" }],
        timestamp: now + 2,
      });
      const a2 = session.sessionManager.appendMessage({
        role: "assistant",
        content: [{ type: "text", text: "Second answer" }],
        api: "openai-completions",
        provider: "deepseek",
        model: "deepseek-flash",
        usage: {
          input: 20,
          output: 10,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 30,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: now + 3,
      });

      assert.ok(u1 && a1 && u2 && a2);

      const initialTree = await getSessionTree(summary.id);
      assert.ok(initialTree);
      assert.equal(initialTree.leafId, a2);
      assert.ok(initialTree.roots.length >= 1);

      // Navigate back to a1 (branching off before u2/a2)
      const nav = await navigateSessionTree(summary.id, a1, false);
      assert.ok(nav);
      assert.equal(nav.cancelled, false);
      assert.equal(nav.tree.leafId, a1);
      // Active branch should now contain only u1 + a1 (2 messages)
      assert.equal(nav.detail.messages.length, 2);
      assert.equal(nav.detail.messages[1]?.content, "First answer");

      await deleteSession(summary.id);
    } finally {
      if (prevSessionDir === undefined) delete process.env.PI_SESSION_DIR;
      else process.env.PI_SESSION_DIR = prevSessionDir;
      fs.rmSync(tmpSessionDir, { recursive: true, force: true });
    }
  });

  it("lists and opens historical sessions created under different workspaces", async () => {
    const prevSessionDir = process.env.PI_SESSION_DIR;
    const prevProjects = getWorkspaceProjectPaths();
    const tmpSessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-cross-ws-"));
    const wsA = fs.mkdtempSync(path.join(os.tmpdir(), "pi-ws-a-"));
    const wsB = fs.mkdtempSync(path.join(os.tmpdir(), "pi-ws-b-"));
    process.env.PI_SESSION_DIR = tmpSessionDir;

    try {
      await setWorkspaceProjects({ projects: [wsA] });
      const sA = await createNewSession();
      sA.session.sessionManager.appendMessage({
        role: "user",
        content: [{ type: "text", text: "Hello from wsA" }],
        timestamp: Date.now(),
      });

      await setWorkspaceProjects({ projects: [wsB] });
      const sB = await createNewSession();
      sB.session.sessionManager.appendMessage({
        role: "user",
        content: [{ type: "text", text: "Hello from wsB" }],
        timestamp: Date.now() + 1,
      });

      const all = await listSessions();
      const ids = all.map((s) => s.id);
      assert.ok(ids.includes(sA.summary.id), "includes session from wsA");
      assert.ok(ids.includes(sB.summary.id), "includes session from wsB");

      // Open wsA's session while current workspace is wsB — should auto-sync workspace back to wsA
      assert.equal(getWorkspaceCwd(), wsB);
      const detailA = await getSessionDetail(sA.summary.id);
      assert.ok(detailA, "should open wsA session across workspaces");
      assert.equal(detailA.messages[0]?.content, "Hello from wsA");
      assert.equal(getWorkspaceCwd(), wsA);
      assert.deepEqual(getWorkspaceProjectPaths(), [wsA]);

      await deleteSession(sA.summary.id);
      await deleteSession(sB.summary.id);
    } finally {
      await setWorkspaceProjects({ projects: prevProjects });
      if (prevSessionDir === undefined) delete process.env.PI_SESSION_DIR;
      else process.env.PI_SESSION_DIR = prevSessionDir;
      fs.rmSync(tmpSessionDir, { recursive: true, force: true });
      fs.rmSync(wsA, { recursive: true, force: true });
      fs.rmSync(wsB, { recursive: true, force: true });
    }
  });
});
