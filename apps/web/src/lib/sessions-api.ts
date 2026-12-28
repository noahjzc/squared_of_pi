import type {
  BackgroundTaskLogsResponse,
  BackgroundTasksResponse,
  BackgroundTaskSummary,
  CompactResponse,
  GitDiffResponse,
  GitRevertRequest,
  McpServersResponse,
  ModelsResponse,
  NavigateTreeRequest,
  NavigateTreeResponse,
  PostSwarmMessageRequest,
  ResolveSwarmApprovalRequest,
  ResumeSwarmRequest,
  SessionDetail,
  SessionSummary,
  SessionTreeResponse,
  SwarmBoardMessage,
  SwarmDetail,
  SwarmSummary,
  UpdateMcpServerRequest,
  UpdateModelRequest,
  UpdateSkillsRequest,
  UpdateWorkspaceRequest,
  WorkspaceChildrenResponse,
  WorkspaceFilesResponse,
  WorkspaceResponse,
  WorkspaceSkillsResponse,
  WorkflowPluginSummary,
} from "@squared-of-pi/shared";

export async function fetchSessions(): Promise<SessionSummary[]> {
  const res = await fetch("/api/sessions");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { sessions: SessionSummary[] };
  return data.sessions;
}

export async function createSession(): Promise<SessionSummary> {
  const res = await fetch("/api/sessions", { method: "POST" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { session: SessionSummary };
  return data.session;
}

export async function fetchSessionDetail(id: string): Promise<SessionDetail> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as SessionDetail;
}

export async function deleteSessionById(id: string): Promise<void> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

export async function renameSessionById(
  id: string,
  name: string,
): Promise<SessionSummary> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const data = (await res.json()) as {
    session: SessionSummary;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error ?? `HTTP ${res.status}`);
  }
  return data.session;
}

export async function fetchWorkspaceFiles(
  q: string,
  limit = 40,
): Promise<WorkspaceFilesResponse> {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  params.set("limit", String(limit));
  const res = await fetch(`/api/workspace/files?${params.toString()}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as WorkspaceFilesResponse;
}

export async function compactSessionById(
  id: string,
  instructions?: string,
): Promise<CompactResponse> {
  const res = await fetch(
    `/api/sessions/${encodeURIComponent(id)}/compact`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ instructions }),
    },
  );
  const data = (await res.json()) as CompactResponse & { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `HTTP ${res.status}`);
  }
  return data;
}

export async function updateWorkspace(
  req: UpdateWorkspaceRequest,
): Promise<WorkspaceResponse> {
  const res = await fetch("/api/workspace", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  const data = (await res.json()) as WorkspaceResponse & { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `HTTP ${res.status}`);
  }
  return data;
}

export async function fetchWorkspaceChildren(
  dir: string,
): Promise<WorkspaceChildrenResponse> {
  const res = await fetch(
    `/api/workspace/children?dir=${encodeURIComponent(dir)}`,
  );
  const data = (await res.json()) as WorkspaceChildrenResponse & {
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error ?? `HTTP ${res.status}`);
  }
  return data;
}

export async function fetchGitDiff(): Promise<GitDiffResponse> {
  const res = await fetch("/api/git/diff");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as GitDiffResponse;
}

export async function revertGitFile(
  req: GitRevertRequest,
): Promise<GitDiffResponse> {
  const res = await fetch("/api/git/revert", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  const data = (await res.json()) as GitDiffResponse & { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `HTTP ${res.status}`);
  }
  return data;
}

export async function fetchModels(): Promise<ModelsResponse> {
  const res = await fetch("/api/models");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as ModelsResponse;
}

export async function updateModel(
  req: UpdateModelRequest,
): Promise<ModelsResponse> {
  const res = await fetch("/api/models", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  const data = (await res.json()) as ModelsResponse & { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `HTTP ${res.status}`);
  }
  return data;
}

export async function fetchSessionTree(
  sessionId: string,
): Promise<SessionTreeResponse> {
  const res = await fetch(
    `/api/sessions/${encodeURIComponent(sessionId)}/tree`,
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as SessionTreeResponse;
}

export async function navigateSessionTreeById(
  sessionId: string,
  req: NavigateTreeRequest,
): Promise<NavigateTreeResponse> {
  const res = await fetch(
    `/api/sessions/${encodeURIComponent(sessionId)}/navigate`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
    },
  );
  const data = (await res.json()) as NavigateTreeResponse & { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `HTTP ${res.status}`);
  }
  return data;
}

export async function fetchMcpServers(): Promise<McpServersResponse> {
  const res = await fetch("/api/mcp");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as McpServersResponse;
}

export async function updateMcpServer(
  name: string,
  req: UpdateMcpServerRequest,
): Promise<McpServersResponse> {
  const res = await fetch(`/api/mcp/${encodeURIComponent(name)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  const data = (await res.json()) as McpServersResponse & { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `HTTP ${res.status}`);
  }
  return data;
}

export async function fetchWorkspaceSkills(): Promise<WorkspaceSkillsResponse> {
  const res = await fetch("/api/skills");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as WorkspaceSkillsResponse;
}

export async function updateWorkspaceSkills(
  req: UpdateSkillsRequest,
): Promise<WorkspaceSkillsResponse> {
  const res = await fetch("/api/skills", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  const data = (await res.json()) as WorkspaceSkillsResponse & {
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error ?? `HTTP ${res.status}`);
  }
  return data;
}

export async function fetchBackgroundTasks(
  sessionId?: string,
): Promise<BackgroundTaskSummary[]> {
  const query = sessionId
    ? `?sessionId=${encodeURIComponent(sessionId)}`
    : "";
  const res = await fetch(`/api/tasks${query}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as BackgroundTasksResponse;
  return data.tasks;
}

export async function fetchBackgroundTaskLogs(
  taskId: string,
  tail?: number,
): Promise<BackgroundTaskLogsResponse> {
  const query = tail ? `?tail=${encodeURIComponent(String(tail))}` : "";
  const res = await fetch(
    `/api/tasks/${encodeURIComponent(taskId)}/logs${query}`,
  );
  const data = (await res.json()) as BackgroundTaskLogsResponse & {
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error ?? `HTTP ${res.status}`);
  }
  return data;
}

export async function killBackgroundTask(taskId: string): Promise<void> {
  const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/kill`, {
    method: "POST",
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `HTTP ${res.status}`);
  }
}

export async function fetchSwarms(): Promise<SwarmSummary[]> {
  const res = await fetch("/api/swarms");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { swarms: SwarmSummary[] };
  return data.swarms;
}

export async function fetchWorkflows(): Promise<WorkflowPluginSummary[]> {
  const res = await fetch("/api/workflows");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { workflows: WorkflowPluginSummary[] };
  return data.workflows;
}

export async function fetchSwarmDetail(id: string): Promise<SwarmDetail> {
  const res = await fetch(`/api/swarms/${encodeURIComponent(id)}`);
  const data = (await res.json()) as SwarmDetail & { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `HTTP ${res.status}`);
  }
  return data;
}

export async function postSwarmMessage(
  id: string,
  req: PostSwarmMessageRequest,
): Promise<SwarmBoardMessage> {
  const res = await fetch(`/api/swarms/${encodeURIComponent(id)}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  const data = (await res.json()) as {
    message: SwarmBoardMessage;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error ?? `HTTP ${res.status}`);
  }
  return data.message;
}

export async function resolveSwarmApproval(
  id: string,
  req: ResolveSwarmApprovalRequest,
): Promise<SwarmDetail> {
  const res = await fetch(`/api/swarms/${encodeURIComponent(id)}/approval`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  const data = (await res.json()) as SwarmDetail & { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `HTTP ${res.status}`);
  }
  return data;
}

export async function cancelSwarmById(id: string): Promise<SwarmDetail> {
  const res = await fetch(`/api/swarms/${encodeURIComponent(id)}/cancel`, {
    method: "POST",
  });
  const data = (await res.json()) as SwarmDetail & { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `HTTP ${res.status}`);
  }
  return data;
}

export async function resumeSwarmById(
  id: string,
  req?: ResumeSwarmRequest,
): Promise<SwarmDetail> {
  const res = await fetch(`/api/swarms/${encodeURIComponent(id)}/resume`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req ?? {}),
  });
  const data = (await res.json()) as SwarmDetail & { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `HTTP ${res.status}`);
  }
  return data;
}

export async function deleteSwarmById(id: string): Promise<void> {
  const res = await fetch(`/api/swarms/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `HTTP ${res.status}`);
  }
}
