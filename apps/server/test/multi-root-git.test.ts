import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  getWorkspaceGitDiff,
  listDirectoryChildren,
  revertProjectFile,
} from "../src/git-diff.js";
import {
  buildWorkspaceProjectsPromptBlock,
  computeCommonAncestorDir,
} from "../src/pi-runtime.js";

describe("computeCommonAncestorDir & workspace prompt block", () => {
  it("computes exact path for 1 project, common parent for siblings, and outer dir for nested", () => {
    assert.equal(
      computeCommonAncestorDir(["/Users/demo/saas/Finance"]),
      "/Users/demo/saas/Finance",
    );
    assert.equal(
      computeCommonAncestorDir([
        "/Users/demo/saas/Finance",
        "/Users/demo/saas/Procurement",
      ]),
      "/Users/demo/saas",
    );
    assert.equal(
      computeCommonAncestorDir([
        "/Users/demo/saas/Finance",
        "/Users/demo/saas/Finance/domain",
      ]),
      "/Users/demo/saas/Finance",
    );
  });

  it("emits <workspace_projects> only when multiple projects are selected", () => {
    const single = buildWorkspaceProjectsPromptBlock([
      {
        path: "/saas/Finance",
        name: "Finance",
        relativePath: ".",
        stack: ["kotlin", "wow"],
      },
    ]);
    assert.equal(single, "");

    const multi = buildWorkspaceProjectsPromptBlock([
      {
        path: "/saas/Finance",
        name: "Finance",
        relativePath: "Finance",
        stack: ["kotlin", "wow"],
      },
      {
        path: "/saas/Procurement",
        name: "Procurement",
        relativePath: "Procurement",
        stack: ["kotlin", "wow"],
      },
    ]);
    assert.match(multi, /<workspace_projects>/);
    assert.match(multi, /Finance \(path: "Finance", stack: kotlin, wow\)/);
    assert.match(multi, /Procurement \(path: "Procurement", stack: kotlin, wow\)/);
  });
});

describe("git-diff & safe revertProjectFile", () => {
  it("detects modified and untracked files, safely reverts both, and blocks traversal/unauthorized repos", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "multi-root-git-"));
    const repoDir = path.join(tmpRoot, "svc-a");
    fs.mkdirSync(repoDir, { recursive: true });

    try {
      execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
      execFileSync("git", ["config", "user.email", "test@example.com"], {
        cwd: repoDir,
      });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir });

      fs.writeFileSync(path.join(repoDir, "hello.txt"), "line1\nline2\n");
      execFileSync("git", ["add", "hello.txt"], { cwd: repoDir });
      execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir });

      // Modify tracked file + create untracked file
      fs.writeFileSync(
        path.join(repoDir, "hello.txt"),
        "line1\nline2-changed\nline3\n",
      );
      fs.writeFileSync(path.join(repoDir, "new.txt"), "brand new\n");

      const children = listDirectoryChildren(tmpRoot);
      assert.equal(children.children.length, 1);
      assert.equal(children.children[0]?.name, "svc-a");
      assert.equal(children.children[0]?.isGitRepo, true);

      const diffRes = await getWorkspaceGitDiff([
        {
          path: repoDir,
          name: "svc-a",
          relativePath: "svc-a",
          stack: [],
        },
      ]);
      assert.equal(diffRes.totalFiles, 2);
      const proj = diffRes.projects[0]!;
      assert.equal(proj.isGitRepo, true);
      assert.equal(proj.branch, "main");

      const mod = proj.files.find((f) => f.path === "hello.txt");
      const untracked = proj.files.find((f) => f.path === "new.txt");
      assert.equal(mod?.status, "modified");
      assert.ok((mod?.additions ?? 0) >= 1);
      assert.equal(untracked?.status, "untracked");
      assert.match(untracked?.diff ?? "", /\+brand new/);

      // Security checks: reject path traversal, absolute path, and unauthorized project
      await assert.rejects(
        () => revertProjectFile([repoDir], repoDir, "../escape.txt"),
        /escapes project root/,
      );
      await assert.rejects(
        () => revertProjectFile([repoDir], repoDir, "/etc/passwd"),
        /must be relative/,
      );
      await assert.rejects(
        () => revertProjectFile([repoDir], tmpRoot, "svc-a/hello.txt"),
        /not in active workspace/,
      );

      // Revert tracked modified file
      await revertProjectFile([repoDir], repoDir, "hello.txt");
      assert.equal(
        fs.readFileSync(path.join(repoDir, "hello.txt"), "utf8"),
        "line1\nline2\n",
      );

      // Revert untracked file
      await revertProjectFile([repoDir], repoDir, "new.txt");
      assert.equal(fs.existsSync(path.join(repoDir, "new.txt")), false);

      const cleanDiff = await getWorkspaceGitDiff([
        {
          path: repoDir,
          name: "svc-a",
          relativePath: "svc-a",
          stack: [],
        },
      ]);
      assert.equal(cleanDiff.totalFiles, 0);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
