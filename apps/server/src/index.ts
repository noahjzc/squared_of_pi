import "./env.js";
import { serve } from "@hono/node-server";
import type {
  ChatRequest,
  ChatStreamEvent,
  ChatStreamPhase,
  CompactRequest,
  GitRevertRequest,
  HealthResponse,
  NavigateTreeRequest,
  UpdateMcpServerRequest,
  UpdateModelRequest,
  UpdateSkillsRequest,
  UpdateWorkspaceRequest,
} from "@squared-of-pi/shared";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import {
  getWorkspaceGitDiff,
  listDirectoryChildren,
  revertProjectFile,
} from "./git-diff.js";
import { createChatRunLogger } from "./logger.js";
import {
  buildSessionSummary,
  compactSession,
  createNewSession,
  deleteSession,
  formatToolArgs,
  formatToolResult,
  getOrOpenSession,
  getRuntimeStatus,
  getSessionDetail,
  getSessionTree,
  getWorkspaceInfo,
  getWorkspaceMcpServers,
  getWorkspaceProjectPaths,
  getWorkspaceProjects,
  getWorkspaceSkills,
  listAvailableModels,
  listSessions,
  navigateSessionTree,
  setWorkspaceProjects,
  switchModel,
  touchSession,
  updateWorkspaceMcpServer,
  updateWorkspaceSkills,
} from "./pi-runtime.js";

const app = new Hono();

app.get("/api/health", async (c) => {
  const info = await getRuntimeStatus();
  const payload: HealthResponse = {
    status: "ok",
    service: "squared-of-pi-server",
    piSdkReady: true,
    model: info.model,
    cwd: info.cwd,
    projects: info.projects,
    sessionDir: info.sessionDir,
    timestamp: new Date().toISOString(),
  };
  return c.json(payload);
});

app.get("/api/workspace", (c) => {
  return c.json(getWorkspaceInfo());
});

app.put("/api/workspace", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as UpdateWorkspaceRequest;
  try {
    const info = await setWorkspaceProjects(body);
    return c.json(info);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to switch workspace";
    return c.json({ error: message }, 400);
  }
});

app.get("/api/workspace/children", (c) => {
  const dir = c.req.query("dir") ?? "";
  try {
    const data = listDirectoryChildren(dir);
    return c.json(data);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to list directory children";
    return c.json({ error: message }, 400);
  }
});

app.get("/api/git/diff", async (c) => {
  const data = await getWorkspaceGitDiff(getWorkspaceProjects());
  return c.json(data);
});

app.post("/api/git/revert", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Partial<GitRevertRequest>;
  try {
    await revertProjectFile(
      getWorkspaceProjectPaths(),
      body.projectPath ?? "",
      body.filePath ?? "",
    );
    const updated = await getWorkspaceGitDiff(getWorkspaceProjects());
    return c.json(updated);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to revert file";
    return c.json({ error: message }, 400);
  }
});

app.get("/api/skills", async (c) => {
  const data = await getWorkspaceSkills();
  return c.json(data);
});

app.put("/api/skills", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as UpdateSkillsRequest;
  try {
    const data = await updateWorkspaceSkills(body);
    return c.json(data);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to update skills";
    return c.json({ error: message }, 400);
  }
});

app.get("/api/mcp", (c) => {
  return c.json(getWorkspaceMcpServers());
});

app.put("/api/mcp/:name", async (c) => {
  const name = c.req.param("name");
  const body = (await c.req.json().catch(() => ({}))) as UpdateMcpServerRequest;
  try {
    const data = await updateWorkspaceMcpServer(name, body);
    return c.json(data);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to update MCP server";
    return c.json({ error: message }, 400);
  }
});

app.get("/api/models", async (c) => {
  try {
    const data = await listAvailableModels();
    return c.json(data);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to list models";
    return c.json({ error: message }, 500);
  }
});

app.put("/api/models", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Partial<UpdateModelRequest>;
  try {
    const data = await switchModel(
      body.provider ?? "",
      body.modelId ?? "",
      body.sessionId,
    );
    return c.json(data);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to switch model";
    return c.json({ error: message }, 400);
  }
});

app.get("/api/sessions", async (c) => {
  const sessions = await listSessions();
  return c.json({ sessions });
});

app.post("/api/sessions", async (c) => {
  const { summary } = await createNewSession();
  return c.json({ session: summary }, 201);
});

app.get("/api/sessions/:id", async (c) => {
  const detail = await getSessionDetail(c.req.param("id"));
  if (!detail) {
    return c.json({ error: "Session not found" }, 404);
  }
  return c.json(detail);
});

app.delete("/api/sessions/:id", async (c) => {
  const deleted = await deleteSession(c.req.param("id"));
  if (!deleted) {
    return c.json({ error: "Session not found" }, 404);
  }
  return c.json({ ok: true });
});

app.post("/api/sessions/:id/compact", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req.json().catch(() => ({}))) as CompactRequest;
  try {
    const result = await compactSession(id, body.instructions?.trim() || undefined);
    return c.json(result);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to compact session";
    return c.json({ error: message }, 400);
  }
});

app.get("/api/sessions/:id/tree", async (c) => {
  const tree = await getSessionTree(c.req.param("id"));
  if (!tree) {
    return c.json({ error: "Session not found" }, 404);
  }
  return c.json(tree);
});

app.post("/api/sessions/:id/navigate", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req.json().catch(() => ({}))) as Partial<NavigateTreeRequest>;
  try {
    const result = await navigateSessionTree(
      id,
      body.targetId ?? "",
      Boolean(body.summarize),
    );
    if (!result) {
      return c.json({ error: "Session not found" }, 404);
    }
    return c.json(result);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to navigate session tree";
    return c.json({ error: message }, 400);
  }
});

app.post("/api/chat", async (c) => {
  const body = (await c.req.json()) as Partial<ChatRequest>;
  const prompt = body.prompt?.trim();
  if (!prompt) {
    return c.json({ error: "prompt is required" }, 400);
  }

  let session = body.sessionId
    ? await getOrOpenSession(body.sessionId)
    : null;
  if (!session) {
    const created = await createNewSession();
    session = created.session;
  }

  const runId = Math.random().toString(36).slice(2, 8);
  const logger = createChatRunLogger(runId);

  logger.logPrompt({
    prompt,
    model: session.model ? `${session.model.provider}/${session.model.id}` : null,
    historyCount: session.messages.length,
  });

  return streamSSE(c, async (stream) => {
    let closed = false;
    let aborted = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

    const stopHeartbeat = () => {
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    const send = async (event: ChatStreamEvent) => {
      if (closed) return;
      try {
        await stream.writeSSE({
          event: event.type,
          data: JSON.stringify(event),
        });
      } catch {
        closed = true;
        stopHeartbeat();
      }
    };

    let lastPhase: ChatStreamPhase | null = null;
    let lastDetail: string | undefined;
    const emitPhase = (phase: ChatStreamPhase, detail?: string) => {
      if (lastPhase === phase && lastDetail === detail) return;
      lastPhase = phase;
      lastDetail = detail;
      void send({
        type: "status",
        phase,
        ...(detail ? { detail } : {}),
      });
    };

    stream.onAbort(() => {
      closed = true;
      aborted = true;
      stopHeartbeat();
      void session.abort();
    });

    heartbeatTimer = setInterval(() => {
      void send({ type: "ping" });
    }, 15_000);

    await send({
      type: "session_ready",
      session: buildSessionSummary(session),
    });

    const unsubscribe = session.subscribe((event) => {
      logger.logEvent(event);

      if (event.type === "message_update") {
        const ame = event.assistantMessageEvent;
        if (ame.type === "thinking_start") {
          emitPhase("thinking");
        } else if (ame.type === "thinking_delta") {
          emitPhase("thinking");
          void send({
            type: "thinking_delta",
            delta: ame.delta,
          });
        } else if (ame.type === "text_start") {
          emitPhase("responding");
        } else if (ame.type === "text_delta") {
          emitPhase("responding");
          void send({
            type: "text_delta",
            delta: ame.delta,
          });
        }
      } else if (event.type === "tool_execution_start") {
        emitPhase("tool", event.toolName);
        void send({
          type: "tool_start",
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          args: formatToolArgs(event.args),
        });
      } else if (event.type === "tool_execution_end") {
        void send({
          type: "tool_end",
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          isError: event.isError,
          result: formatToolResult(event.result),
          durationMs: event.durationMs,
        });
      } else if (event.type === "compaction_start") {
        emitPhase("compacting", event.reason);
      } else if (event.type === "auto_retry_start") {
        emitPhase(
          "retrying",
          `第 ${event.attempt}/${event.maxAttempts} 次重试...`,
        );
      } else if (event.type === "message_end") {
        const msg = event.message as Record<string, unknown>;
        if (msg.role === "assistant" && msg.stopReason === "error") {
          const message =
            typeof msg.errorMessage === "string" && msg.errorMessage
              ? msg.errorMessage
              : "Model request returned stopReason=error";
          void send({ type: "error", message });
        }
      }
    });

    try {
      await session.prompt(prompt);
      touchSession(session.sessionId);
      await send({ type: "done", aborted });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to run agent prompt";
      logger.logError(message);
      await send({ type: "error", message });
    } finally {
      closed = true;
      stopHeartbeat();
      unsubscribe();
    }
  });
});

app.post("/api/chat/abort", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    sessionId?: string;
  };
  if (!body.sessionId) {
    return c.json({ ok: false, error: "sessionId is required" }, 400);
  }
  const session = await getOrOpenSession(body.sessionId);
  if (session) {
    await session.abort();
  }
  return c.json({ ok: true });
});

const port = Number(process.env.PORT ?? 3001);

serve(
  {
    fetch: app.fetch,
    port,
    hostname: "127.0.0.1",
  },
  (info) => {
    console.log(`[server] listening on http://${info.address}:${info.port}`);
  },
);
