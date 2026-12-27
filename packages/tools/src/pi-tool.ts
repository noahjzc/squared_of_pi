import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { generateRepoMap } from "./repo-map.js";
import { generateWowMap } from "./wow-map.js";

const RepoMapParams = Type.Object({
  path: Type.Optional(
    Type.String({
      description:
        "Optional relative directory or file path within the workspace (default: '.').",
    }),
  ),
  maxFiles: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 100,
      description: "Maximum number of source files to include (default: 40, max: 100).",
    }),
  ),
  depth: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 10,
      description: "Maximum directory traversal depth (default: 4, max: 10).",
    }),
  ),
});

export function createRepoMapTool(cwd: string) {
  return defineTool({
    name: "repo_map",
    label: "Repo Map",
    description:
      "Generate a compact AST-based symbol map of workspace source files with 1-indexed line numbers (L<line>:). Supports TS/TSX/JS, Python, Kotlin, Java, Go, and Rust. Use this to orient quickly before targeted read(path, offset, limit) calls.",
    promptSnippet:
      "Generate a compact AST symbol map of workspace files with line numbers (TS/TSX/JS, Python, Kotlin, Java, Go, Rust)",
    promptGuidelines: [
      "Use repo_map first to orient in an unfamiliar directory or multi-file codebase before issuing targeted read(path, offset, limit) calls",
    ],
    executionMode: "parallel",
    parameters: RepoMapParams,
    async execute(_toolCallId, params) {
      const result = await generateRepoMap(cwd, {
        path: params.path,
        maxFiles: params.maxFiles,
        depth: params.depth,
      });

      return {
        content: [{ type: "text", text: result.text }],
        details: {
          root: result.root,
          filesScanned: result.filesScanned,
          filesShown: result.filesShown,
          truncated: result.truncated,
        },
      };
    },
  });
}

const WowMapParams = Type.Object({
  path: Type.Optional(
    Type.String({
      description:
        "Optional relative subdirectory or service path within the workspace (default: '.').",
    }),
  ),
  focus: Type.Optional(
    Type.Union(
      [
        Type.Literal("all"),
        Type.Literal("aggregates"),
        Type.Literal("sagas"),
        Type.Literal("server"),
      ],
      {
        description:
          "Filter output to 'all', 'aggregates', 'sagas', or 'server' (REST controllers, @CoApi/@HttpExchange clients, CommandTransformers, @Scheduled jobs; default: 'all').",
      },
    ),
  ),
  aggregate: Type.Optional(
    Type.String({
      description:
        "Optional case-insensitive aggregate name filter; shows matching aggregate(s) and ALL related cross-service sagas/processors.",
    }),
  ),
  event: Type.Optional(
    Type.String({
      description:
        "Optional case-insensitive event name filter; traces all producers, state sourcing, and cross-service @Saga/@Projection/@Reactor consumers.",
    }),
  ),
  command: Type.Optional(
    Type.String({
      description:
        "Optional case-insensitive command name filter; traces all @Saga dispatchers and @AggregateRoot handlers.",
    }),
  ),
  maxChars: Type.Optional(
    Type.Integer({
      minimum: 1000,
      maximum: 40000,
      description: "Maximum output character budget (default: 16000).",
    }),
  ),
});

export function createWowMapTool(cwd: string) {
  return defineTool({
    name: "wow_map",
    label: "Wow Domain Map",
    description:
      "Extract a Wow V10 DDD/ES domain architecture map or trace cross-service event/command/aggregate flows from Kotlin sources with exact file:L<line> anchors.",
    promptSnippet:
      "Map Wow V10 Kotlin domain & server architecture (aggregates, sagas, REST controllers, @CoApi clients, CommandTransformers) or trace cross-service event/command/aggregate flows with file:L<line> anchors",
    promptGuidelines: [
      "When exploring ANY Wow V10 service (including downstream services like Finance, wms, work-order), call wow_map(path=\"<service>\"), wow_map(path=\"<service>\", focus=\"server\"), or wow_map(path=\"<service>\", aggregate=\"<name>\") instead of falling back to bash grep @OnCommand or sed",
      "To trace cross-service business flows, call wow_map(aggregate=\"<AggregateName>\"), wow_map(event=\"<EventName>\"), or wow_map(command=\"<CommandName>\") to see all producers and downstream @Saga consumers in one shot",
      "Always prefer read(path, offset, limit) over bash sed -n once line numbers are known",
    ],
    executionMode: "parallel",
    parameters: WowMapParams,
    async execute(_toolCallId, params) {
      const result = await generateWowMap(cwd, {
        path: params.path,
        focus: params.focus,
        aggregate: params.aggregate,
        event: params.event,
        command: params.command,
        maxChars: params.maxChars,
      });

      return {
        content: [{ type: "text", text: result.text }],
        details: {
          root: result.root,
          filesScanned: result.filesScanned,
          aggregatesCount: result.aggregates.length,
          processorsCount: result.processors.length,
          serverComponentsCount: result.serverComponents.length,
          truncated: result.truncated,
        },
      };
    },
  });
}
