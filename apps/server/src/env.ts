import fs from "node:fs";
import path from "node:path";
import { Agent, setGlobalDispatcher } from "undici";

const CONNECT_TIMEOUT_MS = 30_000;

/**
 * Raises Node's global fetch TCP/TLS connect timeout from the 10s default to 30s
 * (using default system networking with zero proxy configuration).
 */
setGlobalDispatcher(
  new Agent({
    connect: { timeout: CONNECT_TIMEOUT_MS },
  }),
);

/**
 * Loads apps/server/.env and overrides inherited shell env vars for non-empty
 * entries so project-specific API keys always take precedence over global ones.
 */
function loadProjectEnv(): void {
  const envPath = path.resolve(import.meta.dirname, "../.env");
  if (!fs.existsSync(envPath)) return;

  const raw = fs.readFileSync(envPath, "utf8");
  const loadedKeys: string[] = [];

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) continue;

    const key = trimmed.slice(0, eqIndex).trim();
    let value = trimmed.slice(eqIndex + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    if (!value) continue;

    process.env[key] = value;
    loadedKeys.push(key);
  }

  if (loadedKeys.length > 0) {
    console.log(`[env] loaded from apps/server/.env: ${loadedKeys.join(", ")}`);
  }
}

loadProjectEnv();
