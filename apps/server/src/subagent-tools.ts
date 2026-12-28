import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { subagentManager } from "./subagent-manager.js";

const SpawnSubagentParams = Type.Object({
  role: Type.Union(
    [
      Type.Literal("research"),
      Type.Literal("coder"),
      Type.Literal("verifier"),
    ],
    {
      description:
        "Subagent role: 'research' (strictly read-only codebase investigation), 'coder' (focused implementation worker), or 'verifier' (independent read+bash verification without edit/write).",
    },
  ),
  title: Type.String({
    description:
      "Short descriptive title shown in the sidebar (e.g. 'Inspect Finance saga', 'Verify build & tests').",
  }),
  prompt: Type.String({
    description:
      "Self-contained task brief for the subagent (it starts with a fresh context and cannot see your conversation history).",
  }),
  projects: Type.Optional(
    Type.Array(Type.String(), {
      description:
        "Optional list of subproject names or relative paths within your workspace to scope this subagent to.",
    }),
  ),
  model: Type.Optional(
    Type.String({
      description:
        "Optional model override in 'provider/modelId' format (defaults to your current session model).",
    }),
  ),
  maxTurns: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 60,
      description:
        "Maximum assistant turns before aborting cleanly (default: 25, max: 60).",
    }),
  ),
});

const MessageSubagentParams = Type.Object({
  subagentId: Type.String({
    description: "ID of an existing child subagent spawned by this session.",
  }),
  message: Type.String({
    description: "Follow-up prompt or instructions for the subagent.",
  }),
});

const ManageSubagentsParams = Type.Object({
  action: Type.Union(
    [Type.Literal("list"), Type.Literal("status"), Type.Literal("kill")],
    {
      description:
        "Action: 'list' all direct child subagents, check 'status' of one, or 'kill' a running subagent.",
    },
  ),
  subagentId: Type.Optional(
    Type.String({
      description: "Subagent ID (required for 'status' and 'kill').",
    }),
  ),
});

export function createSubagentTools(parentSessionId: string) {
  const spawnSubagentTool = defineTool({
    name: "spawn_subagent",
    label: "Spawn Subagent",
    description:
      "Spawn an isolated child subagent in the background with role-enforced tools ('research' read-only, 'coder' full coding, 'verifier' read+bash without edit/write). Returns immediately; you will be automatically notified when the subagent finishes.",
    promptSnippet:
      "Spawn a background child subagent ('research' | 'coder' | 'verifier') for parallel investigation, coding, or verification",
    promptGuidelines: [
      "Use spawn_subagent to parallelize independent research, implementation, or verification tasks without bloating the main conversation context.",
      "Do NOT poll subagents in a loop — completion reports are delivered automatically via reactive wakeup.",
      "Reuse an existing idle subagent via message_subagent for follow-up questions instead of spawning a duplicate.",
    ],
    parameters: SpawnSubagentParams,
    async execute(_toolCallId, params) {
      const result = await subagentManager.spawnSubagent(parentSessionId, {
        role: params.role,
        title: params.title,
        prompt: params.prompt,
        projects: params.projects,
        model: params.model,
        maxTurns: params.maxTurns,
      });

      const text = [
        `Spawned ${result.role} subagent "${result.title}" (id=${result.subagentId}).`,
        `model: ${result.model ?? "default"}`,
        `status: ${result.status}`,
        "You will be automatically woken/notified when it finishes. Do not poll.",
      ].join("\n");

      return {
        content: [{ type: "text", text }],
        details: result,
      };
    },
  });

  const messageSubagentTool = defineTool({
    name: "message_subagent",
    label: "Message Subagent",
    description:
      "Send a follow-up prompt to an existing idle child subagent spawned by this session. Returns immediately; completion is delivered automatically.",
    promptSnippet: "Send a follow-up message to an existing child subagent",
    parameters: MessageSubagentParams,
    async execute(_toolCallId, params) {
      const result = await subagentManager.messageSubagent(
        parentSessionId,
        params.subagentId.trim(),
        params.message,
      );
      return {
        content: [
          {
            type: "text",
            text: `Sent follow-up to subagent ${result.subagentId} (status=${result.status}). You will be automatically notified when it finishes.`,
          },
        ],
        details: result,
      };
    },
  });

  const manageSubagentsTool = defineTool({
    name: "manage_subagents",
    label: "Manage Subagents",
    description:
      "List direct child subagents with live status and latest output preview, inspect a single subagent, or kill a running child subagent.",
    promptSnippet: "List, inspect, or terminate child subagents",
    parameters: ManageSubagentsParams,
    async execute(
      _toolCallId,
      params,
    ): Promise<{
      content: Array<{ type: "text"; text: string }>;
      details: Record<string, unknown>;
    }> {
      if (params.action === "list") {
        const subagents = await subagentManager.listSubagents(parentSessionId);
        if (subagents.length === 0) {
          return {
            content: [
              { type: "text", text: "No subagents spawned in this session." },
            ],
            details: { subagents },
          };
        }
        const lines = subagents.map((s) => {
          const phaseStr = s.phase
            ? ` (${s.phase}${s.detail ? `: ${s.detail}` : ""})`
            : "";
          const preview = s.lastOutputPreview
            ? ` — ${s.lastOutputPreview.replace(/\s+/g, " ").slice(0, 120)}`
            : "";
          return `- ${s.id} [${s.role}] "${s.title}" status=${s.status}${phaseStr} model=${s.model ?? "default"}${preview}`;
        });
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: { subagents },
        };
      }

      const subagentId = params.subagentId?.trim();
      if (!subagentId) {
        throw new Error(
          `subagentId is required for action '${params.action}'`,
        );
      }

      if (params.action === "status") {
        const summary = await subagentManager.getSubagentStatus(
          parentSessionId,
          subagentId,
        );
        const text = [
          `Subagent ${summary.id} [${summary.role}] "${summary.title}"`,
          `status: ${summary.status}`,
          `model: ${summary.model ?? "default"}`,
          ...(summary.phase
            ? [
                `phase: ${summary.phase}${summary.detail ? ` (${summary.detail})` : ""}`,
              ]
            : []),
          ...(summary.lastOutputPreview
            ? [`lastOutputPreview:\n${summary.lastOutputPreview}`]
            : []),
        ].join("\n");
        return {
          content: [{ type: "text", text }],
          details: { subagent: summary },
        };
      }

      if (params.action === "kill") {
        const killed = await subagentManager.killSubagent(
          parentSessionId,
          subagentId,
        );
        return {
          content: [
            {
              type: "text",
              text: killed
                ? `Killed running subagent ${subagentId}.`
                : `Subagent ${subagentId} was not running.`,
            },
          ],
          details: { subagentId, killed },
        };
      }

      throw new Error(`Unsupported action: ${String(params.action)}`);
    },
  });

  return [spawnSubagentTool, messageSubagentTool, manageSubagentsTool];
}
