import type {
  CompactResponse,
  SessionDetail,
  SessionSummary,
  UpdateSkillsRequest,
  WorkspaceResponse,
  WorkspaceSkillsResponse,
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

export async function updateWorkspaceCwd(
  cwd: string,
): Promise<WorkspaceResponse> {
  const res = await fetch("/api/workspace", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cwd }),
  });
  const data = (await res.json()) as WorkspaceResponse & { error?: string };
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
