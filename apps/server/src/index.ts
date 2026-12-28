import "./env.js";
import { serve } from "@hono/node-server";
import type {
  ChatRequest,
  ChatStreamEvent,
  CompactRequest,
  GitRevertRequest,
  GlobalRunEvent,
  HealthResponse,
  NavigateTreeRequest,
  PostSwarmMessageRequest,
  RenameSessionRequest,
  ResolveSwarmApprovalRequest,
  ResumeSwarmRequest,
  StartChatResponse,
  StartSwarmRequest,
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
import {
  buildSessionSummary,
  compactSession,
  createNewSession,
  deleteSession,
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
  listWorkspaceFiles,
  navigateSessionTree,
  renameSession,
  setWorkspaceProjects,
  switchModel,
  updateWorkspaceMcpServer,
  updateWorkspaceSkills,
} from "./pi-runtime.js";
import {
  RunConflictError,
  runManager,
  validateChatImages,
} from "./run-manager.js";
import { swarmManager } from "./swarm/swarm-manager.js";
import { listWorkflowPlugins } from "./swarm/workflow-loader.js";
import { taskManager } from "./task-manager.js";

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

app.get("/api/workspace/files", (c) => {
  const q = c.req.query("q") ?? "";
  const rawLimit = Number(c.req.query("limit") ?? 40);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 40;
  try {
    const data = listWorkspaceFiles(q, limit);
    return c.json(data);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to list workspace files";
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

app.patch("/api/sessions/:id", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req
    .json()
    .catch(() => ({}))) as Partial<RenameSessionRequest>;
  try {
    const summary = await renameSession(id, body.name ?? "");
    if (!summary) {
      return c.json({ error: "Session not found" }, 404);
    }
    return c.json({ session: summary });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to rename session";
    return c.json({ error: message }, 400);
  }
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

app.get("/api/workflows", (c) => {
  return c.json({ workflows: listWorkflowPlugins() });
});

app.get("/api/swarms", (c) => {
  return c.json({ swarms: swarmManager.listSwarms() });
});

app.post("/api/swarms", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Partial<StartSwarmRequest>;
  try {
    const detail = await swarmManager.startSwarm({
      title: body.title ?? "",
      spec: body.spec ?? "",
      workflowId: body.workflowId,
      parentSessionId: body.parentSessionId,
      projects: body.projects,
      autoApprove: body.autoApprove,
      model: body.model,
    });
    return c.json(detail, 201);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to start swarm";
    return c.json({ error: message }, 400);
  }
});

app.get("/api/swarms/:id", (c) => {
  const detail = swarmManager.getSwarmDetail(c.req.param("id"));
  if (!detail) {
    return c.json({ error: "Swarm not found" }, 404);
  }
  return c.json(detail);
});

app.post("/api/swarms/:id/messages", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req
    .json()
    .catch(() => ({}))) as Partial<PostSwarmMessageRequest>;
  try {
    const message = await swarmManager.postMessage(
      id,
      body.from?.trim() || "user",
      body.text ?? "",
    );
    return c.json({ message }, 201);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to post swarm message";
    return c.json({ error: message }, 400);
  }
});

app.post("/api/swarms/:id/approval", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req
    .json()
    .catch(() => ({}))) as Partial<ResolveSwarmApprovalRequest>;
  if (body.decision !== "approved" && body.decision !== "rejected") {
    return c.json(
      { error: "decision must be 'approved' or 'rejected'" },
      400,
    );
  }
  try {
    const detail = await swarmManager.resolveApproval(
      id,
      body.decision,
      body.comment,
    );
    return c.json(detail);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to resolve approval";
    return c.json({ error: message }, 400);
  }
});

app.post("/api/swarms/:id/cancel", async (c) => {
  const id = c.req.param("id");
  try {
    const detail = await swarmManager.cancelSwarm(id);
    return c.json(detail);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to cancel swarm";
    return c.json({ error: message }, 400);
  }
});

app.post("/api/swarms/:id/resume", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req
    .json()
    .catch(() => ({}))) as Partial<ResumeSwarmRequest>;
  try {
    const detail = await swarmManager.resumeSwarm(id, body.message);
    return c.json(detail);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to resume swarm";
    return c.json({ error: message }, 400);
  }
});

app.delete("/api/swarms/:id", async (c) => {
  const deleted = await swarmManager.deleteSwarm(c.req.param("id"));
  if (!deleted) {
    return c.json({ error: "Swarm not found" }, 404);
  }
  return c.json({ ok: true });
});

app.get("/api/tasks", (c) => {
  const sessionId = c.req.query("sessionId")?.trim() || undefined;
  return c.json({ tasks: taskManager.listTasks(sessionId) });
});

app.get("/api/tasks/:id/logs", (c) => {
  const id = c.req.param("id");
  const rawTail = c.req.query("tail");
  const parsedTail = rawTail ? Number(rawTail) : undefined;
  const tailChars =
    parsedTail !== undefined && Number.isFinite(parsedTail) && parsedTail > 0
      ? Math.floor(parsedTail)
      : undefined;
  const logs = taskManager.getTaskLogs(id, tailChars);
  if (!logs) {
    return c.json({ error: "Task not found" }, 404);
  }
  return c.json(logs);
});

app.post("/api/tasks/:id/kill", (c) => {
  const id = c.req.param("id");
  const task = taskManager.getTask(id);
  if (!task) {
    return c.json({ error: "Task not found" }, 404);
  }
  const killed = taskManager.killTask(id);
  return c.json({ ok: true, killed, task: taskManager.getTask(id) });
});

app.get("/api/events", (c) => {
  return streamSSE(c, async (stream) => {
    let closed = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let writeQueue = Promise.resolve();
    let resolveDone!: () => void;
    const donePromise = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    const stopHeartbeat = () => {
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    const send = (event: GlobalRunEvent) => {
      if (closed) return;
      writeQueue = writeQueue.then(async () => {
        if (closed) return;
        try {
          await stream.writeSSE({
            event: event.type,
            data: JSON.stringify(event),
          });
        } catch {
          closed = true;
          stopHeartbeat();
          resolveDone();
        }
      });
    };

    const unsubscribe = runManager.subscribeGlobalRuns((event) => {
      send(event);
    });

    stream.onAbort(() => {
      closed = true;
      stopHeartbeat();
      unsubscribe();
      resolveDone();
    });

    heartbeatTimer = setInterval(() => {
      send({ type: "ping" });
    }, 15_000);

    send({ type: "ping" });

    try {
      await donePromise;
    } finally {
      closed = true;
      stopHeartbeat();
      unsubscribe();
    }
  });
});

app.get("/api/sessions/:id/stream", (c) => {
  const sessionId = c.req.param("id");
  return streamSSE(c, async (stream) => {
    let closed = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let writeQueue = Promise.resolve();
    let resolveDone!: () => void;
    const donePromise = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    const stopHeartbeat = () => {
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    const send = (event: ChatStreamEvent, finishAfter = false) => {
      if (closed) return;
      writeQueue = writeQueue.then(async () => {
        if (closed) return;
        try {
          await stream.writeSSE({
            event: event.type,
            data: JSON.stringify(event),
          });
        } catch {
          closed = true;
          stopHeartbeat();
          resolveDone();
          return;
        }
        if (finishAfter) {
          resolveDone();
        }
      });
    };

    let unsubscribe: () => void = () => {};

    // Disconnecting SSE ONLY detaches this viewer; it NEVER aborts the run.
    stream.onAbort(() => {
      closed = true;
      stopHeartbeat();
      unsubscribe();
      resolveDone();
    });

    heartbeatTimer = setInterval(() => {
      send({ type: "ping" });
    }, 15_000);

    unsubscribe = runManager.attachSessionStream(sessionId, (event) => {
      const isTerminal = event.type === "done" || event.type === "error";
      send(event, isTerminal);
    });

    try {
      await donePromise;
      await writeQueue;
    } finally {
      closed = true;
      stopHeartbeat();
      unsubscribe();
    }
  });
});

app.post("/api/chat/start", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Partial<ChatRequest>;
  let images: ChatRequest["images"];
  try {
    images = validateChatImages(body.images);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Invalid image attachments";
    return c.json({ error: message }, 400);
  }

  const prompt = body.prompt?.trim() || (images && images.length > 0 ? "请查看图片" : "");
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

  try {
    const runId = runManager.startRun(session, prompt, { images });
    const payload: StartChatResponse = {
      session: buildSessionSummary(session),
      runId,
    };
    return c.json(payload, 202);
  } catch (err) {
    if (err instanceof RunConflictError) {
      return c.json({ error: err.message }, 409);
    }
    const message =
      err instanceof Error ? err.message : "Failed to start chat run";
    return c.json({ error: message }, 500);
  }
});

app.post("/api/chat", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Partial<ChatRequest>;
  let images: ChatRequest["images"];
  try {
    images = validateChatImages(body.images);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Invalid image attachments";
    return c.json({ error: message }, 400);
  }

  const prompt = body.prompt?.trim() || (images && images.length > 0 ? "请查看图片" : "");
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

  try {
    runManager.startRun(session, prompt, { images });
  } catch (err) {
    if (err instanceof RunConflictError) {
      return c.json({ error: err.message }, 409);
    }
    const message =
      err instanceof Error ? err.message : "Failed to start chat run";
    return c.json({ error: message }, 500);
  }

  const sessionId = session.sessionId;
  const sessionSummary = buildSessionSummary(session);

  return streamSSE(c, async (stream) => {
    let closed = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let writeQueue = Promise.resolve();
    let resolveDone!: () => void;
    const donePromise = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    const stopHeartbeat = () => {
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    const send = (event: ChatStreamEvent, finishAfter = false) => {
      if (closed) return;
      writeQueue = writeQueue.then(async () => {
        if (closed) return;
        try {
          await stream.writeSSE({
            event: event.type,
            data: JSON.stringify(event),
          });
        } catch {
          closed = true;
          stopHeartbeat();
          resolveDone();
          return;
        }
        if (finishAfter) {
          resolveDone();
        }
      });
    };

    let unsubscribe: () => void = () => {};

    stream.onAbort(() => {
      closed = true;
      stopHeartbeat();
      unsubscribe();
      resolveDone();
    });

    heartbeatTimer = setInterval(() => {
      send({ type: "ping" });
    }, 15_000);

    send({ type: "session_ready", session: sessionSummary });

    unsubscribe = runManager.attachSessionStream(sessionId, (event) => {
      const isTerminal = event.type === "done" || event.type === "error";
      send(event, isTerminal);
    });

    try {
      await donePromise;
      await writeQueue;
    } finally {
      closed = true;
      stopHeartbeat();
      unsubscribe();
    }
  });
});

app.post("/api/sessions/:id/abort", async (c) => {
  const id = c.req.param("id");
  const abortedRun = await runManager.abortSessionRun(id);
  if (!abortedRun) {
    const session = await getOrOpenSession(id);
    if (session) {
      await session.abort();
    }
  }
  return c.json({ ok: true });
});

app.post("/api/chat/abort", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    sessionId?: string;
  };
  if (!body.sessionId) {
    return c.json({ ok: false, error: "sessionId is required" }, 400);
  }
  const abortedRun = await runManager.abortSessionRun(body.sessionId);
  if (!abortedRun) {
    const session = await getOrOpenSession(body.sessionId);
    if (session) {
      await session.abort();
    }
  }
  return c.json({ ok: true });
});

const port = Number(process.env.PORT ?? 3001);

const server = serve(
  {
    fetch: app.fetch,
    port,
    hostname: "127.0.0.1",
  },
  (info) => {
    console.log(`[server] listening on http://${info.address}:${info.port}`);
  },
);

const handleShutdown = () => {
  taskManager.killAllTasks();
  server.close();
  process.exit(0);
};

process.once("SIGINT", handleShutdown);
process.once("SIGTERM", handleShutdown);
