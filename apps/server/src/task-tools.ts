import { defineTool } from "@earendil-works/pi-coding-agent";
import type { BackgroundTaskSummary } from "@squared-of-pi/shared";
import { Type } from "typebox";
import { swarmManager } from "./swarm/swarm-manager.js";
import { taskManager } from "./task-manager.js";

const RunBackgroundTaskParams = Type.Object({
  command: Type.String({
    description:
      "Shell command to run asynchronously in the background (executed with `bash -lc`).",
  }),
  path: Type.Optional(
    Type.String({
      description:
        "Optional relative subdirectory within the workspace to run the command in (default: '.').",
    }),
  ),
  isDaemon: Type.Optional(
    Type.Boolean({
      description:
        "Set true for long-running servers/watchers that are not expected to exit on their own. Default: false.",
    }),
  ),
  label: Type.Optional(
    Type.String({
      description:
        "Short human-readable label for the task (e.g. 'Gradle check', 'Dev server').",
    }),
  ),
});

const ManageBackgroundTaskParams = Type.Object({
  action: Type.Union(
    [
      Type.Literal("list"),
      Type.Literal("status"),
      Type.Literal("logs"),
      Type.Literal("kill"),
    ],
    {
      description:
        "Action to perform: 'list' all tasks in this session, check 'status' or tail 'logs' of a task, or 'kill' a running task.",
    },
  ),
  taskId: Type.Optional(
    Type.String({
      description: "Task ID (required for 'status', 'logs', and 'kill').",
    }),
  ),
  tailChars: Type.Optional(
    Type.Integer({
      minimum: 200,
      maximum: 64000,
      description:
        "Maximum trailing characters to return for 'logs' (default: 4000).",
    }),
  ),
});

function formatCompletionNotification(
  summary: BackgroundTaskSummary,
  tailLog: string,
): string {
  const title = summary.label ? `${summary.label} (${summary.id})` : summary.id;
  const trimmed = tailLog.trim();
  const excerpt = trimmed.length > 4000 ? trimmed.slice(-4000) : trimmed;
  return [
    `[Background Task Finished] ${title}`,
    `- Status: ${summary.status} (exitCode=${summary.exitCode ?? "null"})`,
    `- Command: \`${summary.command}\``,
    `- Cwd: ${summary.cwd}`,
    excerpt
      ? `- Tail Output:\n\`\`\`\n${excerpt}\n\`\`\``
      : "- Tail Output: (empty)",
    "Please review the result above and continue helping the user (or report the outcome concisely).",
  ].join("\n");
}

export function createBackgroundTaskTools(
  sessionId: string,
  baseCwd: string,
  onWakeup?: (notificationText: string) => void,
) {
  const runBackgroundTaskTool = defineTool({
    name: "run_background_task",
    label: "Run Background Task",
    description:
      "Launch a shell command asynchronously in the background (e.g. long builds/tests like `./gradlew check` or dev servers). Returns immediately with a taskId. Non-daemon tasks automatically notify you when they finish — do NOT sleep or poll in a loop.",
    promptSnippet:
      "Run a long-running shell command or dev server in the background with automatic completion notification",
    promptGuidelines: [
      "Use run_background_task ONLY for genuinely long commands (>30s, e.g. `./gradlew check`, full builds, CI watches) or daemons (isDaemon=true); use `bash` directly for quick commands (`git status`, `pnpm typecheck`, single quick tests).",
      "NEVER poll `manage_background_task` in a loop or `sleep` after starting a background task — either do other independent work or end your turn and wait for the automatic `[Background Task Finished]` notification.",
    ],
    parameters: RunBackgroundTaskParams,
    async execute(_toolCallId, params) {
      const summary = taskManager.startTask({
        sessionId,
        command: params.command,
        cwd: params.path,
        baseCwd,
        isDaemon: params.isDaemon,
        label: params.label,
        onComplete:
          params.isDaemon || !onWakeup
            ? undefined
            : (completed, tailLog) => {
                if (
                  swarmManager.isSessionKilled(sessionId) ||
                  taskManager.isTaskAcknowledged(completed.id)
                ) {
                  return;
                }
                onWakeup(formatCompletionNotification(completed, tailLog));
              },
      });

      const text = [
        `Started background task ${summary.id}${summary.label ? ` (${summary.label})` : ""}.`,
        `command: ${summary.command}`,
        `cwd: ${summary.cwd}`,
        `isDaemon: ${summary.isDaemon}`,
        summary.isDaemon
          ? "Use manage_background_task(action='logs'|'kill', taskId=...) to inspect or stop this daemon."
          : "You will be automatically woken/notified when this task finishes. Do not poll or sleep.",
      ].join("\n");

      return {
        content: [{ type: "text", text }],
        details: summary,
      };
    },
  });

  const manageBackgroundTaskTool = defineTool({
    name: "manage_background_task",
    label: "Manage Background Task",
    description:
      "List, check status, read tail logs, or kill background tasks started in this session.",
    promptSnippet:
      "List, check status, read logs, or terminate background shell tasks",
    promptGuidelines: [
      "Do NOT call manage_background_task repeatedly in a loop to poll a running task; wait for the automatic completion notification.",
    ],
    parameters: ManageBackgroundTaskParams,
    async execute(
      _toolCallId,
      params,
    ): Promise<{
      content: Array<{ type: "text"; text: string }>;
      details: Record<string, unknown>;
    }> {
      if (params.action === "list") {
        const tasks = taskManager.listTasks(sessionId);
        if (tasks.length === 0) {
          return {
            content: [{ type: "text", text: "No background tasks in this session." }],
            details: { tasks },
          };
        }
        const lines = tasks.map(
          (t) =>
            `- ${t.id} [${t.status}]${t.isDaemon ? " (daemon)" : ""}${t.label ? ` ${t.label}:` : ""} \`${t.command}\` (exit=${t.exitCode ?? "-"})`,
        );
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: { tasks },
        };
      }

      const taskId = params.taskId?.trim();
      if (!taskId) {
        throw new Error(`taskId is required for action '${params.action}'`);
      }

      if (params.action === "status") {
        const task = taskManager.getTask(taskId);
        if (!task) {
          throw new Error(`Background task not found: ${taskId}`);
        }
        taskManager.markTaskAcknowledgedIfTerminal(taskId);
        const text = [
          `Task ${task.id}${task.label ? ` (${task.label})` : ""}`,
          `status: ${task.status}`,
          `exitCode: ${task.exitCode ?? "null"}`,
          `isDaemon: ${task.isDaemon}`,
          `cwd: ${task.cwd}`,
          `command: ${task.command}`,
          `startedAt: ${task.startedAt}`,
          ...(task.finishedAt ? [`finishedAt: ${task.finishedAt}`] : []),
        ].join("\n");
        return {
          content: [{ type: "text", text }],
          details: { task },
        };
      }

      if (params.action === "logs") {
        const logs = taskManager.getTaskLogs(taskId, params.tailChars ?? 4000);
        if (!logs) {
          throw new Error(`Background task not found: ${taskId}`);
        }
        taskManager.markTaskAcknowledgedIfTerminal(taskId);
        return {
          content: [
            {
              type: "text",
              text: logs.content
                ? `[${logs.taskId} status=${logs.status} totalBytes=${logs.totalBytes}]\n${logs.content}`
                : `[${logs.taskId} status=${logs.status}] (no output yet)`,
            },
          ],
          details: { logs },
        };
      }

      if (params.action === "kill") {
        const killed = taskManager.killTask(taskId);
        return {
          content: [
            {
              type: "text",
              text: killed
                ? `Killed background task ${taskId}.`
                : `Task ${taskId} was not running or does not exist.`,
            },
          ],
          details: { taskId, killed },
        };
      }

      throw new Error(`Unsupported action: ${String(params.action)}`);
    },
  });

  return [runBackgroundTaskTool, manageBackgroundTaskTool];
}
