import "../src/env.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  createNewSession,
  deleteSession,
  getSessionTree,
  listAvailableModels,
  navigateSessionTree,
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
});
