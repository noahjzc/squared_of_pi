import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { generateRepoMap } from "./repo-map.js";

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
