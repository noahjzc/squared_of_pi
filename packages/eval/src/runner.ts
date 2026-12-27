import "./env.js";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  type AgentSessionEvent,
  createAgentSession,
  DefaultResourceLoader,
  getAgentDir,
  type InlineExtension,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import {
  type CodingPromptMode,
  transformCodingSystemPrompt,
} from "@squared-of-pi/shared";
import { createRepoMapTool } from "@squared-of-pi/tools";
import {
  cleanupSandbox,
  DEFAULT_SUITE,
  prepareSandbox,
  type SuiteName,
  SUITES,
  type TaskSandbox,
  verifyTestHashes,
} from "./tasks.js";

export const PROMPT_MODES: readonly CodingPromptMode[] = [
  "default",
  "coding-preamble",
  "coding-lean",
] as const;

export interface TaskUsage {
  input: number;
  cacheRead: number;
  output: number;
  totalTokens: number;
  cost: number;
}

export type FailReason =
  | "test_tampered"
  | "tests_failed"
  | "grader_timeout"
  | "agent_error";

export interface TaskResult {
  slug: string;
  passed: boolean;
  failReason?: FailReason;
  turns: number;
  toolCalls: number;
  editCalls: number;
  editErrors: number;
  durationMs: number;
  usage: TaskUsage;
  agentError?: string;
  graderOutput: string;
}

export interface EvalSummary {
  total: number;
  passed: number;
  failed: number;
  passRate: number;
  avgTurns: number;
  avgToolCalls: number;
  editCalls: number;
  editErrors: number;
  totalDurationMs: number;
  usage: TaskUsage;
}

export interface EvalReport {
  name: string;
  suite?: string;
  promptMode?: CodingPromptMode;
  withRepoMap?: boolean;
  systemPromptChars?: number;
  timestamp: string;
  model: string;
  summary: EvalSummary;
  tasks: TaskResult[];
}

const GRADER_TIMEOUT_MS = 30_000;
const MAX_GRADER_OUTPUT_CHARS = 8_000;
const RESULTS_DIR = path.resolve(import.meta.dirname, "../results");

interface CliArgs {
  name: string;
  suite: string;
  promptMode: CodingPromptMode;
  withRepoMap: boolean;
  tasks: string[];
}

function isSuiteName(value: string): value is SuiteName {
  return Object.prototype.hasOwnProperty.call(SUITES, value);
}

function isPromptMode(value: string): value is CodingPromptMode {
  return (PROMPT_MODES as readonly string[]).includes(value);
}

function parseArgs(argv: string[]): CliArgs {
  let name: string | undefined;
  let suiteArg: string | undefined;
  let promptModeArg: string | undefined;
  let withRepoMap = false;
  let tasksArg: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--name") {
      name = argv[++i];
    } else if (arg?.startsWith("--name=")) {
      name = arg.slice("--name=".length);
    } else if (arg === "--suite") {
      suiteArg = argv[++i];
    } else if (arg?.startsWith("--suite=")) {
      suiteArg = arg.slice("--suite=".length);
    } else if (arg === "--prompt-mode") {
      promptModeArg = argv[++i];
    } else if (arg?.startsWith("--prompt-mode=")) {
      promptModeArg = arg.slice("--prompt-mode=".length);
    } else if (arg === "--with-repo-map") {
      withRepoMap = true;
    } else if (arg === "--tasks") {
      tasksArg = argv[++i];
    } else if (arg?.startsWith("--tasks=")) {
      tasksArg = arg.slice("--tasks=".length);
    } else if (arg === "--help" || arg === "-h") {
      printUsage();
      process.exit(0);
    }
  }

  if (!name || !name.trim()) {
    printUsage();
    process.exit(1);
  }

  const trimmedName = name.trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(trimmedName)) {
    console.error(
      `Invalid --name "${trimmedName}". Use only letters, numbers, '.', '_', '-'.`,
    );
    process.exit(1);
  }

  const chosenSuite = suiteArg?.trim() || DEFAULT_SUITE;
  if (!isSuiteName(chosenSuite)) {
    console.error(
      `Unknown --suite "${chosenSuite}". Available suites: ${Object.keys(SUITES).join(", ")}`,
    );
    process.exit(1);
  }

  const chosenPromptMode = promptModeArg?.trim() || "default";
  if (!isPromptMode(chosenPromptMode)) {
    console.error(
      `Unknown --prompt-mode "${chosenPromptMode}". Available modes: ${PROMPT_MODES.join(", ")}`,
    );
    process.exit(1);
  }

  const tasks = tasksArg
    ? tasksArg
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [...SUITES[chosenSuite]];

  if (tasks.length === 0) {
    console.error("No tasks specified.");
    process.exit(1);
  }

  return {
    name: trimmedName,
    suite: tasksArg ? "custom" : chosenSuite,
    promptMode: chosenPromptMode,
    withRepoMap,
    tasks,
  };
}

function printUsage(): void {
  const suiteLines = Object.entries(SUITES)
    .map(([k, v]) => `  ${k} (${v.length}): ${v.join(",")}`)
    .join("\n");
  console.log(
    "Usage: tsx src/runner.ts --name <runName> [--suite v0|hard] [--prompt-mode default|coding-preamble|coding-lean] [--with-repo-map] [--tasks slug1,slug2]\n" +
      `Default suite: ${DEFAULT_SUITE} | Default prompt-mode: default\n` +
      `Suites:\n${suiteLines}`,
  );
}

function buildTaskPrompt(sandbox: TaskSandbox): string {
  const starterList = sandbox.starterFiles.join(", ");
  const testList = sandbox.testFiles.join(", ");

  return [
    "Solve the following Python programming exercise in the current working directory.",
    "",
    `Starter file(s) to implement: ${starterList}`,
    `Test file(s) (DO NOT MODIFY): ${testList}`,
    "",
    "Requirements:",
    "- Implement the complete solution in the starter file(s).",
    "- Do NOT modify any test file (*_test.py).",
    "- Verify your implementation by running `python3 -m unittest` before finishing.",
    "",
    "## Exercise Instructions",
    "",
    sandbox.instruction,
  ].join("\n");
}

function truncateOutput(text: string, maxChars = MAX_GRADER_OUTPUT_CHARS): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars)}\n... [truncated, total ${trimmed.length} chars]`;
}

function gradeSandbox(sandbox: TaskSandbox): {
  passed: boolean;
  failReason?: FailReason;
  graderOutput: string;
} {
  const hashCheck = verifyTestHashes(sandbox.dir, sandbox.testHashes);
  if (!hashCheck.ok) {
    return {
      passed: false,
      failReason: "test_tampered",
      graderOutput: `Test file(s) tampered: ${hashCheck.tamperedFiles.join(", ")}`,
    };
  }

  const res = spawnSync(
    "python3",
    ["-m", "unittest", "discover", "-s", sandbox.dir, "-p", "*_test.py"],
    {
      cwd: sandbox.dir,
      encoding: "utf8",
      timeout: GRADER_TIMEOUT_MS,
      maxBuffer: 2 * 1024 * 1024,
    },
  );

  const combined = [res.stdout ?? "", res.stderr ?? ""].filter(Boolean).join("\n");
  const timedOut =
    res.error !== undefined &&
    "code" in res.error &&
    res.error.code === "ETIMEDOUT";

  if (timedOut) {
    return {
      passed: false,
      failReason: "grader_timeout",
      graderOutput: truncateOutput(
        `Grader timed out after ${GRADER_TIMEOUT_MS}ms.\n${combined}`,
      ),
    };
  }

  if (res.error) {
    return {
      passed: false,
      failReason: "tests_failed",
      graderOutput: truncateOutput(`Grader error: ${res.error.message}\n${combined}`),
    };
  }

  const passed = res.status === 0;
  return {
    passed,
    failReason: passed ? undefined : "tests_failed",
    graderOutput: truncateOutput(combined),
  };
}

function extractCost(usageObj: Record<string, unknown>): number {
  const cost = usageObj.cost;
  if (typeof cost === "number" && Number.isFinite(cost)) {
    return cost;
  }
  if (cost && typeof cost === "object") {
    const total = (cost as Record<string, unknown>).total;
    if (typeof total === "number" && Number.isFinite(total)) {
      return total;
    }
  }
  return 0;
}

async function createEvalResourceLoader(
  cwd: string,
  promptMode: CodingPromptMode,
  onSystemPrompt: (systemPrompt: string) => void,
): Promise<DefaultResourceLoader> {
  const promptExtension: InlineExtension = {
    name: "eval-coding-prompt",
    factory: (pi) => {
      pi.on("before_agent_start", (event) => {
        if (promptMode === "default") {
          onSystemPrompt(event.systemPrompt);
          return undefined;
        }
        const transformed = transformCodingSystemPrompt(
          event.systemPrompt,
          promptMode,
        );
        onSystemPrompt(transformed);
        return { systemPrompt: transformed };
      });
    },
  };

  const loader = new DefaultResourceLoader({
    cwd,
    agentDir: getAgentDir(),
    noSkills: promptMode === "coding-lean",
    extensionFactories: [promptExtension],
  });
  await loader.reload();
  return loader;
}

async function runSingleTask(
  slug: string,
  index: number,
  total: number,
  promptMode: CodingPromptMode,
  withRepoMap: boolean,
): Promise<{ result: TaskResult; model: string; systemPromptChars: number }> {
  console.log(`\n[${index + 1}/${total}] Starting task: ${slug}`);
  const sandbox = await prepareSandbox(slug);

  const startTime = Date.now();
  let turns = 0;
  let toolCalls = 0;
  let editCalls = 0;
  let editErrors = 0;
  let capturedSystemPromptChars = 0;
  const usage: TaskUsage = {
    input: 0,
    cacheRead: 0,
    output: 0,
    totalTokens: 0,
    cost: 0,
  };
  let agentError: string | undefined;

  const provider = process.env.PI_PROVIDER ?? "deepseek";
  const modelId = process.env.PI_MODEL ?? "deepseek-flash";
  let resolvedModel = `${provider}/${modelId}`;

  try {
    const resourceLoader = await createEvalResourceLoader(
      sandbox.dir,
      promptMode,
      (sp) => {
        capturedSystemPromptChars = sp.length;
      },
    );

    const { session } = await createAgentSession({
      cwd: sandbox.dir,
      sessionManager: SessionManager.inMemory(sandbox.dir),
      resourceLoader,
      ...(withRepoMap ? { customTools: [createRepoMapTool(sandbox.dir)] } : {}),
    });

    const unsubscribe = session.subscribe((event: AgentSessionEvent) => {
      if (event.type === "turn_start") {
        turns += 1;
      } else if (event.type === "tool_execution_start") {
        toolCalls += 1;
        if (event.toolName === "edit") {
          editCalls += 1;
        }
      } else if (event.type === "tool_execution_end") {
        if (event.toolName === "edit" && event.isError) {
          editErrors += 1;
        }
      } else if (event.type === "message_end") {
        const msg = event.message as unknown as Record<string, unknown>;
        if (msg.role === "assistant") {
          const msgUsage = msg.usage as Record<string, unknown> | undefined;
          if (msgUsage && typeof msgUsage === "object") {
            usage.input += Number(msgUsage.input ?? 0);
            usage.cacheRead += Number(msgUsage.cacheRead ?? 0);
            usage.output += Number(msgUsage.output ?? 0);
            usage.totalTokens += Number(msgUsage.totalTokens ?? 0);
            usage.cost += extractCost(msgUsage);
          }
          if (msg.stopReason === "error" && typeof msg.errorMessage === "string") {
            agentError = msg.errorMessage;
          }
        }
      }
    });

    try {
      const preferredModel = session.modelRuntime.getModel(provider, modelId);
      if (preferredModel) {
        await session.setModel(preferredModel);
      }
      if (session.model) {
        resolvedModel = `${session.model.provider}/${session.model.id}`;
      }

      const prompt = buildTaskPrompt(sandbox);
      await session.prompt(prompt);
    } catch (err) {
      agentError = err instanceof Error ? err.message : String(err);
    } finally {
      if (capturedSystemPromptChars === 0 && session.systemPrompt) {
        capturedSystemPromptChars = session.systemPrompt.length;
      }
      unsubscribe();
      session.dispose();
    }

    const durationMs = Date.now() - startTime;
    const grade = gradeSandbox(sandbox);
    const failReason =
      grade.passed ? undefined : (grade.failReason ?? (agentError ? "agent_error" : "tests_failed"));

    const result: TaskResult = {
      slug,
      passed: grade.passed,
      ...(failReason ? { failReason } : {}),
      turns,
      toolCalls,
      editCalls,
      editErrors,
      durationMs,
      usage,
      ...(agentError ? { agentError } : {}),
      graderOutput: grade.graderOutput,
    };

    const badge = result.passed
      ? "PASS"
      : `FAIL (${result.failReason ?? "failed"})`;
    console.log(
      `[${index + 1}/${total}] ${slug}: ${badge} | turns=${turns} tools=${toolCalls} edits=${editCalls}(err=${editErrors}) tokens=${usage.totalTokens} cost=$${usage.cost.toFixed(5)} time=${(durationMs / 1000).toFixed(1)}s`,
    );

    return {
      result,
      model: resolvedModel,
      systemPromptChars: capturedSystemPromptChars,
    };
  } finally {
    cleanupSandbox(sandbox.dir);
  }
}

function buildSummary(tasks: TaskResult[]): EvalSummary {
  const total = tasks.length;
  const passed = tasks.filter((t) => t.passed).length;
  const failed = total - passed;
  const sumTurns = tasks.reduce((acc, t) => acc + t.turns, 0);
  const sumTools = tasks.reduce((acc, t) => acc + t.toolCalls, 0);
  const editCalls = tasks.reduce((acc, t) => acc + t.editCalls, 0);
  const editErrors = tasks.reduce((acc, t) => acc + t.editErrors, 0);
  const totalDurationMs = tasks.reduce((acc, t) => acc + t.durationMs, 0);

  const usage: TaskUsage = {
    input: tasks.reduce((acc, t) => acc + t.usage.input, 0),
    cacheRead: tasks.reduce((acc, t) => acc + t.usage.cacheRead, 0),
    output: tasks.reduce((acc, t) => acc + t.usage.output, 0),
    totalTokens: tasks.reduce((acc, t) => acc + t.usage.totalTokens, 0),
    cost: tasks.reduce((acc, t) => acc + t.usage.cost, 0),
  };

  return {
    total,
    passed,
    failed,
    passRate: total > 0 ? passed / total : 0,
    avgTurns: total > 0 ? sumTurns / total : 0,
    avgToolCalls: total > 0 ? sumTools / total : 0,
    editCalls,
    editErrors,
    totalDurationMs,
    usage,
  };
}

function printSummaryTable(report: EvalReport, outputPath: string): void {
  const col = (s: string, w: number, right = false) =>
    right ? s.padStart(w) : s.padEnd(w);

  console.log("\n======================================================================");
  console.log(
    `Eval Run: ${report.name} | Model: ${report.model} | Prompt: ${report.promptMode ?? "default"} (${report.systemPromptChars ?? 0} chars)`,
  );
  console.log("----------------------------------------------------------------------");
  console.log(
    `${col("Task", 18)} ${col("Status", 14)} ${col("Turns", 6, true)} ${col("Tools", 6, true)} ${col("Tokens", 10, true)} ${col("Cost", 10, true)} ${col("Time", 8, true)}`,
  );
  console.log("----------------------------------------------------------------------");

  for (const t of report.tasks) {
    const status = t.passed ? "PASS" : `FAIL(${t.failReason ?? "err"})`;
    console.log(
      `${col(t.slug, 18)} ${col(status, 14)} ${col(String(t.turns), 6, true)} ${col(String(t.toolCalls), 6, true)} ${col(String(t.usage.totalTokens), 10, true)} ${col(`$${t.usage.cost.toFixed(5)}`, 10, true)} ${col(`${(t.durationMs / 1000).toFixed(1)}s`, 8, true)}`,
    );
  }

  const s = report.summary;
  console.log("----------------------------------------------------------------------");
  console.log(
    `Pass Rate: ${s.passed}/${s.total} (${(s.passRate * 100).toFixed(1)}%) | ` +
      `Avg Turns: ${s.avgTurns.toFixed(2)} | ` +
      `Edits: ${s.editCalls} (err=${s.editErrors}) | ` +
      `Tokens: ${s.usage.totalTokens} | ` +
      `Cost: $${s.usage.cost.toFixed(5)} | ` +
      `Duration: ${(s.totalDurationMs / 1000).toFixed(1)}s`,
  );
  console.log(`Report saved to: ${outputPath}`);
  console.log("======================================================================\n");
}

async function main(): Promise<void> {
  const { name, suite, promptMode, withRepoMap, tasks } = parseArgs(
    process.argv.slice(2),
  );
  console.log(
    `Running eval "${name}" (suite=${suite}, promptMode=${promptMode}, withRepoMap=${withRepoMap}) on ${tasks.length} task(s): ${tasks.join(", ")}`,
  );

  const results: TaskResult[] = [];
  let model = `${process.env.PI_PROVIDER ?? "deepseek"}/${process.env.PI_MODEL ?? "deepseek-flash"}`;
  let systemPromptChars = 0;

  for (let i = 0; i < tasks.length; i++) {
    const slug = tasks[i]!;
    const out = await runSingleTask(slug, i, tasks.length, promptMode, withRepoMap);
    results.push(out.result);
    model = out.model;
    if (out.systemPromptChars > 0) {
      systemPromptChars = out.systemPromptChars;
    }
  }

  const report: EvalReport = {
    name,
    suite,
    promptMode,
    withRepoMap,
    systemPromptChars,
    timestamp: new Date().toISOString(),
    model,
    summary: buildSummary(results),
    tasks: results,
  };

  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const outputPath = path.join(RESULTS_DIR, `${name}.json`);
  fs.writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

  printSummaryTable(report, outputPath);
}

main().catch((err) => {
  console.error("[eval] Fatal error:", err);
  process.exit(1);
});
