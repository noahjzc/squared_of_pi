import fs from "node:fs";
import path from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type {
  McpExposure,
  McpServersResponse,
  McpServerSummary,
  UpdateMcpServerRequest,
} from "@squared-of-pi/shared";

interface RawMcpServerEntry {
  url?: string;
  command?: string;
  args?: string[];
  headers?: Record<string, string>;
  env?: Record<string, string>;
  enabled?: boolean;
  exposure?: string;
  description?: string;
  [key: string]: unknown;
}

interface RawMcpConfigFile {
  mcpServers?: Record<string, RawMcpServerEntry>;
  [key: string]: unknown;
}

export function getUserMcpConfigPath(): string {
  return path.join(getAgentDir(), "mcp.json");
}

function sanitizeTarget(entry: RawMcpServerEntry): {
  transport: "http" | "stdio";
  target: string;
} {
  if (typeof entry.url === "string" && entry.url.trim()) {
    try {
      const parsed = new URL(entry.url.trim());
      // Return only origin + pathname (strips any query string or basic-auth credentials)
      return {
        transport: "http",
        target: `${parsed.origin}${parsed.pathname}`,
      };
    } catch {
      return { transport: "http", target: "(invalid url)" };
    }
  }

  if (typeof entry.command === "string" && entry.command.trim()) {
    return {
      transport: "stdio",
      target: path.basename(entry.command.trim()),
    };
  }

  return { transport: "stdio", target: "(unconfigured)" };
}

function normalizeExposure(raw: unknown): McpExposure {
  if (raw === "direct" || raw === "deferred" || raw === "codemode") {
    return raw;
  }
  return "codemode";
}

function readMcpConfigFile(filePath: string): RawMcpConfigFile | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as RawMcpConfigFile;
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

function collectServerTools(
  serverName: string,
  allToolNames: readonly string[],
): string[] {
  const prefix = `mcp__${serverName}__`;
  const tools: string[] = [];
  for (const name of allToolNames) {
    if (name.startsWith(prefix)) {
      tools.push(name.slice(prefix.length));
    }
  }
  return tools.sort();
}

/**
 * Lists configured MCP servers from user-level `~/.pi/agent/mcp.json` and
 * project-level `<cwd>/.pi/mcp.json`. Strictly omits all headers, env, and secrets.
 */
export function listMcpServers(
  cwd: string,
  allToolNames: readonly string[] = [],
  userConfigPath = getUserMcpConfigPath(),
): McpServersResponse {
  const byName = new Map<string, McpServerSummary>();

  const loadFrom = (filePath: string, scope: "user" | "project") => {
    const parsed = readMcpConfigFile(filePath);
    const entries = parsed?.mcpServers;
    if (!entries || typeof entries !== "object") return;

    for (const [name, entry] of Object.entries(entries)) {
      if (!entry || typeof entry !== "object") continue;
      const { transport, target } = sanitizeTarget(entry);
      const summary: McpServerSummary = {
        name,
        transport,
        target,
        enabled: entry.enabled !== false,
        exposure: normalizeExposure(entry.exposure),
        ...(typeof entry.description === "string" && entry.description.trim()
          ? { description: entry.description.trim() }
          : {}),
        scope,
        tools: collectServerTools(name, allToolNames),
      };
      byName.set(name, summary);
    }
  };

  loadFrom(userConfigPath, "user");
  loadFrom(path.join(cwd, ".pi", "mcp.json"), "project");

  const servers = Array.from(byName.values()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );

  return {
    configPath: userConfigPath,
    servers,
  };
}

/**
 * Safely patches `enabled` and/or `exposure` on a server in user-level `mcp.json`,
 * preserving existing `url`, `command`, `args`, `headers`, and `env` untouched.
 */
export function updateUserMcpServer(
  name: string,
  patch: UpdateMcpServerRequest,
  userConfigPath = getUserMcpConfigPath(),
): void {
  const cleanName = name.trim();
  if (!cleanName) {
    throw new Error("MCP server name is required");
  }

  const parsed = readMcpConfigFile(userConfigPath);
  if (!parsed?.mcpServers || !parsed.mcpServers[cleanName]) {
    throw new Error(`MCP server not found in user config: "${cleanName}"`);
  }

  const entry = { ...parsed.mcpServers[cleanName]! };

  if (typeof patch.enabled === "boolean") {
    entry.enabled = patch.enabled;
  }

  if (patch.exposure !== undefined) {
    if (patch.exposure !== "direct" && patch.exposure !== "deferred") {
      throw new Error(`Invalid exposure: "${String(patch.exposure)}"`);
    }
    entry.exposure = patch.exposure;
  }

  parsed.mcpServers[cleanName] = entry;

  fs.mkdirSync(path.dirname(userConfigPath), { recursive: true });
  fs.writeFileSync(
    userConfigPath,
    `${JSON.stringify(parsed, null, 2)}\n`,
    { encoding: "utf8", mode: 0o600 },
  );
  fs.chmodSync(userConfigPath, 0o600);
}
