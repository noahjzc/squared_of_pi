import fs from "node:fs";
import path from "node:path";
import type { EvalReport, TaskResult } from "./runner.js";

function resolveReportPath(filePath: string): string {
  const direct = path.resolve(filePath);
  if (fs.existsSync(direct)) return direct;

  if (!path.isAbsolute(filePath)) {
    const initCwd = process.env.INIT_CWD;
    if (initCwd) {
      const fromInit = path.resolve(initCwd, filePath);
      if (fs.existsSync(fromInit)) return fromInit;
    }
    const repoRoot = path.resolve(import.meta.dirname, "../../..");
    const fromRepo = path.resolve(repoRoot, filePath);
    if (fs.existsSync(fromRepo)) return fromRepo;
  }

  return direct;
}

function loadReport(filePath: string): EvalReport {
  const resolved = resolveReportPath(filePath);
  if (!fs.existsSync(resolved)) {
    console.error(`Report file not found: ${resolved}`);
    process.exit(1);
  }
  const raw = fs.readFileSync(resolved, "utf8");
  return JSON.parse(raw) as EvalReport;
}

function col(s: string, w: number, right = false): string {
  return right ? s.padStart(w) : s.padEnd(w);
}

function formatSigned(n: number, decimals = 1, suffix = ""): string {
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(decimals)}${suffix}`;
}

function formatPercentDelta(base: number, cand: number): string {
  if (base === 0) return cand === 0 ? "0.0%" : "n/a";
  const pct = ((cand - base) / base) * 100;
  return formatSigned(pct, 1, "%");
}

function formatStatus(task: TaskResult | undefined): string {
  if (!task) return "N/A";
  return task.passed ? "PASS" : `FAIL(${task.failReason ?? "err"})`;
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log("Usage: tsx src/compare.ts <baseline.json> <candidate.json>");
    process.exit(1);
  }

  const baseline = loadReport(args[0]!);
  const candidate = loadReport(args[1]!);

  const b = baseline.summary;
  const c = candidate.summary;

  console.log("\n================================================================================");
  console.log(
    `Baseline : ${baseline.name} (${baseline.model}, prompt=${baseline.promptMode ?? "default"}${baseline.systemPromptChars ? `/${baseline.systemPromptChars}c` : ""}) @ ${baseline.timestamp}`,
  );
  console.log(
    `Candidate: ${candidate.name} (${candidate.model}, prompt=${candidate.promptMode ?? "default"}${candidate.systemPromptChars ? `/${candidate.systemPromptChars}c` : ""}) @ ${candidate.timestamp}`,
  );
  console.log("--------------------------------------------------------------------------------");
  console.log(
    `${col("Metric", 20)} ${col("Baseline", 18, true)} ${col("Candidate", 18, true)} ${col("Delta", 20, true)}`,
  );
  console.log("--------------------------------------------------------------------------------");

  const passRateDeltaPct = (c.passRate - b.passRate) * 100;
  const passCountDelta = c.passed - b.passed;
  const passCountStr = passCountDelta >= 0 ? `+${passCountDelta}` : String(passCountDelta);

  console.log(
    `${col("Pass Rate", 20)} ` +
      `${col(`${b.passed}/${b.total} (${(b.passRate * 100).toFixed(1)}%)`, 18, true)} ` +
      `${col(`${c.passed}/${c.total} (${(c.passRate * 100).toFixed(1)}%)`, 18, true)} ` +
      `${col(`${formatSigned(passRateDeltaPct, 1, "%")} (${passCountStr})`, 20, true)}`,
  );

  console.log(
    `${col("Avg Turns", 20)} ` +
      `${col(b.avgTurns.toFixed(2), 18, true)} ` +
      `${col(c.avgTurns.toFixed(2), 18, true)} ` +
      `${col(formatSigned(c.avgTurns - b.avgTurns, 2), 20, true)}`,
  );

  console.log(
    `${col("Avg Tool Calls", 20)} ` +
      `${col(b.avgToolCalls.toFixed(2), 18, true)} ` +
      `${col(c.avgToolCalls.toFixed(2), 18, true)} ` +
      `${col(formatSigned(c.avgToolCalls - b.avgToolCalls, 2), 20, true)}`,
  );

  if (b.editCalls !== undefined || c.editCalls !== undefined) {
    const bEdits = b.editCalls ?? 0;
    const cEdits = c.editCalls ?? 0;
    const bErrs = b.editErrors ?? 0;
    const cErrs = c.editErrors ?? 0;
    console.log(
      `${col("Edit Calls (Err)", 20)} ` +
        `${col(`${bEdits} (${bErrs})`, 18, true)} ` +
        `${col(`${cEdits} (${cErrs})`, 18, true)} ` +
        `${col(`${formatSigned(cEdits - bEdits, 0)} (${formatSigned(cErrs - bErrs, 0)})`, 20, true)}`,
    );
  }

  console.log(
    `${col("Total Tokens", 20)} ` +
      `${col(String(b.usage.totalTokens), 18, true)} ` +
      `${col(String(c.usage.totalTokens), 18, true)} ` +
      `${col(`${formatSigned(c.usage.totalTokens - b.usage.totalTokens, 0)} (${formatPercentDelta(b.usage.totalTokens, c.usage.totalTokens)})`, 20, true)}`,
  );

  console.log(
    `${col("Total Cost", 20)} ` +
      `${col(`$${b.usage.cost.toFixed(5)}`, 18, true)} ` +
      `${col(`$${c.usage.cost.toFixed(5)}`, 18, true)} ` +
      `${col(`${formatSigned(c.usage.cost - b.usage.cost, 5)} (${formatPercentDelta(b.usage.cost, c.usage.cost)})`, 20, true)}`,
  );

  const bSec = b.totalDurationMs / 1000;
  const cSec = c.totalDurationMs / 1000;
  console.log(
    `${col("Total Duration", 20)} ` +
      `${col(`${bSec.toFixed(1)}s`, 18, true)} ` +
      `${col(`${cSec.toFixed(1)}s`, 18, true)} ` +
      `${col(`${formatSigned(cSec - bSec, 1, "s")} (${formatPercentDelta(bSec, cSec)})`, 20, true)}`,
  );

  console.log("--------------------------------------------------------------------------------");
  console.log(
    `${col("Task", 18)} ${col("Baseline", 14)} ${col("Candidate", 14)} ${col("Change", 10)} ${col("Turns", 10, true)} ${col("Tokens", 14, true)}`,
  );
  console.log("--------------------------------------------------------------------------------");

  const baseMap = new Map(baseline.tasks.map((t) => [t.slug, t]));
  const candMap = new Map(candidate.tasks.map((t) => [t.slug, t]));
  const allSlugs = Array.from(new Set([...baseMap.keys(), ...candMap.keys()]));

  for (const slug of allSlugs) {
    const bt = baseMap.get(slug);
    const ct = candMap.get(slug);

    let change = "=";
    if (!bt || !ct) {
      change = "n/a";
    } else if (!bt.passed && ct.passed) {
      change = "IMPROVED";
    } else if (bt.passed && !ct.passed) {
      change = "REGRESSED";
    }

    const turnsStr = `${bt?.turns ?? "-"}->${ct?.turns ?? "-"}`;
    const tokensStr = `${bt?.usage.totalTokens ?? "-"}->${ct?.usage.totalTokens ?? "-"}`;

    console.log(
      `${col(slug, 18)} ${col(formatStatus(bt), 14)} ${col(formatStatus(ct), 14)} ${col(change, 10)} ${col(turnsStr, 10, true)} ${col(tokensStr, 14, true)}`,
    );
  }

  console.log("================================================================================\n");
}

main();
