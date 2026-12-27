import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { listMcpServers, updateUserMcpServer } from "../src/mcp-config.js";

describe("mcp-config parsing, secret redaction, and safe patching", () => {
  it("parses HTTP and stdio servers, redacts all secrets/headers/env, and maps discovered tools", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-cfg-test-"));
    const userCfg = path.join(tmp, "mcp.json");
    const wsDir = path.join(tmp, "repo");
    fs.mkdirSync(wsDir, { recursive: true });

    try {
      fs.writeFileSync(
        userCfg,
        JSON.stringify(
          {
            mcpServers: {
              cocrew: {
                url: "https://user:pass@cocrew.example.com/mcp?token=SUPER_SECRET",
                headers: { "X-API-Key": "sk-secret-api-key-12345" },
                exposure: "deferred",
                description: "CoCrew MCP",
              },
              localtool: {
                command: "/usr/local/bin/my-mcp-bin",
                args: ["--api-key", "ANOTHER_SECRET"],
                env: { SECRET_TOKEN: "env-secret-999" },
                exposure: "direct",
                enabled: false,
              },
            },
          },
          null,
          2,
        ),
      );

      const res = listMcpServers(
        wsDir,
        [
          "read",
          "tool_search",
          "mcp__cocrew__list_work_items",
          "mcp__cocrew__get_issue",
        ],
        userCfg,
      );

      assert.equal(res.servers.length, 2);

      // Verify zero secrets appear anywhere in serialized response
      const serialized = JSON.stringify(res);
      assert.doesNotMatch(serialized, /SUPER_SECRET/);
      assert.doesNotMatch(serialized, /sk-secret-api-key-12345/);
      assert.doesNotMatch(serialized, /ANOTHER_SECRET/);
      assert.doesNotMatch(serialized, /env-secret-999/);
      assert.doesNotMatch(serialized, /user:pass/);

      const cocrew = res.servers.find((s) => s.name === "cocrew")!;
      assert.equal(cocrew.transport, "http");
      assert.equal(cocrew.target, "https://cocrew.example.com/mcp");
      assert.equal(cocrew.enabled, true);
      assert.equal(cocrew.exposure, "deferred");
      assert.deepEqual(cocrew.tools, ["get_issue", "list_work_items"]);

      const local = res.servers.find((s) => s.name === "localtool")!;
      assert.equal(local.transport, "stdio");
      assert.equal(local.target, "my-mcp-bin");
      assert.equal(local.enabled, false);
      assert.equal(local.exposure, "direct");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("updates enabled/exposure while preserving headers and enforcing 0o600 permissions", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-cfg-patch-"));
    const userCfg = path.join(tmp, "mcp.json");

    try {
      fs.writeFileSync(
        userCfg,
        JSON.stringify(
          {
            mcpServers: {
              cocrew: {
                url: "https://cocrew.example.com/mcp",
                headers: { "X-API-Key": "keep-this-intact" },
                exposure: "deferred",
              },
            },
          },
          null,
          2,
        ),
      );

      updateUserMcpServer("cocrew", { enabled: false, exposure: "direct" }, userCfg);

      const raw = JSON.parse(fs.readFileSync(userCfg, "utf8")) as {
        mcpServers: Record<string, Record<string, unknown>>;
      };
      assert.equal(raw.mcpServers.cocrew?.enabled, false);
      assert.equal(raw.mcpServers.cocrew?.exposure, "direct");
      assert.deepEqual(raw.mcpServers.cocrew?.headers, {
        "X-API-Key": "keep-this-intact",
      });
      assert.equal(fs.statSync(userCfg).mode & 0o777, 0o600);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
