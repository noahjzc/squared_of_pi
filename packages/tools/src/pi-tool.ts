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
        "Optional relative subdirectory within the workspace (default: '.').",
    }),
  ),
  focus: Type.Optional(
    Type.Union(
      [Type.Literal("all"), Type.Literal("aggregates"), Type.Literal("sagas")],
      {
        description:
          "Filter output to 'all', 'aggregates', or 'sagas' (default: 'all').",
      },
    ),
  ),
  aggregate: Type.Optional(
    Type.String({
      description:
        "Optional case-insensitive aggregate name filter; shows matching aggregate(s) and related sagas/processors.",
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
      "Extract a Wow V10 DDD/ES domain architecture map from Kotlin sources: @BoundedContext, @AggregateRoot (commands -> events, state sourcing, @ErrorCode rejections), and @Saga/@Projection/@Reactor (@OnEvent/@OnCommitted/@OnRejected/@OnSchedule -> dispatched commands) with exact file:L<line> anchors.",
    promptSnippet:
      "Map Wow V10 Kotlin domain architecture (@BoundedContext, @AggregateRoot commands/events/state/rejections, @Saga/@Projection/@Reactor flows) with file:L<line> anchors",
    promptGuidelines: [
      "In Wow V10 Kotlin services, call wow_map first to map aggregates, command->event flows, and sagas before reading individual Kotlin files",
    ],
    executionMode: "parallel",
    parameters: WowMapParams,
    async execute(_toolCallId, params) {
      const result = await generateWowMap(cwd, {
        path: params.path,
        focus: params.focus,
        aggregate: params.aggregate,
        maxChars: params.maxChars,
      });

      return {
        content: [{ type: "text", text: result.text }],
        details: {
          root: result.root,
          filesScanned: result.filesScanned,
          aggregatesCount: result.aggregates.length,
          processorsCount: result.processors.length,
          truncated: result.truncated,
        },
      };
    },
  });
}
