import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  detectWorkspaceStack,
  getBuiltinSkillsDir,
  matchWorkspaceSkills,
} from "../src/skill-matcher.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

describe("detectWorkspaceStack & matchWorkspaceSkills", () => {
  it("detects React and Tailwind in squared_of_pi workspace and excludes unrelated skills", () => {
    const stack = detectWorkspaceStack(REPO_ROOT);
    assert.ok(stack.includes("react"), `expected react in ${stack}`);
    assert.ok(stack.includes("tailwindcss"), `expected tailwindcss in ${stack}`);
    assert.ok(!stack.includes("kotlin"), "should not detect kotlin");
    assert.ok(!stack.includes("gitea"), "should not detect gitea on github repo");

    const res = matchWorkspaceSkills(REPO_ROOT, [
      {
        name: "vercel-react-best-practices",
        description: "React best practices",
        filePath: "/home/user/.agents/skills/vercel-react-best-practices/SKILL.md",
      },
      {
        name: "cyberbrick",
        description: "Hardware robotics",
        filePath: "/home/user/.agents/skills/cyberbrick/SKILL.md",
      },
      {
        name: "gitea-gt",
        description: "Gitea CLI",
        filePath: path.join(getBuiltinSkillsDir(), "gitea-gt/SKILL.md"),
      },
    ]);

    const reactSkill = res.skills.find((s) => s.name === "vercel-react-best-practices");
    const cyberSkill = res.skills.find((s) => s.name === "cyberbrick");
    const giteaSkill = res.skills.find((s) => s.name === "gitea-gt");

    assert.equal(reactSkill?.enabled, true);
    assert.equal(reactSkill?.autoMatched, true);
    assert.equal(reactSkill?.matchReason, "detected: react");

    assert.equal(cyberSkill?.enabled, false);
    assert.equal(cyberSkill?.autoMatched, false);

    assert.equal(giteaSkill?.source, "builtin");
    assert.equal(giteaSkill?.enabled, false);
  });

  it("detects Kotlin / Wow / CoSec / CoSId / CoCache / Fluent-Assert from build.gradle.kts", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "skill-matcher-jvm-"));
    try {
      fs.writeFileSync(
        path.join(tmp, "build.gradle.kts"),
        [
          'plugins { kotlin("jvm") version "2.0.0" }',
          "dependencies {",
          '  implementation("me.ahoo.wow:wow-core:5.0.0")',
          '  implementation("me.ahoo.cosec:cosec-spring-boot-starter:2.0.0")',
          '  implementation("me.ahoo.cosid:cosid-spring-boot-starter:2.0.0")',
          '  implementation("me.ahoo.cocache:cocache-core:2.0.0")',
          '  testImplementation("me.ahoo.test:fluent-assert-core:1.0.0")',
          "}",
        ].join("\n"),
      );

      const stack = detectWorkspaceStack(tmp);
      for (const expected of [
        "kotlin",
        "wow",
        "cosec",
        "cosid",
        "cocache",
        "fluent-assert",
      ]) {
        assert.ok(stack.includes(expected), `missing ${expected} in ${stack}`);
      }

      const res = matchWorkspaceSkills(tmp, [
        { name: "wow-develop", description: "Wow", filePath: "/s/wow/SKILL.md" },
        { name: "cosec-integration", description: "CoSec", filePath: "/s/cosec/SKILL.md" },
        { name: "antd", description: "AntD", filePath: "/s/antd/SKILL.md" },
      ]);

      assert.equal(res.skills.find((s) => s.name === "wow-develop")?.enabled, true);
      assert.equal(res.skills.find((s) => s.name === "cosec-integration")?.enabled, true);
      assert.equal(res.skills.find((s) => s.name === "antd")?.enabled, false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("detects Gitea remote from .git/config, auto-enables project-local skills, and respects manual overrides", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "skill-matcher-gitea-"));
    try {
      fs.mkdirSync(path.join(tmp, ".git"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, ".git/config"),
        '[remote "origin"]\n\turl = ssh://git@gitea.company.internal:2222/team/service.git\n',
      );

      const stack = detectWorkspaceStack(tmp);
      assert.ok(stack.includes("gitea"), `expected gitea in ${stack}`);

      const discovered = [
        {
          name: "gitea-gt",
          description: "Gitea CLI",
          filePath: path.join(getBuiltinSkillsDir(), "gitea-gt/SKILL.md"),
        },
        {
          name: "local-helper",
          description: "Project skill",
          filePath: path.join(tmp, ".agents/skills/local-helper/SKILL.md"),
        },
        {
          name: "unrelated",
          description: "Unrelated",
          filePath: "/home/user/.agents/skills/unrelated/SKILL.md",
        },
      ];

      const autoRes = matchWorkspaceSkills(tmp, discovered);
      assert.equal(autoRes.skills.find((s) => s.name === "gitea-gt")?.enabled, true);
      assert.equal(autoRes.skills.find((s) => s.name === "gitea-gt")?.matchReason, "detected: gitea");
      assert.equal(autoRes.skills.find((s) => s.name === "local-helper")?.enabled, true);
      assert.equal(autoRes.skills.find((s) => s.name === "local-helper")?.matchReason, "project-local");
      assert.equal(autoRes.skills.find((s) => s.name === "unrelated")?.enabled, false);

      // Manual override disables gitea-gt and enables unrelated
      const manualRes = matchWorkspaceSkills(tmp, discovered, new Set(["unrelated"]));
      assert.equal(manualRes.skills.find((s) => s.name === "gitea-gt")?.enabled, false);
      assert.equal(manualRes.skills.find((s) => s.name === "unrelated")?.enabled, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("detects frontend crm-ui/finance-ui stack tags and maps them to real skill names", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "skill-matcher-fe-"));
    try {
      fs.writeFileSync(
        path.join(tmp, "package.json"),
        JSON.stringify(
          {
            name: "crm-ui-fixture",
            dependencies: {
              react: "^19.0.0",
              "react-dom": "^19.0.0",
              tailwindcss: "^4.0.0",
              "@base-ui/react": "^1.0.0",
              "react-hook-form": "^7.54.0",
              "@ahoo-wang/wow-client": "^1.0.0",
              "@ahoo-wang/wow-view-engine": "^1.0.0",
              "@ahoo-wang/fetcher": "^1.0.0",
              "@ahoo-wang/fetcher-react": "^1.0.0",
              "@ahoo-wang/fetcher-decorator": "^1.0.0",
              "@ahoo-wang/fetcher-eventbus": "^1.0.0",
              "@ahoo-wang/fetcher-storage": "^1.0.0",
              "@ahoo-wang/fetcher-eventstream": "^1.0.0",
              "@ahoo-wang/fetcher-openai": "^1.0.0",
              "@ahoo-wang/fetcher-openapi": "^1.0.0",
              "@linyi/saas-auth-cosec-fetcher": "^1.0.0",
            },
            devDependencies: {
              vite: "^6.0.0",
            },
          },
          null,
          2,
        ),
      );

      const stack = detectWorkspaceStack(tmp);
      for (const expected of [
        "react",
        "tailwindcss",
        "base-ui",
        "react-hook-form",
        "vite",
        "wow-client",
        "wow-view-engine",
        "fetcher",
        "fetcher-react",
        "fetcher-decorator",
        "fetcher-eventbus",
        "fetcher-storage",
        "fetcher-eventstream",
        "fetcher-openai",
        "fetcher-openapi",
        "cosec-fetcher",
      ]) {
        assert.ok(stack.includes(expected), `missing ${expected} in ${stack}`);
      }

      const expectedSkills = [
        "vercel-react-best-practices",
        "vercel-composition-patterns",
        "ui-ux-pro-max",
        "frontend-design",
        "web-design-guidelines",
        "dynamic-form-usage",
        "chrome-devtools",
        "wow-client",
        "wow-view-definition",
        "wow-view-host",
        "fetcher-integration",
        "fetcher-react-hooks",
        "fetcher-decorator-service",
        "fetcher-eventbus",
        "fetcher-storage",
        "fetcher-llm-streaming",
        "fetcher-openai-client",
        "fetcher-openapi-types",
        "cosec-client",
      ];

      const discovered = [
        ...expectedSkills.map((name) => ({
          name,
          description: name,
          filePath: `/home/user/.gemini/config/plugins/ahoo-skills/skills/${name}/SKILL.md`,
        })),
        {
          name: "cosky-integration",
          description: "CoSky",
          filePath: "/home/user/.gemini/config/plugins/ahoo-skills/skills/cosky-integration/SKILL.md",
        },
        {
          name: "linyi-frontend-memory",
          description: "Unmapped plugin skill",
          filePath: "/home/user/.gemini/config/plugins/migrated-settings/skills/linyi-frontend-memory/SKILL.md",
        },
      ];

      const res = matchWorkspaceSkills(tmp, discovered);
      for (const name of expectedSkills) {
        assert.equal(
          res.skills.find((s) => s.name === name)?.enabled,
          true,
          `expected ${name} to be auto-enabled`,
        );
      }
      assert.equal(
        res.skills.find((s) => s.name === "cosky-integration")?.enabled,
        false,
        "unrelated plugin skill should stay disabled",
      );
      assert.equal(
        res.skills.find((s) => s.name === "linyi-frontend-memory")?.enabled,
        false,
        "unmapped plugin skill should NOT be treated as project-local",
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("detects cosky from JVM build files and maps to cosky-integration", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "skill-matcher-cosky-"));
    try {
      fs.writeFileSync(
        path.join(tmp, "build.gradle.kts"),
        'dependencies { implementation("me.ahoo.cosky:cosky-spring-cloud-starter-discovery:3.0.0") }\n',
      );
      const stack = detectWorkspaceStack(tmp);
      assert.ok(stack.includes("cosky"), `expected cosky in ${stack}`);
      const res = matchWorkspaceSkills(tmp, [
        {
          name: "cosky-integration",
          description: "CoSky",
          filePath: "/s/cosky-integration/SKILL.md",
        },
      ]);
      assert.equal(
        res.skills.find((s) => s.name === "cosky-integration")?.enabled,
        true,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
