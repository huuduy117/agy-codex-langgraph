import type {
  CreateRunPayload,
  FsListResult,
  HealthInfo,
  ModelCatalog,
  RunSnapshot,
  WorkspaceInspection,
} from "./types";

export class ApiRequestError extends Error {
  readonly status: number;
  readonly issues: string[];

  constructor(message: string, status: number, issues: string[] = []) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.issues = issues;
  }
}

export async function postEpic(url:string,data:unknown) {
  return handleJson<Record<string,unknown>>(await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)}));
}

async function handleJson<T>(res: Response): Promise<T> {
  const data = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    const message =
      typeof data.error === "string"
        ? data.error
        : `Request failed with HTTP ${res.status}`;
    const issues = Array.isArray(data.issues)
      ? data.issues.map(String)
      : [];
    throw new ApiRequestError(message, res.status, issues);
  }
  return data as T;
}

export async function fetchHealth(): Promise<HealthInfo> {
  const res = await fetch("/api/health");
  return handleJson<HealthInfo>(res);
}

export async function fetchModelCatalog(
  refresh = false
): Promise<ModelCatalog> {
  const query = refresh ? "?refresh=1" : "";
  const res = await fetch(`/api/models${query}`);
  return handleJson<ModelCatalog>(res);
}

export async function listDirectory(
  targetPath?: string
): Promise<FsListResult> {
  const query = targetPath ? `?path=${encodeURIComponent(targetPath)}` : "";
  const res = await fetch(`/api/fs/list${query}`);
  return handleJson<FsListResult>(res);
}

export async function inspectWorkspaceApi(
  targetPath: string
): Promise<WorkspaceInspection> {
  const res = await fetch("/api/workspaces/inspect", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: targetPath }),
  });
  return handleJson<WorkspaceInspection>(res);
}

export async function fetchRuns(query=""): Promise<RunSnapshot[]> {
  const res = await fetch("/api/runs"+query);
  const data = await handleJson<{ runs: RunSnapshot[] }>(res);
  return data.runs;
}

export async function deleteHistory(id:string){
  return handleJson(await fetch("/api/runs/"+encodeURIComponent(id)+"/history",{method:"DELETE",headers:{"Content-Type":"application/json"},body:JSON.stringify({confirm:id})}));
}
export interface Usage {
 calls:number;agentMs:number;verifyMs:number;integrationMs:number;queueMs:number;waitMs:number;
 tokenSamples:number;costSamples:number;tokens:number|null;costUsd:number|null;
}
export const reportPath=(id:string)=>"/api/runs/"+encodeURIComponent(id)+"/report";
export async function fetchUsage(id:string){
 return handleJson<{usage:Usage;epic?:Usage}>(await fetch(reportPath(id)));
}
export async function createRun(
  payload: CreateRunPayload
): Promise<{ threadId: string; run: RunSnapshot }> {
  const res = await fetch("/api/runs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleJson<{ threadId: string; run: RunSnapshot }>(res);
}

export async function removeTaskTree(threadId:string) {
 return handleJson(await fetch("/api/runs/"+encodeURIComponent(threadId)+"/cleanup",{method:"POST"}));
}

export async function fetchRun(threadId: string): Promise<RunSnapshot> {
  const res = await fetch(`/api/runs/${encodeURIComponent(threadId)}`);
  return handleJson<RunSnapshot>(res);
}

export async function resumeRun(
  threadId: string,
  payload: Record<string, unknown>
): Promise<{ threadId: string; status: string }> {
  const res = await fetch(`/api/runs/${encodeURIComponent(threadId)}/resume`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleJson<{ threadId: string; status: string }>(res);
}

export async function parkRun(
  threadId: string,
  reason?: string
): Promise<{ ok: boolean; snapshot: RunSnapshot }> {
  const res = await fetch(`/api/runs/${encodeURIComponent(threadId)}/park`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(reason ? { reason } : {}),
  });
  return handleJson<{ ok: boolean; snapshot: RunSnapshot }>(res);
}

export async function stopRun(
  threadId: string
): Promise<{ threadId: string; status: string }> {
  const res = await fetch(`/api/runs/${encodeURIComponent(threadId)}/stop`, {
    method: "POST",
  });
  return handleJson<{ threadId: string; status: string }>(res);
}

export async function clearRunLogs(threadId: string): Promise<void> {
  const res = await fetch(`/api/runs/${encodeURIComponent(threadId)}/logs`, {
    method: "DELETE",
  });
  await handleJson(res);
}

export function subscribeRunEvents(
  threadId: string,
  onSnapshot: (snapshot: RunSnapshot) => void
): () => void {
  const source = new EventSource(
    `/api/runs/${encodeURIComponent(threadId)}/events`
  );

  const handleSnapshot = (ev: MessageEvent<string>) => {
    try {
      const parsed = JSON.parse(ev.data) as RunSnapshot;
      onSnapshot(parsed);
    } catch {
      // Ignore malformed SSE frames
    }
  };

  const handleStep = (ev: MessageEvent<string>) => {
    try {
      const parsed = JSON.parse(ev.data) as { snapshot: RunSnapshot };
      if (parsed.snapshot) {
        onSnapshot(parsed.snapshot);
      }
    } catch {
      // Ignore malformed SSE frames
    }
  };

  let reconnecting=false;
  source.addEventListener("error",()=>{reconnecting=true;});
  source.addEventListener("open",()=>{
    if(!reconnecting)return;
    reconnecting=false;
    void fetchRun(threadId).then(onSnapshot).catch(()=>{ /* subsequent SSE frames refresh state */ });
  });
  source.addEventListener("snapshot", handleSnapshot as EventListener);
  source.addEventListener("step", handleStep as EventListener);
  source.addEventListener("interrupt", handleSnapshot as EventListener);
  source.addEventListener("complete", handleSnapshot as EventListener);
  source.addEventListener("error", handleSnapshot as EventListener);

  return () => {
    source.close();
  };
}

export async function resumeQueue(queueId: string) {
  return handleJson(await fetch(`/api/queues/${queueId}/resume`, {method: "POST"}));
}

type RunUpdate = Pick<RunSnapshot, "threadId" | "queueId" | "queuePaused" | "runStatus" | "activeNode" | "updatedAt">;

export function subscribeQueues(onUpdate: (change: RunUpdate) => void, onConnect: () => void) {
  const events = new EventSource("/api/queues/events");
  events.addEventListener("ready", onConnect);
  events.onmessage = event => onUpdate(JSON.parse(event.data));
  return () => events.close();
}

export interface RecoveryPreview {
  uncertainAttempt?:string;
  token: string;
  files: string[];
  untracked: string[];
  iterationFiles: string[];
  blocks: string[];
  diff: string;
  node: string | null;
  iteration: number;
}

export async function inspectRecovery(id: string) {
  return handleJson<RecoveryPreview>(await fetch(`/api/runs/${encodeURIComponent(id)}/recovery`, { cache: "no-store" }));
}

export async function confirmRecovery(id: string, token: string,retryAttempt?:string) {
  return handleJson(await fetch(`/api/runs/${encodeURIComponent(id)}/recovery`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token,retryAttempt }),
  }));
}
