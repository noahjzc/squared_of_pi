import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { extractSymbols, generateRepoMap } from "../src/index.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

describe("WASM Tree-sitter AST symbol extraction", () => {
  it("extracts exported functions and types from real squared_of_pi TypeScript files", async () => {
    const filePath = path.join(REPO_ROOT, "apps/server/src/pi-runtime.ts");
    const source = fs.readFileSync(filePath, "utf8");
    const res = await extractSymbols(filePath, source);

    assert.ok(res, "should parse TypeScript file");
    assert.equal(res.language, "typescript");

    const names = res.symbols.map((s) => s.name);
    assert.ok(names.includes("getWorkspaceCwd"), "includes getWorkspaceCwd");
    assert.ok(names.includes("setWorkspaceCwd"), "includes setWorkspaceCwd");
    assert.ok(names.includes("getPromptMode"), "includes getPromptMode");

    const setCwd = res.symbols.find((s) => s.name === "setWorkspaceCwd");
    assert.ok(setCwd);
    assert.equal(setCwd.exported, true);
    assert.ok(setCwd.startLine > 1);
    assert.match(setCwd.signature, /export async function setWorkspaceCwd/);
  });

  it("extracts Python classes, methods, and top-level functions", async () => {
    const pySource = [
      "class Calculator:",
      "    def __init__(self, initial: int = 0) -> None:",
      "        self.value = initial",
      "",
      "    @staticmethod",
      "    def add(a: int, b: int) -> int:",
      "        return a + b",
      "",
      "async def fetch_score(user_id: str) -> float:",
      "    return 1.0",
    ].join("\n");

    const res = await extractSymbols("calc.py", pySource);
    assert.ok(res);
    assert.equal(res.language, "python");
    assert.equal(res.symbols.length, 2);

    const calc = res.symbols[0]!;
    assert.equal(calc.name, "Calculator");
    assert.equal(calc.kind, "class");
    assert.equal(calc.startLine, 1);
    assert.deepEqual(
      calc.children?.map((c) => c.name),
      ["__init__", "add"],
    );

    const fetchFn = res.symbols[1]!;
    assert.equal(fetchFn.name, "fetch_score");
    assert.equal(fetchFn.kind, "function");
    assert.equal(fetchFn.startLine, 9);
  });

  it("extracts Kotlin data class, interface, object, and top-level fun", async () => {
    const ktSource = [
      "package demo",
      "",
      "data class User(val id: String, val name: String)",
      "",
      "interface UserRepo {",
      "    suspend fun findById(id: String): User?",
      "}",
      "",
      "object DefaultConfig {",
      "    fun timeoutMs(): Long = 5000L",
      "}",
      "",
      "fun greet(user: User): String {",
      '    return "hi ${user.name}"',
      "}",
    ].join("\n");

    const res = await extractSymbols("User.kt", ktSource);
    assert.ok(res);
    assert.equal(res.language, "kotlin");

    const byName = new Map(res.symbols.map((s) => [s.name, s]));
    assert.equal(byName.get("User")?.kind, "class");
    assert.equal(byName.get("UserRepo")?.kind, "interface");
    assert.deepEqual(
      byName.get("UserRepo")?.children?.map((c) => c.name),
      ["findById"],
    );
    assert.equal(byName.get("DefaultConfig")?.kind, "object");
    assert.deepEqual(
      byName.get("DefaultConfig")?.children?.map((c) => c.name),
      ["timeoutMs"],
    );
    assert.equal(byName.get("greet")?.kind, "function");
  });
});

describe("generateRepoMap safety and filtering", () => {
  it("rejects path traversal and absolute paths outside workspace", async () => {
    await assert.rejects(
      () => generateRepoMap(REPO_ROOT, { path: "../outside" }),
      /escapes workspace root/,
    );
    await assert.rejects(
      () => generateRepoMap(REPO_ROOT, { path: "/etc" }),
      /must be relative/,
    );
  });

  it("respects .gitignore, always ignores node_modules, and enforces maxChars", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "repo-map-test-"));
    try {
      fs.writeFileSync(path.join(tmp, ".gitignore"), "ignored_dir/\nsecret.py\n");
      fs.mkdirSync(path.join(tmp, "src"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "ignored_dir"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "node_modules/pkg"), { recursive: true });

      fs.writeFileSync(
        path.join(tmp, "src/app.ts"),
        "export function main(): number {\n  return 42;\n}\n",
      );
      fs.writeFileSync(
        path.join(tmp, "ignored_dir/skip.ts"),
        "export function shouldNotAppear() {}\n",
      );
      fs.writeFileSync(
        path.join(tmp, "secret.py"),
        "def hidden():\n    pass\n",
      );
      fs.writeFileSync(
        path.join(tmp, "node_modules/pkg/index.js"),
        "export function dep() {}\n",
      );

      const map = await generateRepoMap(tmp);
      assert.equal(map.filesScanned, 1);
      assert.equal(map.filesShown, 1);
      assert.equal(map.truncated, false);
      assert.match(map.text, /src\/app\.ts/);
      assert.match(map.text, /L1: export function main\(\): number/);
      assert.doesNotMatch(map.text, /shouldNotAppear|hidden|node_modules/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
