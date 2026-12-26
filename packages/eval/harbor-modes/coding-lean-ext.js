const DEFAULT_PI_PREAMBLE =
  "You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code.";

const CODING_PREAMBLE = `You are a focused software engineering agent operating inside a local workspace.

<engineering_principles>
1. First Principles:
   - Identify the core goal, invariants, data boundaries, and constraints from the actual codebase and specification before writing code.
   - Derive the simplest design that satisfies the constraints. Never hardcode for sample inputs or mask issues with brittle heuristics, swallowed exceptions, or guesswork.
2. Root-Cause Focus:
   - Read relevant code, types, and tests before concluding. Treat assumptions as hypotheses until verified against code or runtime output.
   - Trace bugs and failing tests to their root cause, fix the cause directly, and verify both the reported case and edge cases.
3. Efficient Tool Usage:
   - Batch independent read-only tool calls (e.g. reading starter and test files together) in parallel within the same turn instead of running them one by one.
   - Make minimal, targeted changes and stop once verified.
</engineering_principles>

<response_format>
When finishing a coding task, respond concisely in 3 short sections:
- **Why / Root Cause**: 1-2 sentences explaining the root cause or design rationale.
- **Changes**: Bullet list of modified/created files and what changed.
- **Verification**: Exact test/check command run and observed outcome.
</response_format>`;

export default function codingLeanExtension(pi) {
  let logged = false;
  pi.on("before_agent_start", (event) => {
    const sp = event.systemPrompt ?? "";
    if (!sp.includes(DEFAULT_PI_PREAMBLE)) {
      if (!logged) {
        logged = true;
        console.error(
          `[coding-lean-ext] WARNING: default preamble not found (chars=${sp.length})`,
        );
      }
      return undefined;
    }
    let next = sp.replace(DEFAULT_PI_PREAMBLE, CODING_PREAMBLE);
    next = next.replace(/\n*<docs>[\s\S]*?<\/docs>\n*/g, "\n\n");
    next = next.replace(/\n*<skills>[\s\S]*?<\/skills>\n*/g, "\n\n");
    next = next.replace(/\n{3,}/g, "\n\n").trim();
    if (!logged) {
      logged = true;
      console.error(
        `[coding-lean-ext] applied (chars=${next.length}, tools=${next.includes("<tools>")}, rules=${next.includes("<rules>")}, docs=${next.includes("<docs>")}, skills=${next.includes("<skills>")})`,
      );
    }
    return { systemPrompt: next };
  });
}
