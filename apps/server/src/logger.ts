import type {
  AgentSession,
  AgentSessionEvent,
} from "@earendil-works/pi-coding-agent";
import {
  type CodingPromptMode,
  transformCodingSystemPrompt,
} from "@squared-of-pi/shared";

const MAX_PREVIEW_LEN = 600;

// ANSI escape helpers (renders cleanly in Ghostty and modern terminals)
const ansi = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
  gray: "\x1b[90m",
};

const c = {
  dim: (s: string) => `${ansi.dim}${s}${ansi.reset}`,
  bold: (s: string) => `${ansi.bold}${s}${ansi.reset}`,
  gray: (s: string) => `${ansi.gray}${s}${ansi.reset}`,
  cyan: (s: string) => `${ansi.cyan}${s}${ansi.reset}`,
  blue: (s: string) => `${ansi.blue}${s}${ansi.reset}`,
  green: (s: string) => `${ansi.green}${s}${ansi.reset}`,
  yellow: (s: string) => `${ansi.yellow}${s}${ansi.reset}`,
  magenta: (s: string) => `${ansi.magenta}${s}${ansi.reset}`,
  red: (s: string) => `${ansi.red}${s}${ansi.reset}`,
};

function ts(): string {
  return c.gray(new Date().toISOString().slice(11, 23));
}

function truncate(text: string, max = MAX_PREVIEW_LEN): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}${c.gray(`... [truncated, total ${text.length} chars]`)}`;
}

function indent(text: string, prefix = "  │ "): string {
  return text
    .split("\n")
    .map((line) => `${c.gray(prefix)}${line}`)
    .join("\n");
}

function formatJson(value: unknown, max = MAX_PREVIEW_LEN): string {
  try {
    return truncate(JSON.stringify(value, null, 2), max);
  } catch {
    return "[unserializable]";
  }
}

function formatUsage(usage: Record<string, unknown> | undefined): string {
  if (!usage) return "";
  const input = Number(usage.input ?? 0);
  const cacheRead = Number(usage.cacheRead ?? 0);
  const output = Number(usage.output ?? 0);
  const total = Number(usage.totalTokens ?? 0);
  const costObj = usage.cost as Record<string, unknown> | undefined;
  const totalCost =
    costObj && typeof costObj.total === "number"
      ? ` cost=$${costObj.total.toFixed(6)}`
      : "";
  return c.yellow(
    `tokens(in=${input} cache=${cacheRead} out=${output} total=${total}${totalCost})`,
  );
}

function formatContentBlocks(message: unknown): string {
  if (!message || typeof message !== "object") return "";
  const msg = message as Record<string, unknown>;
  const content = msg.content;
  if (typeof content === "string") {
    return indent(truncate(content));
  }
  if (!Array.isArray(content)) return "";

  const lines: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const b = block as Record<string, unknown>;
    if (b.type === "thinking" && typeof b.thinking === "string") {
      lines.push(
        `${c.magenta("  ◆ thinking:")}\n${indent(truncate(b.thinking, 300), "    │ ")}`,
      );
    } else if (b.type === "text" && typeof b.text === "string" && b.text) {
      lines.push(indent(truncate(b.text, 500)));
    } else if (b.type === "toolCall") {
      lines.push(
        `  ${c.yellow("⚡ toolCall")} ${c.bold(String(b.name))}\n${indent(formatJson(b.arguments, 400), "    │ ")}`,
      );
    }
  }
  return lines.join("\n");
}

export function logSessionInit(
  session: AgentSession,
  cwd: string,
  promptMode: CodingPromptMode = "coding-lean",
  extraPromptBlock = "",
): void {
  const model = session.model
    ? `${session.model.provider}/${session.model.id}`
    : "none";
  const rawSystemPrompt = session.systemPrompt ?? "";
  let systemPrompt = rawSystemPrompt;
  try {
    systemPrompt = transformCodingSystemPrompt(rawSystemPrompt, promptMode);
  } catch {
    systemPrompt = rawSystemPrompt;
  }
  if (extraPromptBlock) {
    systemPrompt = `${systemPrompt}\n\n${extraPromptBlock}`;
  }
  const tools = session.agent.state.tools ?? [];
  const activeSkills = session.resourceLoader.getSkills().skills;
  const skillsLabel =
    activeSkills.length > 0
      ? `${activeSkills.length} active (${activeSkills.map((s) => c.cyan(s.name)).join(", ")})`
      : "0 active";

  console.log(
    `\n${c.cyan("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━")}\n` +
      `${c.bold(c.cyan("  PI SESSION INITIALIZED"))}\n` +
      `  ${c.gray("model: ")} ${c.green(model)}\n` +
      `  ${c.gray("prompt:")} ${c.magenta(promptMode)}\n` +
      `  ${c.gray("cwd:   ")} ${cwd}\n` +
      `  ${c.gray("tools: ")} ${tools.length} active (${tools.map((t) => c.yellow(t.name)).join(", ")})\n` +
      `  ${c.gray("skills:")} ${skillsLabel}\n` +
      `  ${c.gray("systemPrompt:")} ${systemPrompt.length} chars\n` +
      `${c.cyan("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━")}`,
  );

  // Print full System Prompt so the developer can inspect exact context assembly
  console.log(`\n${c.bold(c.magenta("▸ SYSTEM PROMPT"))}`);
  console.log(indent(systemPrompt, "  │ "));

  // Print full Tool definitions (description + JSON Schema parameters)
  console.log(`\n${c.bold(c.yellow(`▸ TOOLS SCHEMA (${tools.length})`))}`);
  for (const tool of tools) {
    console.log(
      `\n  ${c.bold(c.yellow(`[${tool.name}]`))} ${tool.description}`,
    );
    console.log(indent(JSON.stringify(tool.parameters, null, 2), "    │ "));
  }
  console.log(
    `${c.cyan("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━")}\n`,
  );
}

export function createChatRunLogger(runId: string) {
  let turnIndex = 0;
  const tag = c.cyan(`[run:${runId}]`);

  return {
    logPrompt(info: {
      prompt: string;
      model: string | null;
      historyCount: number;
    }) {
      console.log(
        `\n${c.cyan("╭──────────────────────────────────────────────────────────────────")}\n` +
          `${c.cyan("│")} ${ts()} ${tag} ${c.bold("NEW PROMPT")} ${c.gray(`model=${info.model ?? "none"} history=${info.historyCount}`)}\n` +
          `${c.cyan("│")} ${c.blue("user:")} ${truncate(info.prompt, 400)}\n` +
          `${c.cyan("╰──────────────────────────────────────────────────────────────────")}`,
      );
    },

    logEvent(event: AgentSessionEvent) {
      switch (event.type) {
        case "agent_start":
          console.log(`${ts()} ${tag} ${c.gray("agent_start")}`);
          break;

        case "turn_start":
          turnIndex += 1;
          console.log(
            `\n${ts()} ${tag} ${c.bold(c.cyan(`┌── Turn #${turnIndex} (LLM Request) ──────────────────────────`))}`,
          );
          break;

        case "message_end": {
          const msg = event.message as Record<string, unknown>;
          const role = String(msg.role ?? "unknown");

          // System prompt is already printed in full at session init
          if (role === "system") {
            console.log(
              `${ts()} ${tag} ${c.magenta("system")} ${c.gray("(system prompt attached)")}`,
            );
            break;
          }

          const roleLabel =
            role === "user"
              ? c.blue("user")
              : role === "assistant"
                ? c.green("assistant")
                : role === "toolResult"
                  ? c.yellow("toolResult")
                  : c.gray(role);

          const stopReasonRaw =
            typeof msg.stopReason === "string" ? msg.stopReason : "";
          const stopReason = stopReasonRaw
            ? ` ${
                stopReasonRaw === "error"
                  ? c.red(`stop=${stopReasonRaw}`)
                  : stopReasonRaw === "toolUse"
                    ? c.yellow(`stop=${stopReasonRaw}`)
                    : c.green(`stop=${stopReasonRaw}`)
              }`
            : "";

          const usageStr = formatUsage(
            msg.usage as Record<string, unknown> | undefined,
          );
          const meta = [stopReason, usageStr].filter(Boolean).join(" ");

          console.log(`${ts()} ${tag} ${c.bold(roleLabel)}${meta ? ` ${meta}` : ""}`);

          const preview = formatContentBlocks(msg);
          if (preview) {
            console.log(preview);
          }

          if (typeof msg.errorMessage === "string" && msg.errorMessage) {
            console.log(`  ${c.red("✖ errorMessage:")} ${msg.errorMessage}`);
          }
          break;
        }

        case "tool_execution_start":
          console.log(
            `${ts()} ${tag} ${c.yellow("⚙ tool_start")} ${c.bold(event.toolName)} ${c.gray(`id=${event.toolCallId}`)}\n` +
              indent(formatJson(event.args, 400), "    │ "),
          );
          break;

        case "tool_execution_end": {
          const status = event.isError
            ? c.red("✖ error")
            : c.green("✓ ok");
          const duration =
            event.durationMs !== undefined
              ? c.gray(` (${event.durationMs}ms)`)
              : "";
          console.log(
            `${ts()} ${tag} ${c.yellow("⚙ tool_end  ")} ${c.bold(event.toolName)} ${status}${duration}\n` +
              indent(formatJson(event.result, 500), "    │ "),
          );
          break;
        }

        case "turn_end":
          console.log(
            `${ts()} ${tag} ${c.cyan(`└── Turn #${turnIndex} end`)} ${c.gray(`(toolResults=${event.toolResults.length})`)}`,
          );
          break;

        case "agent_end":
          console.log(
            `${ts()} ${tag} ${c.gray(`agent_end willRetry=${event.willRetry} totalMessages=${event.messages.length}`)}`,
          );
          break;

        case "agent_settled":
          console.log(
            `${ts()} ${tag} ${c.green(`✔ agent_settled`)} ${c.gray(`aborted=${event.aborted}`)}\n`,
          );
          break;

        case "compaction_start":
          console.log(
            `${ts()} ${tag} ${c.magenta(`⟳ compaction_start reason=${event.reason}`)}`,
          );
          break;

        case "compaction_end":
          console.log(
            `${ts()} ${tag} ${c.magenta(`⟳ compaction_end reason=${event.reason} aborted=${event.aborted}`)}` +
              (event.errorMessage ? ` ${c.red(event.errorMessage)}` : ""),
          );
          break;

        case "auto_retry_start":
          console.log(
            `${ts()} ${tag} ${c.yellow(`↻ auto_retry ${event.attempt}/${event.maxAttempts} in ${event.delayMs}ms: ${event.errorMessage}`)}`,
          );
          break;

        case "auto_retry_end":
          console.log(
            `${ts()} ${tag} ${c.yellow(`↻ auto_retry_end success=${event.success} attempt=${event.attempt}`)}` +
              (event.finalError ? ` ${c.red(event.finalError)}` : ""),
          );
          break;

        default:
          break;
      }
    },

    logError(message: string) {
      console.error(`${ts()} ${tag} ${c.red(`✖ ERROR: ${message}`)}`);
    },
  };
}
