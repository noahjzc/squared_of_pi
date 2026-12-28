import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { swarmManager } from "./swarm-manager.js";
import { listWorkflowPlugins } from "./workflow-loader.js";

const EmptyParams = Type.Object({});

const StartSwarmParams = Type.Object({
  title: Type.String({
    description: "Short descriptive title for the Swarm run.",
  }),
  spec: Type.String({
    description:
      "Complete, self-contained specification, acceptance criteria, and any target branch or Dev verification instructions.",
  }),
  workflowId: Type.Optional(
    Type.String({
      description:
        "Workflow plugin ID. Always pass 'tdd-delivery' when the user asks for TDD delivery / PR / CI workflow; omit only for generic collaboration.",
    }),
  ),
  projects: Type.Optional(
    Type.Array(Type.String(), {
      description:
        "Optional list of workspace projects to scope the Swarm to (use absolute path or exact project name in current workspace, e.g. ['Trading']; defaults to current session projects).",
    }),
  ),
  autoApprove: Type.Optional(
    Type.Boolean({
      description:
        "Set true ONLY if the user explicitly requested skipping human approval gates (default: false).",
    }),
  ),
  model: Type.Optional(
    Type.String({
      description:
        "Optional model override for the orchestrator in 'provider/modelId' format.",
    }),
  ),
});

const SwarmPostMessageParams = Type.Object({
  text: Type.String({
    description:
      "Concise message to post on the shared Swarm board. Include `@name` (e.g. `@orchestrator`, `@coder`, `@verifier`) or `@all` to wake that member.",
  }),
});

const SwarmReadBoardParams = Type.Object({
  since: Type.Optional(
    Type.Integer({
      minimum: 0,
      description: "Return messages with seq > since.",
    }),
  ),
  limit: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 200,
      description: "Maximum number of messages to return (default: 30).",
    }),
  ),
});

const SwarmAddWorkerParams = Type.Object({
  name: Type.String({
    description:
      "Unique lowercase worker name (e.g. 'coder', 'verifier', 'researcher'). Cannot be 'orchestrator', 'coordinator', 'all', or 'user'.",
  }),
  role: Type.Union(
    [
      Type.Literal("coder"),
      Type.Literal("verifier"),
      Type.Literal("research"),
    ],
    {
      description:
        "Role-enforced tool boundary: 'coder' (full coding tools), 'verifier' (read + bash, NO edit/write), 'research' (strictly read-only).",
    },
  ),
  brief: Type.String({
    description:
      "Self-contained assignment for this worker (posted on the board as `@name <brief>`).",
  }),
  projects: Type.Optional(
    Type.Array(Type.String(), {
      description:
        "Optional subset of Swarm projects (use absolute path or project name in the Swarm's workspace; defaults to all Swarm projects).",
    }),
  ),
  model: Type.Optional(
    Type.String({
      description: "Optional model override in 'provider/modelId' format.",
    }),
  ),
  maxTurns: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 60,
      description: "Maximum turns for this worker (default: 25, max: 60).",
    }),
  ),
});

const SwarmKillWorkerParams = Type.Object({
  name: Type.String({
    description: "Name of the worker to terminate.",
  }),
});

const SwarmUpdateStageParams = Type.Object({
  stageId: Type.String({
    description: "Stage ID from the workflow (e.g. 'SPEC', 'TEST_RED', 'IMPLEMENT', 'VERIFY').",
  }),
  status: Type.Union(
    [
      Type.Literal("pending"),
      Type.Literal("in_progress"),
      Type.Literal("done"),
      Type.Literal("failed"),
      Type.Literal("skipped"),
    ],
    {
      description: "New status for this stage.",
    },
  ),
  note: Type.Optional(
    Type.String({
      description: "Optional short note shown in the Swarm pipeline UI.",
    }),
  ),
});

const SwarmRequestApprovalParams = Type.Object({
  stageId: Type.Optional(
    Type.String({
      description: "Optional workflow stage ID associated with this approval gate (e.g. 'APPROVE_MERGE').",
    }),
  ),
  title: Type.String({
    description: "Short approval gate title (e.g. '批准合并 PR #42').",
  }),
  summary: Type.String({
    description:
      "Concise summary of PR link, verification results, and CI status for the human reviewer.",
  }),
});

const SwarmCompleteParams = Type.Object({
  summary: Type.String({
    description: "Final delivery summary reported on the board and back to the parent session.",
  }),
});

/**
 * Tools mounted ONLY on root (non-subagent, non-swarm) sessions.
 */
export function createRootSwarmTools(parentSessionId: string) {
  const listWorkflowsTool = defineTool({
    name: "list_workflows",
    label: "List Workflows",
    description:
      "List available Swarm workflow plugins (e.g. 'tdd-delivery') with their stages and descriptions.",
    promptSnippet: "List available Swarm workflow plugins and their stage pipelines",
    parameters: EmptyParams,
    async execute() {
      const plugins = listWorkflowPlugins();
      if (plugins.length === 0) {
        return {
          content: [{ type: "text", text: "No workflow plugins installed." }],
          details: { plugins },
        };
      }
      const lines = plugins.map(
        (p) =>
          `- ${p.id} (${p.name}, source=${p.source}): ${p.description}\n  stages: ${p.stages.map((s) => `${s.id}(${s.label})`).join(" -> ")}`,
      );
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        details: { plugins },
      };
    },
  });

  const startSwarmTool = defineTool({
    name: "start_swarm",
    label: "Start Swarm",
    description:
      "Launch an autonomous multi-agent Swarm in the background using a workflow plugin (e.g. 'tdd-delivery') or generic collaboration. Returns immediately; you will be automatically notified when the Swarm completes.",
    promptSnippet:
      "Start a background multi-agent Swarm (e.g. workflowId='tdd-delivery') with shared board, role-isolated workers, and human approval gate",
    promptGuidelines: [
      "Use start_swarm for end-to-end multi-stage delivery workflows (e.g. workflowId='tdd-delivery') when the user asks for full TDD/PR/CI/verification delivery.",
      "Do NOT poll the Swarm — completion notifications arrive automatically, and the user can inspect/approve live in the Web Swarm drawer.",
    ],
    parameters: StartSwarmParams,
    async execute(_toolCallId, params) {
      const detail = await swarmManager.startSwarm({
        title: params.title,
        spec: params.spec,
        workflowId: params.workflowId,
        projects: params.projects,
        autoApprove: params.autoApprove,
        model: params.model,
        parentSessionId,
      });

      const text = [
        `Started Swarm "${detail.swarm.title}" (id=${detail.swarm.id}, workflow=${detail.swarm.workflowId}).`,
        `autoApprove: ${detail.swarm.autoApprove}`,
        `stages: ${detail.stages.map((s) => s.id).join(" -> ")}`,
        "The Swarm orchestrator is running in the background. You will be automatically notified upon completion.",
      ].join("\n");

      return {
        content: [{ type: "text", text }],
        details: detail.swarm,
      };
    },
  });

  return [listWorkflowsTool, startSwarmTool];
}

/**
 * Shared board tools for both Swarm orchestrators and Swarm workers.
 */
export function createSwarmWorkerTools(swarmId: string, memberName: string) {
  const postMessageTool = defineTool({
    name: "swarm_post_message",
    label: "Swarm Post Message",
    description:
      "Post a message to the shared Swarm board. Mention `@orchestrator` or a peer's `@name` (or `@all`) to wake them automatically.",
    promptSnippet: "Post a message on the shared Swarm board (`@name` wakes that member)",
    parameters: SwarmPostMessageParams,
    async execute(_toolCallId, params) {
      const msg = await swarmManager.postMessage(
        swarmId,
        memberName,
        params.text,
      );
      return {
        content: [
          {
            type: "text",
            text: `Posted board #${msg.seq} (mentions: ${msg.mentions.length > 0 ? msg.mentions.map((m) => `@${m}`).join(", ") : "none"}).`,
          },
        ],
        details: msg,
      };
    },
  });

  const readBoardTool = defineTool({
    name: "swarm_read_board",
    label: "Swarm Read Board",
    description:
      "Read messages from the shared Swarm board (oldest first). Pass `since` to read only newer messages.",
    promptSnippet: "Read shared Swarm board messages",
    parameters: SwarmReadBoardParams,
    async execute(_toolCallId, params) {
      const messages = swarmManager.readBoard(swarmId, {
        since: params.since,
        limit: params.limit,
      });
      if (messages.length === 0) {
        return {
          content: [{ type: "text", text: "No new board messages." }],
          details: { messages },
        };
      }
      const lines = messages.map(
        (m) => `#${m.seq} [@${m.from} ${m.timestamp}]:\n${m.text}`,
      );
      return {
        content: [{ type: "text", text: lines.join("\n\n") }],
        details: { messages },
      };
    },
  });

  return [postMessageTool, readBoardTool];
}

/**
 * Full orchestrator toolset mounted ONLY on the Swarm's `orchestrator` session.
 */
export function createSwarmOrchestratorTools(swarmId: string) {
  const baseTools = createSwarmWorkerTools(swarmId, "orchestrator");

  const addWorkerTool = defineTool({
    name: "swarm_add_worker",
    label: "Swarm Add Worker",
    description:
      "Spawn a named, role-isolated worker in this Swarm ('coder', 'verifier', or 'research'), post its brief to the board, and start it in the background.",
    promptSnippet: "Spawn a named role-isolated Swarm worker ('coder' | 'verifier' | 'research')",
    parameters: SwarmAddWorkerParams,
    async execute(_toolCallId, params) {
      const member = await swarmManager.addWorker(swarmId, {
        name: params.name,
        role: params.role,
        brief: params.brief,
        projects: params.projects,
        model: params.model,
        maxTurns: params.maxTurns,
      });
      return {
        content: [
          {
            type: "text",
            text: `Spawned worker @${member.name} (role=${member.role}, sessionId=${member.sessionId}, model=${member.model ?? "default"}). It is running in the background and will notify you via the board.`,
          },
        ],
        details: member,
      };
    },
  });

  const statusTool = defineTool({
    name: "swarm_status",
    label: "Swarm Status",
    description: "Inspect current Swarm stages, active members, and pending approvals.",
    promptSnippet: "Check Swarm stage pipeline and member statuses",
    parameters: EmptyParams,
    async execute() {
      const detail = swarmManager.getSwarmDetail(swarmId);
      if (!detail) {
        throw new Error(`Swarm not found: ${swarmId}`);
      }
      const stagesStr = detail.stages
        .map((s) => `${s.id}:${s.status}${s.note ? `(${s.note})` : ""}`)
        .join(" | ");
      const membersStr = detail.members
        .map(
          (m) =>
            `- @${m.name} [${m.role}] status=${m.status}${m.phase ? ` (${m.phase})` : ""}`,
        )
        .join("\n");
      const text = [
        `Swarm ${detail.swarm.id} "${detail.swarm.title}" status=${detail.swarm.status} autoApprove=${detail.swarm.autoApprove}`,
        `Stages: ${stagesStr}`,
        `Members:\n${membersStr}`,
        ...(detail.swarm.pendingApproval
          ? [
              `Pending Approval: ${detail.swarm.pendingApproval.title} (${detail.swarm.pendingApproval.id})`,
            ]
          : []),
      ].join("\n");
      return {
        content: [{ type: "text", text }],
        details: detail.swarm,
      };
    },
  });

  const killWorkerTool = defineTool({
    name: "swarm_kill_worker",
    label: "Swarm Kill Worker",
    description: "Terminate a Swarm worker and its background tasks.",
    promptSnippet: "Terminate a Swarm worker by name",
    parameters: SwarmKillWorkerParams,
    async execute(_toolCallId, params) {
      const killed = await swarmManager.killWorker(swarmId, params.name);
      return {
        content: [
          {
            type: "text",
            text: killed
              ? `Killed worker @${params.name}.`
              : `Worker @${params.name} was not active.`,
          },
        ],
        details: { name: params.name, killed },
      };
    },
  });

  const updateStageTool = defineTool({
    name: "swarm_update_stage",
    label: "Swarm Update Stage",
    description:
      "Update a workflow stage status ('pending' | 'in_progress' | 'done' | 'failed' | 'skipped') with an optional note.",
    promptSnippet: "Update Swarm workflow stage progress",
    parameters: SwarmUpdateStageParams,
    async execute(_toolCallId, params) {
      const stage = swarmManager.updateStage(
        swarmId,
        params.stageId,
        params.status,
        params.note,
      );
      return {
        content: [
          {
            type: "text",
            text: `Stage ${stage.id} (${stage.label}) -> ${stage.status}${stage.note ? ` (${stage.note})` : ""}.`,
          },
        ],
        details: stage,
      };
    },
  });

  const requestApprovalTool = defineTool({
    name: "swarm_request_approval",
    label: "Swarm Request Approval",
    description:
      "Pause at a human approval gate (e.g. before PR merge). If autoApprove=true, returns approved immediately; otherwise waits until the user approves/rejects in the Web UI and wakes you automatically.",
    promptSnippet: "Request human approval before a sensitive step (e.g. PR merge)",
    parameters: SwarmRequestApprovalParams,
    async execute(_toolCallId, params) {
      const res = await swarmManager.requestApproval(swarmId, {
        stageId: params.stageId,
        title: params.title,
        summary: params.summary,
      });
      return {
        content: [
          {
            type: "text",
            text: res.approved
              ? `Approval auto-granted (autoApprove=true). You may proceed immediately.`
              : `Approval requested (id=${res.approvalId}). Swarm is now waiting_approval — end your turn and wait for the human decision notification.`,
          },
        ],
        details: res,
      };
    },
  });

  const completeTool = defineTool({
    name: "swarm_complete",
    label: "Swarm Complete",
    description:
      "Mark the Swarm as completed with a final delivery summary and notify the parent session.",
    promptSnippet: "Mark the Swarm completed and deliver the final summary",
    parameters: SwarmCompleteParams,
    async execute(_toolCallId, params) {
      const summary = await swarmManager.completeSwarm(swarmId, params.summary);
      return {
        content: [
          {
            type: "text",
            text: `Swarm ${summary.id} marked completed.`,
          },
        ],
        details: summary,
      };
    },
  });

  return [
    ...baseTools,
    addWorkerTool,
    statusTool,
    killWorkerTool,
    updateStageTool,
    requestApprovalTool,
    completeTool,
  ];
}
