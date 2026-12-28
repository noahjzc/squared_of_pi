import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import {
  createNewSession,
  deleteSession,
  extractChatMessages,
  listSessions,
  renameSession,
  searchWorkspaceFiles,
} from "../src/pi-runtime.js";
import { validateChatImages } from "../src/run-manager.js";

describe("Workspace file search, session rename, and user image attachments", () => {
  it("renameSession persists custom title across listSessions()", async () => {
    const { session } = await createNewSession();
    const id = session.sessionId;
    try {
      const renamed = await renameSession(id, "重构结算聚合根");
      assert.ok(renamed);
      assert.equal(renamed.title, "重构结算聚合根");

      const all = await listSessions();
      const found = all.find((s) => s.id === id);
      assert.ok(found);
      assert.equal(found.title, "重构结算聚合根");

      await assert.rejects(() => renameSession(id, "   "), /不能为空/);
      await assert.rejects(
        () => renameSession(id, "a".repeat(81)),
        /不能超过 80/,
      );
    } finally {
      await deleteSession(id);
    }
  });

  it("searchWorkspaceFiles skips .git/node_modules/binaries and matches queries case-insensitively", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-files-search-"));
    try {
      fs.mkdirSync(path.join(tmpRoot, "src", "domain"), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, ".git", "objects"), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, "node_modules", "pkg"), {
        recursive: true,
      });

      fs.writeFileSync(
        path.join(tmpRoot, "src", "domain", "OrderAggregate.kt"),
        "class OrderAggregate",
      );
      fs.writeFileSync(path.join(tmpRoot, "src", "App.tsx"), "export {}");
      fs.writeFileSync(path.join(tmpRoot, "logo.png"), "fake-png");
      fs.writeFileSync(path.join(tmpRoot, ".git", "config"), "[core]");
      fs.writeFileSync(
        path.join(tmpRoot, "node_modules", "pkg", "index.js"),
        "module.exports = {}",
      );

      const all = searchWorkspaceFiles(tmpRoot, [tmpRoot], "", 40);
      assert.deepEqual(all.files, [
        "src/App.tsx",
        "src/domain/OrderAggregate.kt",
      ]);

      const filtered = searchWorkspaceFiles(tmpRoot, [tmpRoot], "orderagg", 40);
      assert.deepEqual(filtered.files, ["src/domain/OrderAggregate.kt"]);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("extractChatMessages preserves user image attachments and validateChatImages enforces limits", () => {
    const fakeSession = {
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "看这张报错截图" },
            { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
          ],
        },
      ],
    } as unknown as AgentSession;

    const extracted = extractChatMessages(fakeSession);
    assert.equal(extracted.length, 1);
    assert.equal(extracted[0]?.content, "看这张报错截图");
    assert.deepEqual(extracted[0]?.images, [
      { data: "iVBORw0KGgo=", mimeType: "image/png" },
    ]);

    // Validation checks
    const ok = validateChatImages([
      { data: "iVBORw0KGgo=", mimeType: "image/png", name: "err.png" },
    ]);
    assert.equal(ok?.length, 1);

    assert.throws(
      () =>
        validateChatImages([
          { data: "abc", mimeType: "image/svg+xml" },
        ]),
      /Unsupported image type/,
    );
    assert.throws(
      () =>
        validateChatImages([
          { data: "a", mimeType: "image/png" },
          { data: "b", mimeType: "image/png" },
          { data: "c", mimeType: "image/png" },
          { data: "d", mimeType: "image/png" },
          { data: "e", mimeType: "image/png" },
        ]),
      /Too many images/,
    );
  });
});
