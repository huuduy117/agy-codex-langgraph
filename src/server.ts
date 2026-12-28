import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Command, MemorySaver } from "@langchain/langgraph";
import { z } from "zod";
import { createAdapters, type CreateAdaptersOptions } from "./adapters/factory.js";
import type { DryRunScenario } from "./adapters/mockAdapters.js";
import type {
  AdapterBundle,
  SubprocessRunnerFn,
} from "./adapters/types.js";
import {
  CodexSandboxSchema,
  loadEnvConfig,
  type CodexSandboxMode,
  type EnvConfig,
} from "./config/env.js";
import { createWorkflowGraph } from "./graph/workflowGraph.js";
import type { HumanEscalationInterruptPayload } from "./nodes/humanEscalationNode.js";
import type { PlanApprovalInterruptPayload } from "./nodes/humanPlanGateNode.js";
import type { StepLogEvent, WorkflowLogger } from "./observability/logger.js";
import {
  createModelCatalogService,
  RunAgentConfigsSchema,
  type RunAgentConfigs,
} from "./server/modelCatalog.js";
import {
  FsPathError,
  inspectWorkspace,
  listDirectoryEntries,
} from "./server/workspaceService.js";
import {
  EscalationResumeSchema,
  PlanGateResumeSchema,
} from "./state/schemas.js";
import type { WorkflowState } from "./state/workflowState.js";
import { DeterministicVerifier } from "./verify/verifier.js";

export type RunLifecycleStatus =
  | "running"
  | "paused"
  | "done"
  | "failed"
  | "stopped";

export type PendingInterruptPayload =
  | PlanApprovalInterruptPayload
  | HumanEscalationInterruptPayload;

export interface VisitedEdge {
  source: string;
  target: string;
}

export interface ResolvedAgentSetting {
  model: string | null;
  effort: string | null;
}

export interface ResolvedRunAgentConfigs {
  agyPlanner: ResolvedAgentSetting;
  codexWorker: ResolvedAgentSetting;
  agyReviewer: ResolvedAgentSetting;
}

export interface RunSnapshot {
  threadId: string;
  createdAt: string;
  updatedAt: string;
  task: string;
  repoPath: string;
  dryRun: boolean;
  dryRunScenario: DryRunScenario;
  autoApprovePlan: boolean;
  maxIterations: number;
  codexSandbox: CodexSandboxMode;
  agentTimeoutMs: number;
  verifyCommands: string[];
  agentConfigs: ResolvedRunAgentConfigs;
  runStatus: RunLifecycleStatus;
  activeNode: string | null;
  visitedNodes: string[];
  visitedEdges: VisitedEdge[];
  state: Partial<WorkflowState>;
  pendingInterrupt: PendingInterruptPayload | null;
  logs: StepLogEvent[];
  errorMessage: string | null;
}

export interface WorkflowServerOptions {
  host?: string;
  port?: number;
  envConfig?: EnvConfig;
  defaultStepDelayMs?: number;
  staticDir?: string;
  modelCatalogRunner?: SubprocessRunnerFn;
  codexConfigPath?: string;
  adapterFactory?: (
    config: EnvConfig,
    options: CreateAdaptersOptions
  ) => AdapterBundle;
}

export interface RunningWorkflowServer {
  server: Server;
  host: string;
  port: number;
  baseUrl: string;
  close(): Promise<void>;
}

const CreateRunRequestSchema = z.object({
  task: z.string().trim().min(1, "Task description is required."),
  repoPath: z.string().trim().optional(),
  dryRun: z.boolean().default(true),
  dryRunScenario: z.enum(["approve", "revise", "escalate"]).default("revise"),
  autoApprovePlan: z.boolean().default(false),
  maxIterations: z.number().int().min(1).max(20).optional(),
  stepDelayMs: z.number().int().min(0).max(3000).optional(),
  codexSandbox: CodexSandboxSchema.optional(),
  agentTimeoutMs: z.number().int().min(10_000).max(1_800_000).optional(),
  verifyCommands: z.array(z.string().trim().min(1)).max(12).optional(),
  agentConfigs: RunAgentConfigsSchema.optional(),
});

const InspectWorkspaceRequestSchema = z.object({
  path: z.string().trim().min(1, "Workspace path is required."),
});

interface RunSession {
  snapshot: RunSnapshot;
  graph: ReturnType<typeof createWorkflowGraph>;
  abortController: AbortController;
  sseClients: Set<ServerResponse>;
}

const MAX_BODY_BYTES = 512 * 1024;

function delayWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Workflow run aborted by user."));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Workflow run aborted by user."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function resolveRunAgentConfigs(
  envConfig: EnvConfig,
  overrides?: RunAgentConfigs
): ResolvedRunAgentConfigs {
  return {
    agyPlanner: {
      model: overrides?.agyPlanner?.model ?? envConfig.agyModel ?? null,
      effort: overrides?.agyPlanner?.effort ?? envConfig.agyEffort ?? null,
    },
    codexWorker: {
      model: overrides?.codexWorker?.model ?? envConfig.codexModel ?? null,
      effort: overrides?.codexWorker?.effort ?? envConfig.codexEffort ?? null,
    },
    agyReviewer: {
      model: overrides?.agyReviewer?.model ?? envConfig.agyModel ?? null,
      effort: overrides?.agyReviewer?.effort ?? envConfig.agyEffort ?? null,
    },
  };
}

function wrapAdaptersForStreaming(
  adapters: AdapterBundle,
  stepDelayMs: number,
  onNodeStart: (node: string) => void
): AdapterBundle {
  const reviewerBase = adapters.agyReviewer ?? adapters.agy;
  return {
    agy: {
      name: adapters.agy.name,
      async plan(input, signal) {
        onNodeStart("agy_planner");
        await delayWithSignal(stepDelayMs, signal);
        return adapters.agy.plan(input, signal);
      },
      async review(input, signal) {
        onNodeStart("agy_reviewer");
        await delayWithSignal(stepDelayMs, signal);
        return reviewerBase.review(input, signal);
      },
    },
    agyReviewer: {
      name: reviewerBase.name,
      async plan(input, signal) {
        onNodeStart("agy_planner");
        await delayWithSignal(stepDelayMs, signal);
        return reviewerBase.plan(input, signal);
      },
      async review(input, signal) {
        onNodeStart("agy_reviewer");
        await delayWithSignal(stepDelayMs, signal);
        return reviewerBase.review(input, signal);
      },
    },
    codex: {
      name: adapters.codex.name,
      async execute(input, signal) {
        onNodeStart("codex_worker");
        await delayWithSignal(stepDelayMs, signal);
        return adapters.codex.execute(input, signal);
      },
    },
    verifier: {
      captureBaseline(repoPath) {
        return adapters.verifier.captureBaseline(repoPath);
      },
      async verify(input, signal) {
        onNodeStart("verify_node");
        await delayWithSignal(stepDelayMs, signal);
        return adapters.verifier.verify(input, signal);
      },
    },
  };
}

function setCorsHeaders(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (
    origin &&
    /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)
  ) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET, POST, DELETE, OPTIONS"
  );
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  payload: unknown
): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new Error("Request body exceeds 512 KB limit.");
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw) as unknown;
}

function formatZodIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const loc =
      issue.path.length > 0 ? issue.path.map(String).join(".") : "body";
    return `${loc}: ${issue.message}`;
  });
}

function broadcastSse(
  session: RunSession,
  eventName: string,
  payload: unknown
): void {
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of session.sseClients) {
    if (!client.writableEnded) {
      client.write(frame);
    } else {
      session.sseClients.delete(client);
    }
  }
}

function recordEdge(session: RunSession, source: string, target: string): void {
  const exists = session.snapshot.visitedEdges.some(
    (e) => e.source === source && e.target === target
  );
  if (!exists) {
    session.snapshot.visitedEdges.push({ source, target });
  }
}

function recordNode(session: RunSession, node: string): void {
  if (!session.snapshot.visitedNodes.includes(node)) {
    session.snapshot.visitedNodes.push(node);
  }
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

async function tryServeStatic(
  staticDir: string,
  urlPath: string,
  res: ServerResponse
): Promise<boolean> {
  const cleanRel =
    urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  const resolvedRoot = path.resolve(staticDir);
  let targetPath = path.resolve(resolvedRoot, cleanRel);

  if (
    targetPath !== resolvedRoot &&
    !targetPath.startsWith(resolvedRoot + path.sep)
  ) {
    return false;
  }

  try {
    const info = await stat(targetPath);
    if (!info.isFile()) {
      targetPath = path.join(resolvedRoot, "index.html");
    }
  } catch {
    targetPath = path.join(resolvedRoot, "index.html");
  }

  try {
    const data = await readFile(targetPath);
    const ext = path.extname(targetPath).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
      "Content-Length": data.length,
    });
    res.end(data);
    return true;
  } catch {
    return false;
  }
}

export async function createWorkflowServer(
  options: WorkflowServerOptions = {}
): Promise<RunningWorkflowServer> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? Number(process.env.UI_API_PORT ?? 4380);
  const envConfig = options.envConfig ?? loadEnvConfig(process.env);
  const defaultStepDelayMs = options.defaultStepDelayMs ?? 380;
  const staticDir =
    options.staticDir ??
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "web", "dist");

  const modelCatalogService = createModelCatalogService({
    envConfig,
    runner: options.modelCatalogRunner,
    codexConfigPath: options.codexConfigPath,
  });

  const sessions = new Map<string, RunSession>();

  const syncGraphSnapshot = async (session: RunSession): Promise<void> => {
    const runConfig = { configurable: { thread_id: session.snapshot.threadId } };
    const graphState = await session.graph.getState(runConfig);
    const values = (graphState.values ?? {}) as Partial<WorkflowState>;
    const pendingInterrupt =
      (graphState.tasks
        .flatMap((t) => t.interrupts ?? [])
        .at(0)?.value as PendingInterruptPayload | undefined) ?? null;

    session.snapshot.state = values;
    session.snapshot.pendingInterrupt = pendingInterrupt;
    session.snapshot.updatedAt = new Date().toISOString();

    if (session.abortController.signal.aborted) {
      session.snapshot.runStatus = "stopped";
      session.snapshot.activeNode = null;
      return;
    }

    if (pendingInterrupt) {
      session.snapshot.runStatus = "paused";
      session.snapshot.activeNode =
        pendingInterrupt.type === "plan_approval"
          ? "human_plan_gate"
          : "human_escalation";
      recordNode(session, session.snapshot.activeNode);
      broadcastSse(session, "interrupt", session.snapshot);
      return;
    }

    session.snapshot.activeNode = null;
    if (values.status === "DONE") {
      recordNode(session, "done");
      recordEdge(session, "agy_reviewer", "done");
      session.snapshot.runStatus = "done";
      broadcastSse(session, "complete", session.snapshot);
    } else if (values.status === "FAILED") {
      recordNode(session, "failed");
      session.snapshot.runStatus = "failed";
      broadcastSse(session, "complete", session.snapshot);
    }
  };

  const executeRun = async (
    session: RunSession,
    input: Parameters<RunSession["graph"]["invoke"]>[0]
  ): Promise<void> => {
    const runConfig = {
      configurable: { thread_id: session.snapshot.threadId },
      signal: session.abortController.signal,
    };

    try {
      session.snapshot.runStatus = "running";
      session.snapshot.pendingInterrupt = null;
      session.snapshot.errorMessage = null;
      session.snapshot.updatedAt = new Date().toISOString();
      broadcastSse(session, "snapshot", session.snapshot);

      await session.graph.invoke(input, runConfig);
      await syncGraphSnapshot(session);
    } catch (err) {
      // Best-effort sync of latest checkpointed state so prior completed steps
      // (e.g. codex_worker, verify_node, diff, iteration) remain visible in UI after a downstream crash
      try {
        const graphState = await session.graph.getState({
          configurable: { thread_id: session.snapshot.threadId },
        });
        if (graphState?.values && typeof graphState.values === "object") {
          session.snapshot.state = graphState.values as Partial<WorkflowState>;
        }
      } catch {
        // Ignore checkpoint read errors during failure reporting
      }

      session.snapshot.updatedAt = new Date().toISOString();
      session.snapshot.activeNode = null;

      if (session.abortController.signal.aborted) {
        session.snapshot.runStatus = "stopped";
        session.snapshot.errorMessage = "Run stopped by user.";
        broadcastSse(session, "complete", session.snapshot);
        return;
      }

      session.snapshot.runStatus = "failed";
      session.snapshot.errorMessage =
        err instanceof Error ? err.message : String(err);
      broadcastSse(session, "error", session.snapshot);
    }
  };

  const server = createServer((req, res) => {
    void (async () => {
      setCorsHeaders(req, res);

      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      const url = new URL(req.url ?? "/", `http://${host}:${port}`);
      const pathname = url.pathname;

      if (req.method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, {
          ok: true,
          host,
          cwd: process.cwd(),
          defaults: {
            repoPath: process.cwd(),
            agyMode: envConfig.agyMode,
            codexMode: envConfig.codexMode,
            codexSandbox: envConfig.codexSandbox,
            agentTimeoutMs: envConfig.agentTimeoutMs,
            agyModel: envConfig.agyModel ?? null,
            agyEffort: envConfig.agyEffort ?? null,
            codexModel: envConfig.codexModel ?? null,
            codexEffort: envConfig.codexEffort ?? null,
            maxIterations: envConfig.maxIterations,
            verifyCommands: envConfig.verifyCommands,
          },
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/models") {
        const refreshParam = url.searchParams.get("refresh");
        const forceRefresh = refreshParam === "1" || refreshParam === "true";
        const catalog = await modelCatalogService.getCatalog(forceRefresh);
        sendJson(res, 200, catalog);
        return;
      }

      if (req.method === "GET" && pathname === "/api/fs/list") {
        const targetPath = url.searchParams.get("path") ?? undefined;
        try {
          const listing = await listDirectoryEntries(targetPath);
          sendJson(res, 200, listing);
        } catch (err) {
          if (err instanceof FsPathError) {
            sendJson(res, err.statusCode, { error: err.message });
          } else {
            sendJson(res, 400, {
              error:
                err instanceof Error ? err.message : "Failed to list directory",
            });
          }
        }
        return;
      }

      if (req.method === "POST" && pathname === "/api/workspaces/inspect") {
        let body: unknown;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJson(res, 400, {
            error: err instanceof Error ? err.message : "Invalid JSON body",
          });
          return;
        }

        const parsed = InspectWorkspaceRequestSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, {
            error: "Invalid workspace inspection request",
            issues: formatZodIssues(parsed.error),
          });
          return;
        }

        const inspection = await inspectWorkspace(parsed.data.path);
        sendJson(res, 200, inspection);
        return;
      }

      if (req.method === "GET" && pathname === "/api/runs") {
        const list = Array.from(sessions.values())
          .map((s) => s.snapshot)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        sendJson(res, 200, { runs: list });
        return;
      }

      if (req.method === "POST" && pathname === "/api/runs") {
        let body: unknown;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJson(res, 400, {
            error: err instanceof Error ? err.message : "Invalid JSON body",
          });
          return;
        }

        const parsed = CreateRunRequestSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, {
            error: "Invalid run parameters",
            issues: formatZodIssues(parsed.error),
          });
          return;
        }

        const params = parsed.data;
        const threadId = randomUUID();
        const now = new Date().toISOString();
        const rawRepo = params.repoPath?.trim() ?? "";
        const unquotedRepo =
          (rawRepo.startsWith('"') && rawRepo.endsWith('"')) ||
          (rawRepo.startsWith("'") && rawRepo.endsWith("'"))
            ? rawRepo.slice(1, -1).trim()
            : rawRepo;
        const repoPath = unquotedRepo || process.cwd();
        const maxIterations = params.maxIterations ?? envConfig.maxIterations;
        const codexSandbox = params.codexSandbox ?? envConfig.codexSandbox;
        const agentTimeoutMs =
          params.agentTimeoutMs ?? envConfig.agentTimeoutMs;
        const verifyCommands =
          params.verifyCommands && params.verifyCommands.length > 0
            ? params.verifyCommands
            : envConfig.verifyCommands;
        const resolvedAgentConfigs = resolveRunAgentConfigs(
          envConfig,
          params.agentConfigs
        );
        const stepDelayMs = params.dryRun
          ? (params.stepDelayMs ?? defaultStepDelayMs)
          : 0;

        if (!params.dryRun) {
          try {
            const repoStat = await stat(path.resolve(repoPath));
            if (!repoStat.isDirectory()) {
              sendJson(res, 400, {
                error: `Target workspace path is not a directory: ${repoPath}`,
              });
              return;
            }
          } catch {
            sendJson(res, 400, {
              error: `Target workspace directory does not exist: ${repoPath}`,
            });
            return;
          }
        }

        const realVerifier = params.dryRun
          ? undefined
          : new DeterministicVerifier({
              verifyCommands,
              verifyTimeoutMs: envConfig.verifyTimeoutMs,
              maxDiffChars: envConfig.maxDiffChars,
              maxErrorTailChars: envConfig.maxErrorTailChars,
            });

        const buildAdapters = options.adapterFactory ?? createAdapters;
        let rawAdapters;
        try {
          rawAdapters = buildAdapters(envConfig, {
            dryRun: params.dryRun,
            scenario: params.dryRunScenario,
            realVerifier,
            agentConfigs: params.agentConfigs,
            codexSandbox,
            agentTimeoutMs,
          });
        } catch (err) {
          sendJson(res, 400, {
            error: err instanceof Error ? err.message : String(err),
          });
          return;
        }

        const snapshot: RunSnapshot = {
          threadId,
          createdAt: now,
          updatedAt: now,
          task: params.task,
          repoPath,
          dryRun: params.dryRun,
          dryRunScenario: params.dryRunScenario,
          autoApprovePlan: params.autoApprovePlan,
          maxIterations,
          codexSandbox,
          agentTimeoutMs,
          verifyCommands,
          agentConfigs: resolvedAgentConfigs,
          runStatus: "running",
          activeNode: "agy_planner",
          visitedNodes: ["trigger"],
          visitedEdges: [{ source: "trigger", target: "agy_planner" }],
          state: {
            task: params.task,
            repoPath,
            autoApprovePlan: params.autoApprovePlan,
            iteration: 0,
            maxIterations,
            status: "PLANNING",
            history: [],
          },
          pendingInterrupt: null,
          logs: [],
          errorMessage: null,
        };

        const session: RunSession = {
          snapshot,
          graph: null as unknown as ReturnType<typeof createWorkflowGraph>,
          abortController: new AbortController(),
          sseClients: new Set(),
        };

        const wrappedAdapters = wrapAdaptersForStreaming(
          rawAdapters,
          stepDelayMs,
          (nodeName) => {
            session.snapshot.activeNode = nodeName;
            session.snapshot.updatedAt = new Date().toISOString();
            recordNode(session, nodeName);
            broadcastSse(session, "snapshot", session.snapshot);
          }
        );

        const logger: WorkflowLogger = {
          log(event) {
            session.snapshot.logs.push(event);
            session.snapshot.updatedAt = event.timestamp;
            recordNode(session, event.node);
            if (event.routeTo) {
              const targetId =
                event.routeTo === "END"
                  ? event.status === "DONE"
                    ? "done"
                    : "failed"
                  : event.routeTo;
              recordEdge(session, event.node, targetId);
            }
            if (event.decision === "PAUSED_AT_INTERRUPT") {
              session.snapshot.activeNode = event.node;
            }
            broadcastSse(session, "step", {
              event,
              snapshot: session.snapshot,
            });
          },
        };

        session.graph = createWorkflowGraph({
          agy: wrappedAdapters.agy,
          agyReviewer: wrappedAdapters.agyReviewer,
          codex: wrappedAdapters.codex,
          verifier: wrappedAdapters.verifier,
          checkpointer: new MemorySaver(),
          logger,
          maxHistoryEntries: envConfig.maxHistoryEntries,
          repoContextCollector: params.dryRun ? async () => "" : undefined,
        });

        sessions.set(threadId, session);

        void executeRun(session, {
          task: params.task,
          repoPath,
          autoApprovePlan: params.autoApprovePlan,
          maxIterations,
        });

        sendJson(res, 201, { threadId, run: session.snapshot });
        return;
      }

      const runMatch = /^\/api\/runs\/([^/]+)(?:\/(events|resume|stop|logs))?$/.exec(
        pathname
      );

      if (runMatch) {
        const threadId = decodeURIComponent(runMatch[1]!);
        const subRoute = runMatch[2];
        const session = sessions.get(threadId);

        if (!session) {
          sendJson(res, 404, { error: `Run "${threadId}" not found.` });
          return;
        }

        if (!subRoute && req.method === "GET") {
          sendJson(res, 200, session.snapshot);
          return;
        }

        if (subRoute === "events" && req.method === "GET") {
          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
          });
          session.sseClients.add(res);
          res.write(
            `event: snapshot\ndata: ${JSON.stringify(session.snapshot)}\n\n`
          );

          const heartbeat = setInterval(() => {
            if (!res.writableEnded) {
              res.write(": heartbeat\n\n");
            }
          }, 20_000);
          heartbeat.unref();

          req.on("close", () => {
            clearInterval(heartbeat);
            session.sseClients.delete(res);
          });
          return;
        }

        if (subRoute === "resume" && req.method === "POST") {
          if (
            session.snapshot.runStatus !== "paused" ||
            !session.snapshot.pendingInterrupt
          ) {
            sendJson(res, 409, {
              error: `Run "${threadId}" is not paused at an interrupt (status=${session.snapshot.runStatus}).`,
            });
            return;
          }

          let body: unknown;
          try {
            body = await readJsonBody(req);
          } catch (err) {
            sendJson(res, 400, {
              error: err instanceof Error ? err.message : "Invalid JSON body",
            });
            return;
          }

          // Pre-validate BEFORE calling Command({ resume }) so invalid input never poisons MemorySaver
          const pendingType = session.snapshot.pendingInterrupt.type;
          const validation =
            pendingType === "plan_approval"
              ? PlanGateResumeSchema.safeParse(body)
              : EscalationResumeSchema.safeParse(body);

          if (!validation.success) {
            sendJson(res, 400, {
              error: "Invalid HITL resume payload",
              issues: formatZodIssues(validation.error),
            });
            return;
          }

          void executeRun(
            session,
            new Command({ resume: validation.data })
          );

          sendJson(res, 202, {
            threadId,
            status: "running",
          });
          return;
        }

        if (subRoute === "stop" && req.method === "POST") {
          session.abortController.abort();
          session.snapshot.runStatus = "stopped";
          session.snapshot.activeNode = null;
          session.snapshot.updatedAt = new Date().toISOString();
          broadcastSse(session, "complete", session.snapshot);
          sendJson(res, 200, { threadId, status: "stopped" });
          return;
        }

        if (subRoute === "logs" && req.method === "DELETE") {
          session.snapshot.logs = [];
          session.snapshot.updatedAt = new Date().toISOString();
          broadcastSse(session, "snapshot", session.snapshot);
          sendJson(res, 200, { threadId, cleared: true });
          return;
        }
      }

      if (req.method === "GET" && !pathname.startsWith("/api/")) {
        const served = await tryServeStatic(staticDir, pathname, res);
        if (served) return;
      }

      sendJson(res, 404, { error: `Not found: ${req.method} ${pathname}` });
    })().catch((err) => {
      if (!res.headersSent) {
        sendJson(res, 500, {
          error: err instanceof Error ? err.message : "Internal server error",
        });
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;
  const boundPort = addr.port;
  const baseUrl = `http://${host}:${boundPort}`;

  return {
    server,
    host,
    port: boundPort,
    baseUrl,
    async close() {
      for (const session of sessions.values()) {
        session.abortController.abort();
        for (const client of session.sseClients) {
          if (!client.writableEnded) {
            client.end();
          }
        }
        session.sseClients.clear();
      }
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}

function loadLocalEnvFile(): void {
  const proc = process as NodeJS.Process & {
    loadEnvFile?: (path?: string) => void;
  };
  if (typeof proc.loadEnvFile !== "function") return;
  try {
    proc.loadEnvFile();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw err;
    }
  }
}

function isDirectEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const selfPath = path.resolve(fileURLToPath(import.meta.url));
  const invokedPath = path.resolve(entry);
  return process.platform === "win32"
    ? selfPath.toLowerCase() === invokedPath.toLowerCase()
    : selfPath === invokedPath;
}

if (isDirectEntrypoint()) {
  loadLocalEnvFile();
  createWorkflowServer().then(
    (srv) => {
      console.log(`AGY+Codex Workflow API server listening at ${srv.baseUrl}`);
    },
    (err) => {
      console.error("Failed to start workflow server:", err);
      process.exitCode = 1;
    }
  );
}
