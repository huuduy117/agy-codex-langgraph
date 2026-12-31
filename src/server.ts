import { resolveExecutable,runSubprocess } from "./adapters/subprocess.js";
import {applyChoice,InterviewChoice,type InterviewInterrupt} from "./nodes/interview.js";
import {Mode} from "./state/clarification.js";
import {assertTestsFrozen,validateCi,type CiInterrupt} from "./nodes/offload.js";
import {runTargeted,type Targeted} from "./verify/targeted.js";
import {Meter,uncertain,report,type Metrics,type BudgetInterrupt} from "./observability/metrics.js";
import {recordTiming} from "./observability/logger.js";
import {readRules,RulesDecision,type RulesInterrupt} from "./nodes/projectRules.js";
import {EpicSchema,draftEpic,expandEpic,integrated,replacement,type Membership} from "./server/epic.js";
import {checklistToEpicDraft,parseMarkdownChecklist} from "./server/checklistImport.js";
import {collectEpicLearnedNotes} from "./nodes/lessons.js";
import {collectRepoContext} from "./nodes/agyPlannerNode.js";
import {gitAt,taskEnv,planTree,provisionTree,validateTree,sourceDirty,cleanupTree,type TaskTree} from "./server/worktree.js";
import { inspectRecovery, processStillRunning } from "./server/recovery.js";
import { nextTask, workspaceKey } from "./server/runQueue.js";
import { createHash, randomUUID } from "node:crypto";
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
import { RunStore } from "./persistence/runStore.js";
import { Command } from "@langchain/langgraph";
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
import {FinalDecision} from "./state/schemas.js";
import {checkCandidate,type FinalInterrupt} from "./nodes/integration.js";
import type {QualityInterrupt} from "./nodes/qualityGate.js";
import {QualityDecision} from "./state/schemas.js";
import type { HumanEscalationInterruptPayload } from "./nodes/humanEscalationNode.js";
import type { PlanApprovalInterruptPayload } from "./nodes/humanPlanGateNode.js";
import type { StepLogEvent, WorkflowLogger } from "./observability/logger.js";
import {
  resolveTierAgentConfigs,
  TaskTierSchema,
  type TaskTier,
} from "./config/modelTiers.js";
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
import type { Verifier } from "./adapters/types.js";
import { DeterministicVerifier } from "./verify/verifier.js";

export type RunLifecycleStatus =
  | "queued"
  | "stopping"
  | "interrupted"
  | "running"
  | "paused"
  | "done"
  | "failed"
  | "stopped";

export type PendingInterruptPayload =
  | CiInterrupt
  | InterviewInterrupt
  | BudgetInterrupt
  | RulesInterrupt
  | FinalInterrupt
  | QualityInterrupt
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
  metrics?:Metrics;
  graphVersion?:number;
  retired?:boolean;
  draftEpic?:boolean;
  proposal?:z.infer<typeof EpicSchema>;
  targeted?:Targeted;
  interview?:{mode:z.infer<typeof Mode>;limit:number};
  epic?:Membership;
  queueHold?:boolean;
  parked?:boolean;
  parkedReason?:string;
  unparkedAt?:string;
  installDependencies?:boolean;
  isolate?:boolean;
  allowDirtyBase?:boolean;
  worktree?:TaskTree;
  finalReview?:boolean;
  strictGates?:boolean;
  policyHash?: string;
  childPid?: number;
  queueId: string;
  queuePaused: boolean;
  threadId: string;
  createdAt: string;
  updatedAt: string;
  task: string;
  repoPath: string;
  dryRun: boolean;
  dryRunScenario: DryRunScenario;
  stepDelayMs: number;
  autoApprovePlan: boolean;
  maxIterations: number;
  codexSandbox: CodexSandboxMode;
  agentTimeoutMs: number;
  verifyCommands: string[];
  tier?: TaskTier;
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
  databasePath?: string;
  envConfig?: EnvConfig;
  defaultStepDelayMs?: number;
  staticDir?: string;
  modelCatalogRunner?: SubprocessRunnerFn;
  codexConfigPath?: string;
  offloadFixture?:boolean;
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
  clarificationMode:Mode.optional(),
  clarificationMaxRounds:z.number().int().min(1).max(64).optional(),
  epic:EpicSchema.optional(),
  task: z.string().trim().min(1, "Task description is required."),
  repoPath: z.string().trim().optional(),
  allowDirtyBase:z.boolean().default(false),
  dryRun: z.boolean().default(true),
  dryRunScenario: z.enum(["approve", "revise", "escalate"]).default("revise"),
  autoApprovePlan: z.boolean().default(false),
  maxIterations: z.number().int().min(1).max(20).optional(),
  stepDelayMs: z.number().int().min(0).max(3000).optional(),
  codexSandbox: CodexSandboxSchema.optional(),
  agentTimeoutMs: z.number().int().min(10_000).max(1_800_000).optional(),
  verifyCommands: z.array(z.string().trim().min(1)).max(12).optional(),
  tier: TaskTierSchema.optional(),
  agentConfigs: RunAgentConfigsSchema.optional(),
});

const InspectWorkspaceRequestSchema = z.object({
  path: z.string().trim().min(1, "Workspace path is required."),
});

interface RunSession {
  snapshot: RunSnapshot;
  meter:Meter;
  verifier:Verifier;
  graph: ReturnType<typeof createWorkflowGraph>;
  abortController: AbortController;
  sseClients: Set<ServerResponse>;
  execution?: Promise<void>;
  runner:SubprocessRunnerFn;
  workers: Set<Promise<unknown>>;
}

const MAX_BODY_BYTES = 512 * 1024;

function redactLog(value: string) {
  return value
    .replace(/(Bearer\s+)[^\s,;"']+/gi, "$1[redacted]")
    .replace(/((?:[\w-]*(?:api[_-]?key|token|password|secret))["']?\s*[:=]\s*["']?)[^"'\s,;]+/gi, "$1[redacted]");
}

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
  overrides?: RunAgentConfigs,
  tier?: TaskTier
): ResolvedRunAgentConfigs {
  const effective = resolveTierAgentConfigs(
    tier,
    overrides,
    envConfig.modelTiers,
    envConfig
  );
  return {
    agyPlanner: {
      model: effective.agyPlanner?.model ?? envConfig.agyModel ?? null,
      effort: effective.agyPlanner?.effort ?? envConfig.agyEffort ?? null,
    },
    codexWorker: {
      model: effective.codexWorker?.model ?? envConfig[`${envConfig.workerRuntime}Model` as const] ?? null,
      effort: effective.codexWorker?.effort ?? envConfig[`${envConfig.workerRuntime}Effort` as const] ?? null,
    },
    agyReviewer: {
      model: effective.agyReviewer?.model ?? envConfig[`${envConfig.reviewerRuntime}Model` as const] ?? null,
      effort: effective.agyReviewer?.effort ?? envConfig[`${envConfig.reviewerRuntime}Effort` as const] ?? null,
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
      clarify: adapters.agy.clarify?.bind(adapters.agy),
      readRequirement: adapters.agy.readRequirement?.bind(adapters.agy),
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
  const store = new RunStore(options.databasePath);
  let closing = false;
  const subscribers = new Set<ServerResponse>();
  // Detect changed execution policy after restart without persisting CLI arguments or credentials.
  const policyHash = createHash("sha256").update(JSON.stringify([
    envConfig.agyMode, envConfig.agyBin, envConfig.agyExtraArgs,
    ...(envConfig.rulePolicies?[envConfig.rulePolicies]:[]),
    ...(envConfig.epicCheck?[envConfig.epicCheck]:[]),
    ...(envConfig.finalReview?["final-v1"]:[]),
    envConfig.codexMode, envConfig.codexBin, envConfig.codexExtraArgs,
    envConfig.codexApproveForMe, envConfig.verifyTimeoutMs, envConfig.maxDiffChars, ...(envConfig.gates?[envConfig.gates]:[]),
  ])).digest("hex");
  const localRuns=(queueId:string)=>Array.from(sessions.values()).filter(s=>s.snapshot.queueId===queueId);
  const queuePaused=(queue:string)=>localRuns(queue).some(s=>s.snapshot.queuePaused||s.snapshot.runStatus==="stopping");
  function announce(run: RunSnapshot) {
    if (!subscribers.size) return;
    const { threadId, queueId, queuePaused, runStatus, activeNode, updatedAt } = run;
    const message = JSON.stringify({ threadId, queueId, queuePaused, runStatus, activeNode, updatedAt, epic:run.epic, queueHold:run.queueHold, parked:run.parked });
    for (const subscriber of subscribers) subscriber.write("data: " + message + "\n\n");
  }

  function epicMetrics(run:RunSnapshot){
    const id=run.epic?.parent?.threadId??run.threadId;
    return localRuns(run.queueId).filter(({snapshot:s})=>s.threadId===id||s.epic?.parent?.threadId===id||
      (run.epic&&s.epic?.version===run.epic.version)).map(s=>s.meter.data);
  }
  async function sourceStamp(repo:string){
    let skill="fixture";
    if(!options.adapterFactory&&envConfig.agyMode==="cli"){
      const {executable,prefixArgs}=await resolveExecutable(envConfig.agyBin);
      const file=await stat(prefixArgs[0]??executable);
      skill=JSON.stringify([executable,prefixArgs,file.size,file.mtimeMs]);
    }
    return createHash("sha256").update(JSON.stringify([await gitAt(repo,"rev-parse","HEAD"),skill])).digest("hex");
  }
  async function checkResume(run:RunSnapshot){
    const s=run.state as WorkflowState,interview=s.clarification;
    if(run.dryRun)return;
    if(s.tdd)await assertTestsFrozen(s.repoPath,s.tdd);
    if(!interview)return;
    if(run.policyHash!==policyHash || interview.stamp!==await sourceStamp(s.repoPath))
      throw Error("HEAD or planner changed. Review requirements in a new run.");
    if(envConfig.rulePolicies){
      const rules=await readRules({source:run.repoPath,policies:envConfig.rulePolicies},s);
      if(rules?.version!==s.rules?.version)throw Error("Project rules changed. Review requirements again.");
    }
    if(!s.workspaceBaseline&&interview.context!==await collectRepoContext(s.repoPath,runSubprocess,s.task))
      throw Error("Context changed. Review requirements again.");
  }
  const offloadEnabled=!options.adapterFactory||!!options.offloadFixture;
  function createSession(snapshot: RunSnapshot): RunSession {
    const { stepDelayMs, dryRun, dryRunScenario, verifyCommands, codexSandbox, agentTimeoutMs } = snapshot;
    const offload=!dryRun && offloadEnabled;
    const agent = ({ model, effort }: ResolvedAgentSetting) => ({
      model: model ?? undefined, effort: effort ?? undefined,
    });
    const workers = new Set<Promise<unknown>>();
    const metrics=snapshot.metrics??={events:[]};
    const group=()=>snapshot.epic||snapshot.draftEpic?epicMetrics(snapshot):[metrics];
    const meter=new Meter(metrics,envConfig.budget,group,()=>{if(!closing)store.save(snapshot)},Date.now,{
     agy_planner:snapshot.agentConfigs.agyPlanner.model,codex_worker:snapshot.agentConfigs.codexWorker.model,agy_reviewer:snapshot.agentConfigs.agyReviewer.model
    },store.results(snapshot.threadId));
    const runner: SubprocessRunnerFn = meter.runner(async request => {
      session.abortController.signal.throwIfAborted();
      const work = runSubprocess({
        ...request, env:snapshot.worktree?taskEnv(snapshot.worktree,request.env):request.env, signal: request.signal ?? session.abortController.signal,
        onSpawn(pid) {
          snapshot.childPid = pid;
          store.save(snapshot);
        },
      });
      workers.add(work);
      try {
        return await work;
      } finally {
        workers.delete(work);
        delete snapshot.childPid;
        if (!closing) store.save(snapshot);
      }
    });
    const rawAdapters = (options.adapterFactory ?? createAdapters)({
      ...envConfig, agyModel: undefined, agyEffort: undefined,
      codexModel: undefined, codexEffort: undefined,
    }, {
      dryRun, scenario: dryRunScenario, codexSandbox, agentTimeoutMs, runner,
      realVerifier: dryRun ? undefined : new DeterministicVerifier({
        offload,
        gates:snapshot.strictGates?envConfig.gates:undefined,
        verifyCommands, verifyTimeoutMs: envConfig.verifyTimeoutMs,
        maxDiffChars: envConfig.maxDiffChars, maxErrorTailChars: envConfig.maxErrorTailChars,
      }, runner),
      agentConfigs: {
        agyPlanner: agent(snapshot.agentConfigs.agyPlanner),
        agyReviewer: agent(snapshot.agentConfigs.agyReviewer),
        codexWorker: agent(snapshot.agentConfigs.codexWorker),
      },
    });

    let graph:RunSession["graph"]|undefined;
    const session: RunSession = {
      snapshot, workers, runner,meter,verifier:rawAdapters.verifier,
      get graph(){return graph??=buildGraph()},
      abortController: new AbortController(),
      sseClients: new Set(),
    };

    const wrappedAdapters = wrapAdaptersForStreaming(
      meter.adapters(rawAdapters),
      stepDelayMs,
      (nodeName) => {
        session.snapshot.activeNode = nodeName;
        session.snapshot.updatedAt = new Date().toISOString();
        recordNode(session, nodeName);
        publish(session, "snapshot", session.snapshot);
      }
    );

    const logger: WorkflowLogger = {
      log(event) {
        event.summary = redactLog(event.summary);
        session.snapshot.logs.push(event);
        session.snapshot.state.iteration = event.iteration;
        session.snapshot.state.maxIterations = event.maxIterations;
        session.snapshot.state.status = event.status;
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
        publish(session, "step", {
          event,
          snapshot: session.snapshot,
        });
      },
    };

    const buildGraph=()=>createWorkflowGraph({meter,
      offload,ciChecks:[...(envConfig.gates?.checks.map(c=>c.name)??[]),...(snapshot.epic&&envConfig.epicCheck?["Epic"]:[])],
      draft:snapshot.draftEpic,stamp:snapshot.dryRun?undefined:sourceStamp,
      interview:snapshot.interview,
      rules:!snapshot.dryRun&&envConfig.rulePolicies?{policies:envConfig.rulePolicies,source:snapshot.repoPath}:undefined,
      epic:snapshot.epic,
      epicNotes:snapshot.epic?()=>collectEpicLearnedNotes(Array.from(sessions.values(),s=>s.snapshot),snapshot):undefined,
      integration:snapshot.finalReview?{paused:()=>queuePaused(snapshot.queueId),tree:()=>snapshot.worktree!,install:snapshot.installDependencies,runner,maxDiffChars:envConfig.maxDiffChars}:undefined,
      agy: wrappedAdapters.agy,
      agyReviewer: wrappedAdapters.agyReviewer,
      codex: wrappedAdapters.codex,
      verifier: wrappedAdapters.verifier,
      checkpointer: store.saver,
      logger,
      maxHistoryEntries: envConfig.maxHistoryEntries,
      repoContextCollector: snapshot.dryRun ? async () => "" : undefined,
    });

    return session;
  }

  function publish(session: RunSession, event: string, data: unknown) {
    recordTiming(session.meter.data,session.snapshot.createdAt,session.snapshot.runStatus);
    if (session.snapshot.runStatus === "failed" && event !== "snapshot") session.snapshot.queuePaused = true;
    store.save(session.snapshot);
    announce(session.snapshot);
    broadcastSse(session, event, data);
  }

  async function finishEpic(session:RunSession){
    const run=session.snapshot,m=run.epic!,c=run.state.integration!,tree=run.worktree!;
    const members=localRuns(run.queueId).filter(s=>s.snapshot.epic?.version===m.version&&!s.snapshot.epic.replacedBy);
    if(!members.every(s=>s===session||integrated(s.snapshot))||m.overall)return;
    const sha=c.integrated!;
    try{
      const repoPath=path.join(c.dir,path.relative(tree.dir,tree.cwd));
      const checks=envConfig.gates!.checks.map(({name,command})=>({name,command}));
      if(envConfig.epicCheck)checks.push({name:"Epic",command:envConfig.epicCheck});
      const verifier=new DeterministicVerifier({...envConfig,offload:offloadEnabled,gates:{checks,manual:[]}},session.runner);
      const baseline=await verifier.captureBaseline(repoPath);
      if(baseline.headCommit!==sha||Object.keys(baseline.entries).length||await gitAt(tree.root,"rev-parse","HEAD")!==sha)throw Error("Epic candidate changed.");
      for(const member of members)await gitAt(tree.root,"merge-base","--is-ancestor",member.snapshot.state.integration!.integrated!,sha);
      const {verifyResult}=await verifier.verify({repoPath,baseline,iteration:1,plan:{steps:["Verify Epic"],acceptanceCriteria:["All Epic checks"],allowedFiles:m.files}});
      if(await gitAt(tree.root,"rev-parse","HEAD")!==sha)throw Error("Target changed during Epic verification");
      if(offloadEnabled && (run.state.ci?.status!=="passed"||run.state.ci.sha!==sha||!run.state.ci.epicUrl||run.state.ci.epicUrl===run.state.ci.url))
        throw Error("Missing CI evidence for integrated Epic");
      m.overall={sha,passed:verifyResult.passed,summary:!offloadEnabled?verifyResult.summary:"Manual CI confirmation for integrated Epic "+sha};
    }catch(error){m.overall={sha,passed:false,summary:redactLog(String(error))};}
    if(!m.overall.passed)run.queuePaused=true;
  }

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
      session.snapshot.queuePaused = true;
      session.snapshot.activeNode = null;
      session.snapshot.pendingInterrupt = null;
      publish(session, "complete", session.snapshot);
      return;
    }

    if (pendingInterrupt) {
      session.snapshot.runStatus = "paused";
      session.snapshot.activeNode =
        pendingInterrupt.type==="ci"?"await_ci":
        pendingInterrupt.type==="clarification"?"question_gate":
        pendingInterrupt.type==="budget"?pendingInterrupt.node:pendingInterrupt.type==="rules"?"human_plan_gate":pendingInterrupt.type==="final"?"agy_reviewer":pendingInterrupt.type==="quality"?"verify_node":pendingInterrupt.type === "plan_approval"
          ? "human_plan_gate"
          : "human_escalation";
      recordNode(session, session.snapshot.activeNode);
      publish(session, "interrupt", session.snapshot);
      return;
    }

    session.snapshot.activeNode = graphState.next?.[0] ?? null;
    if (values.status === "DONE") {
      recordNode(session, "done");
      const run=session.snapshot;
      if(run.draftEpic&&values.plan){
        run.proposal={...draftEpic(values.plan),id:run.threadId,parent:{threadId:run.threadId,revision:values.clarification?.revision??1}};
      }
      recordEdge(session, run.draftEpic?"agy_planner":"agy_reviewer", "done");
      if(session.snapshot.epic&&values.integration?.integrated)await finishEpic(session);
      session.snapshot.runStatus = "done";
      publish(session, "complete", session.snapshot);
    } else if (values.status === "FAILED") {
      recordNode(session, "failed");
      session.snapshot.runStatus = "failed";
      publish(session, "complete", session.snapshot);
    }
  };

  const executeRun = async (
    session: RunSession,
    input: Parameters<RunSession["graph"]["invoke"]>[0],
    acknowledged?:()=>void
  ): Promise<void> => {
    const runConfig = {
      configurable: { thread_id: session.snapshot.threadId },
      signal: session.abortController.signal,
      durability: "sync" as const,
      recursionLimit:4096,
    };

    try {
      session.snapshot.runStatus = "running";
      session.snapshot.pendingInterrupt = null;
      session.snapshot.errorMessage = null;
      session.snapshot.updatedAt = new Date().toISOString();
      publish(session, "snapshot", session.snapshot);

      if(session.snapshot.graphVersion&&![1,2].includes(session.snapshot.graphVersion))throw Error("Incompatible graph version. Restore the original Studio.");
      if (!session.snapshot.dryRun && session.snapshot.policyHash !== policyHash) {
        throw new Error("CLI settings changed since this task was created. Review the settings and create a new task.");
      }
      if (await workspaceKey(session.snapshot.repoPath, session.snapshot.dryRun) !== session.snapshot.queueId) {
        throw new Error("Workspace changed since this task was queued.");
      }
      const run=session.snapshot;
      if(run.isolate){
        if(!envConfig.worktreeHome)throw Error("Worktree configuration missing");
        if(!run.worktree){
          run.worktree=await planTree(run.repoPath,envConfig.worktreeHome,run.threadId,run.allowDirtyBase);
          if(run.epic){
            if(run.worktree.target!==run.epic.target)throw Error("Epic target changed");
            for(const id of run.epic.depends){
              const dependency=sessions.get(id)?.snapshot;
              if(!integrated(dependency))throw Error("Epic dependency missing");
              await gitAt(run.worktree.root,"merge-base","--is-ancestor",dependency!.state.integration!.integrated!,run.worktree.base);
            }
          }
          store.save(run);
          await provisionTree(run.worktree,run.installDependencies,session.runner);
          store.save(run);
          input={task:run.task,repoPath:run.worktree.cwd,autoApprovePlan:run.autoApprovePlan,maxIterations:run.maxIterations};
        }else await validateTree(run.worktree);
      }
      runConfig.signal.throwIfAborted();
      if(acknowledged){
        await session.graph.invoke(input,{...runConfig,interruptAfter:["question_gate"]});
        if(closing)return;
        await syncGraphSnapshot(session);
        acknowledged();
        if(run.runStatus!=="running")return;
        input=null;
      }
      if(run.epic?.slots===2){
        // Stop only between durable supersteps, never in a sibling's worker.
        while(!closing){
          await session.graph.invoke(input,{...runConfig,interruptAfter:"*"});
          input=null;
          if(closing)return;
          await syncGraphSnapshot(session);
          if(session.snapshot.runStatus!=="running")return;
          if(!run.activeNode)throw Error("No resumable Epic step");
          if(queuePaused(run.queueId)){
            run.queueHold=true;run.runStatus="paused";
            publish(session,"snapshot",run);return;
          }
        }
      }else{
        await session.graph.invoke(input, runConfig);
        if (!closing) await syncGraphSnapshot(session);
      }
    } catch (err) {
      await Promise.allSettled(session.workers);
      if (closing) return;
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
        session.snapshot.queuePaused = true;
        session.snapshot.errorMessage = "Run stopped by user.";
        publish(session, "complete", session.snapshot);
        return;
      }

      session.snapshot.runStatus = "failed";
      session.snapshot.errorMessage = session.snapshot.state.clarification?"Interview run failed. Check workspace, rules and agent configuration.":redactLog(err instanceof Error ? err.message : String(err));
      publish(session, "error", session.snapshot);
    } finally {
      if (!closing && session.snapshot.runStatus === "done") dispatch(session.snapshot.queueId);
    }
  };

  function dispatch(queueId: string) {
    if (closing) return;
    const session = store.saver.db.transaction(() => {
      const next = nextTask(sessions.values(), queueId);
      if (next) {
        next.snapshot.runStatus = "running";
        next.snapshot.activeNode = "agy_planner";
        recordNode(next, "trigger");
        recordEdge(next, "trigger", "agy_planner");
        store.save(next.snapshot);
      }
      return next;
    })();
    if (!session) return;
    const { task, repoPath, autoApprovePlan, maxIterations } = session.snapshot;
    session.execution = executeRun(session, { task, repoPath, autoApprovePlan, maxIterations });
    if(session.snapshot.epic?.slots===2)dispatch(queueId);
  }

  for (const snapshot of store.load(true)) {
    const session = createSession(snapshot);
    sessions.set(snapshot.threadId, session);
    if (["running", "paused", "interrupted", "stopping"].includes(snapshot.runStatus)) {
      snapshot.queueHold=false;
      snapshot.runStatus = "interrupted";
      snapshot.pendingInterrupt = null;
      await syncGraphSnapshot(session);
      if (snapshot.runStatus === "interrupted") {
        store.save(snapshot);
      }
    }
  }

  const server = createServer((req, res) => {
    void (async () => {
      if (req.headers.origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(req.headers.origin)) {
        return sendJson(res, 403, {error: "Local requests only."});
      }
      setCorsHeaders(req, res);

      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      const url = new URL(req.url ?? "/", `http://${host}:${port}`);
      const pathname = url.pathname;
      if (closing) return sendJson(res, 503, { error: "Server closing" });
      if (pathname.startsWith("/api/")) res.setHeader("Cache-Control", "no-store");
      if (pathname === "/api/queues/events" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        res.write("event: ready\ndata: {}\n\n");
        subscribers.add(res);
        req.on("close", () => subscribers.delete(res));
        return;
      }
      const queueMatch = /^\/api\/queues\/([a-f0-9]+)\/resume$/.exec(pathname);
      if (queueMatch && req.method === "POST") {
        const queueId = queueMatch[1]!;
        const owner = Array.from(sessions.values()).find(s => s.snapshot.queueId === queueId && s.snapshot.queuePaused);
        if (owner && processStillRunning(owner.snapshot.childPid)) return sendJson(res, 409, {error: "Previous process has not exited."});
        if (!owner) return sendJson(res, 409, { error: "Queue is not paused." });
        owner.snapshot.queuePaused = false;
        owner.snapshot.updatedAt = new Date().toISOString();
        store.save(owner.snapshot);
        announce(owner.snapshot);
        broadcastSse(owner, "snapshot", owner.snapshot);
        if(!queuePaused(queueId))for(const held of localRuns(queueId))if(held.snapshot.queueHold&&held.snapshot.runStatus==="paused"){
          held.snapshot.queueHold=false;
          held.execution=executeRun(held,null);
        }
        dispatch(queueId);
        return sendJson(res, 200, { queueId });
      }

      if (req.method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, {
          ok: true,
          retentionDays:envConfig.retentionDays,epics:!!envConfig.finalReview,queues: true, isolated:!!envConfig.worktreeHome,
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
        const query=z.object({queueId:z.string().optional(),before:z.string().datetime().optional(),limit:z.coerce.number().int().min(1).max(100).default(50),offset:z.coerce.number().int().nonnegative().default(0)}).safeParse(Object.fromEntries(url.searchParams));
        if(!query.success)return sendJson(res,400,{error:"Invalid history page"});
        const {queueId,before,limit,offset}=query.data;
        const list=url.searchParams.get("active")==="1"?Array.from(sessions.values()).map(s=>s.snapshot).filter(r=>r.draftEpic||r.epic||r.queuePaused||!["done","failed","stopped"].includes(r.runStatus)):store.page(limit,offset,queueId,before);
        sendJson(res,200,{runs:list});
        return;
      }

      if (req.method === "POST" && pathname === "/api/epics/import-checklist") {
        let body: unknown;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJson(res, 400, {
            error: err instanceof Error ? err.message : "Invalid JSON body",
          });
          return;
        }
        const schema = z
          .object({
            markdown: z.string().min(1),
            files: z.array(z.string().trim().min(1)).min(1).max(200),
            id: z.string().trim().min(1).max(64).optional(),
          })
          .strict();
        const parsedBody = schema.safeParse(body);
        if (!parsedBody.success) {
          sendJson(res, 400, {
            error: "Invalid checklist import payload",
            issues: formatZodIssues(parsedBody.error),
          });
          return;
        }
        try {
          const parsed = parseMarkdownChecklist(parsedBody.data.markdown);
          const draft = checklistToEpicDraft(
            parsed,
            parsedBody.data.id ?? randomUUID(),
            parsedBody.data.files,
          );
          sendJson(res, 200, {
            draft,
            skippedDone: parsed.skippedDone,
            parkedCount: parsed.parkedItems.length,
          });
        } catch (err) {
          sendJson(res, 400, {
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      const planning=pathname==="/api/epics/plan";
      if (req.method === "POST" && (planning||pathname === "/api/runs")) {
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
        if(planning){
          if(!envConfig.finalReview)return sendJson(res,409,{error:"Enable final review first."});
          if(!params.repoPath||params.epic)return sendJson(res,400,{error:"Epic goal and workspace required."});
          params.dryRun=false;
          params.allowDirtyBase=false;
        }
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
          params.agentConfigs,
          params.tier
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

        let queueId: string;
        try {
          queueId = await workspaceKey(repoPath, params.dryRun);
        } catch (error) {
          return sendJson(res, 400, { error: String(error) });
        }
        const isolate=!planning&&!!envConfig.worktreeHome && !params.dryRun;
        if((isolate||planning) && !params.allowDirtyBase && await sourceDirty(repoPath))return sendJson(res,409,{error:"Confirm clean HEAD. Uncommitted changes will be excluded."});
        const snapshot: RunSnapshot = {
          interview:{mode:params.clarificationMode??envConfig.clarificationMode??"off",
            limit:params.clarificationMaxRounds??envConfig.clarificationMaxRounds??8},
          graphVersion:2,draftEpic:planning,finalReview:isolate&&envConfig.finalReview,
          installDependencies:envConfig.installDependencies,isolate,allowDirtyBase:params.allowDirtyBase,
          queueId, queuePaused: false, strictGates:!params.dryRun && !!envConfig.gates,
          policyHash: params.dryRun ? undefined : policyHash,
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
          tier: params.tier,
          agentConfigs: resolvedAgentConfigs,
          stepDelayMs,
          runStatus: "queued",
          activeNode: null,
          visitedNodes: [],
          visitedEdges: [],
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

        if(params.epic){
          if(!snapshot.finalReview)return sendJson(res,400,{error:"Epic requires isolated execution and final review"});
          const target=await gitAt(repoPath,"symbolic-ref","--short","HEAD");
          const parent=params.epic.parent;
          if(parent||sessions.get(params.epic.id)?.snapshot.draftEpic){
            const draft=parent&&sessions.get(parent.threadId)?.snapshot;
            if(!draft?.proposal||draft.retired||draft.queueId!==queueId||draft.task!==params.task||draft.runStatus!=="done"||
               params.epic.id!==draft.threadId||parent?.revision!==draft.proposal.parent?.revision||
               draft.proposal.criteria.some(ac=>!params.epic!.criteria.includes(ac)))
              return sendJson(res,409,{error:"Stale Epic or missing parent criteria. Review the draft again."});
          }
          const runs = expandEpic(
            snapshot,
            params.epic,
            target,
            (taskTier) =>
              resolveRunAgentConfigs(
                envConfig,
                params.agentConfigs,
                taskTier ?? params.tier
              )
          );
          if(parent){
            try{await checkResume(sessions.get(parent.threadId)!.snapshot);}
            catch(error){return sendJson(res,409,{error:String(error)});}
            if(sessions.get(parent.threadId)!.snapshot.retired)
              return sendJson(res,409,{error:"Draft retired."});
          }
          const existing=localRuns(queueId).filter(s=>s.snapshot.epic?.id===params.epic!.id);
          if(existing.length){
            if(existing[0]!.snapshot.epic!.version!==runs[0]!.epic!.version)return sendJson(res,409,{error:"Epic ID already in use."});
            return sendJson(res,200,{threads:existing.filter(s=>!s.snapshot.epic!.replacedBy).map(s=>s.snapshot.threadId)});
          }
          const children=runs.map(createSession);
          store.saveAll(runs);
          for(const child of children){sessions.set(child.snapshot.threadId,child);announce(child.snapshot);}
          dispatch(queueId);
          return sendJson(res,201,{threads:runs.map(run=>run.threadId)});
        }
        let session: RunSession;
        try {
          session = createSession(snapshot);
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          return;
        }
        store.save(snapshot);
        sessions.set(threadId, session);

        announce(snapshot);
        dispatch(queueId);

        if(planning&&snapshot.interview?.mode==="off"&&session.execution){
          await session.execution;
          if(snapshot.proposal)return sendJson(res,200,snapshot.proposal);
        }
        sendJson(res, planning?202:201, { threadId, run: session.snapshot });
        return;
      }

      const runMatch = /^\/api\/runs\/([^/]+)(?:\/(events|resume|stop|logs|recovery|cleanup|replace|report|history|retire|targeted|park))?$/.exec(
        pathname
      );

      if (runMatch) {
        const threadId = decodeURIComponent(runMatch[1]!);
        const subRoute = runMatch[2];
        let session=sessions.get(threadId);
        if(!session){
          const saved=store.get(threadId);
          if(saved){
            if(!subRoute&&req.method==="GET")return sendJson(res,200,saved);
            session=createSession(saved);sessions.set(threadId,session);
          }
        }

        if (!session) {
          sendJson(res, 404, { error: `Run "${threadId}" not found.` });
          return;
        }

        if(subRoute==="retire"&&req.method==="POST"){
          const parent=session.snapshot;
          const members=localRuns(parent.queueId).filter(s=>s.snapshot.epic?.parent?.threadId===threadId);
          if(!parent.proposal||parent.retired||members.some(s=>!["queued","failed","stopped","done"].includes(s.snapshot.runStatus)))
            return sendJson(res,409,{error:"Finish or stop active children before revising this Epic."});
          const updates=[session,...members].map(({snapshot:s}):RunSnapshot=>({
            ...s,updatedAt:new Date().toISOString(),retired:true,
            runStatus:s.runStatus==="queued"?"stopped":s.runStatus,
          }));
          store.saveAll(updates);
          for(const update of updates){
            const current=sessions.get(update.threadId)!;
            Object.assign(current.snapshot,update);
            announce(update);broadcastSse(current,"snapshot",update);
          }
          dispatch(parent.queueId);
          return sendJson(res,200,{retired:true});
        }
        if(subRoute==="targeted" && req.method==="POST"){
          const run=session.snapshot;
          const pending=run.pendingInterrupt;
          const prior=run.targeted;
          if(run.dryRun || pending?.type!=="ci" || run.runStatus!=="paused" || session.workers.size)
            return sendJson(res,409,{error:"Checks require a paused CI handoff."});
          const body=z.strictObject({file:z.string().max(512),reason:z.string().trim().min(1).max(500),
            complexLogic:z.literal(true),fix:z.string().trim().min(1).max(500).optional()}).safeParse(await readJsonBody(req));
          if(!body.success)return sendJson(res,400,{error:"One changed file and complexity reason required."});
          try{
            const result=await runTargeted({...body.data,repoPath:run.worktree?.cwd??run.repoPath,
              affected:pending.files},prior,session.runner,entry=>{
              if(run.pendingInterrupt!==pending||run.targeted!==prior||session.workers.size)
                throw Error("The check is already reserved.");
              run.targeted=entry;
              store.save(run);
            });
            run.targeted={...result,tail:redactLog(result.tail)};
            publish(session,"snapshot",run);
            return sendJson(res,200,run.targeted);
          }catch{return sendJson(res,409,{error:"Check unavailable or retry exhausted. Inspect the first failure."});}
        }
        if(subRoute==="report"&&req.method==="GET"){
          const run=session.snapshot;
          const records=run.epic||run.draftEpic?epicMetrics(run):[];
          return sendJson(res,200,{threadId:run.threadId,workspace:run.queueId,mode:run.dryRun?"simulation":"local",iterations:run.state.iteration,questions:run.state.clarification?.rounds??0,
           usage:report([session.meter.data]),epic:records.length?report(records):undefined});
        }
        if(subRoute==="history"&&req.method==="DELETE"){
          const confirmation=await readJsonBody(req).catch(()=>null);
          const run=session.snapshot;
          if((confirmation as {confirm?:string})?.confirm!==threadId)return sendJson(res,400,{error:"Confirm the thread ID"});
          if(!sessions.has(threadId)||run.epic||run.draftEpic||run.queuePaused||run.worktree&&!run.worktree.removed||!["done","failed","stopped"].includes(run.runStatus)||processStillRunning(run.childPid)||session.workers.size||!(Date.parse(run.updatedAt)<=Date.now()-(envConfig.retentionDays??30)*86400000))return sendJson(res,409,{error:"Protected run or retention period has not elapsed."});
          store.removeHistory(threadId);sessions.delete(threadId);
          for(const client of session.sseClients)client.end();
          return sendJson(res,200,{removed:true});
        }
        if(subRoute==="cleanup" && req.method==="POST"){
          const run=session.snapshot;
          if(!run.worktree||!envConfig.worktreeHome||!["done","failed","stopped"].includes(run.runStatus)||session.workers.size||processStillRunning(run.childPid))
            return sendJson(res,409,{error:"Task is still active or not managed."});
          try{await cleanupTree(run.worktree,envConfig.worktreeHome,run.threadId);}
          catch(err){return sendJson(res,409,{error:String(err)});}
          publish(session,"snapshot",run);
          return sendJson(res,200,{removed:true});
        }
        if (!subRoute && req.method === "GET") {
          sendJson(res, 200, session.snapshot);
          return;
        }

        if(subRoute==="replace"&&req.method==="POST"){
          const body=z.object({task:z.string().trim().min(1).max(4000)}).safeParse(await readJsonBody(req).catch(()=>null));
          if(!body.success)return sendJson(res,400,{error:"Describe the corrected task."});
          const run=session.snapshot;
          if(run.policyHash!==policyHash||processStillRunning(run.childPid))return sendJson(res,409,{error:"Check previous process and execution policy."});
          try{
            const {next,changes}=replacement(run,body.data.task,localRuns(run.queueId).map(s=>s.snapshot));
            const child=createSession(next);
            store.saveAll([...changes,next]);
            for(const change of changes){
              const old=sessions.get(change.threadId)!;
              Object.assign(old.snapshot,change);
              announce(change);broadcastSse(old,"snapshot",change);
            }
            sessions.set(next.threadId,child);
            announce(next);
            dispatch(next.queueId);
            return sendJson(res,201,{threadId:next.threadId});
          }catch(err){return sendJson(res,409,{error:String(err)});}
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

        if(session.snapshot.epic&&req.method==="POST"&&["resume","recovery"].includes(subRoute??"")&&queuePaused(session.snapshot.queueId))return sendJson(res,409,{error:"Resume the workspace queue first."});
        if (subRoute === "recovery" && (req.method === "GET" || req.method === "POST")) {
          const run = session.snapshot;
          if (run.runStatus !== "interrupted") return sendJson(res, 409, {error: "Run is not interrupted."});
          const body = req.method === "POST" ? z.object({token: z.string(),retryAttempt:z.string().optional()}).safeParse(await readJsonBody(req).catch(() => null)) : null;
          if (body && !body.success) return sendJson(res, 400, {error:"A preview token is required."});
          const preview = await inspectRecovery(run, envConfig.maxDiffChars);
          if (!run.dryRun && run.policyHash !== policyHash) preview.blocks.push("CLI settings changed. Restore the previous settings or start a new task.");
          try{await checkResume(run);}catch(error){preview.blocks.push(String(error));}
          const attempt=uncertain(run.metrics);
          if(attempt&&session.meter.blocked())preview.blocks.push("Uncertain call. No budget for retry.");
          if (!body) return sendJson(res, 200, {...preview,uncertainAttempt:attempt});
          if (run.runStatus !== "interrupted" || preview.blocks.length || preview.token !== body.data.token) {
            return sendJson(res, 409, {error: preview.blocks.join(" ") || "Workspace or run changed. Refresh the preview."});
          }
          if(attempt){
            if(body.data.retryAttempt!==attempt)return sendJson(res,409,{error:"Confirm retry of the uncertain model request."});
            run.metrics!.events.find(e=>e.id===attempt)!.retryConfirmed=true;
          }
          session.execution = executeRun(session, null);
          return sendJson(res, 202, {threadId, status:"running"});
        }

        if (subRoute === "park" && req.method === "POST") {
          const run = session.snapshot;
          if (run.runStatus !== "paused" || !run.isolate || !run.pendingInterrupt) {
            return sendJson(res, 409, {
              error: "Only an isolated task waiting for a decision can be parked.",
            });
          }
          const interrupt = run.pendingInterrupt;
          let body: unknown = {};
          try {
            const raw = await readJsonBody(req);
            if (raw && typeof raw === "object") body = raw;
          } catch (err) {
            return sendJson(res, 400, {
              error: err instanceof Error ? err.message : "Invalid JSON body",
            });
          }
          const parsed = z
            .object({ reason: z.string().trim().max(500).optional() })
            .safeParse(body);
          if (!parsed.success) {
            return sendJson(res, 400, {
              error: "Invalid park payload",
              issues: formatZodIssues(parsed.error),
            });
          }
          if (run.runStatus !== "paused" || run.pendingInterrupt !== interrupt)
            return sendJson(res, 409, { error: "This decision has already been handled." });
          run.parked = true;
          run.parkedReason = parsed.data.reason;
          run.updatedAt = new Date().toISOString();
          store.save(run);
          publish(session, "snapshot", run);
          announce(run);
          dispatch(run.queueId);
          return sendJson(res, 200, { ok: true, snapshot: run });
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

          const pending = session.snapshot.pendingInterrupt;
          let body: unknown;
          try {
            body = await readJsonBody(req);
          } catch (err) {
            sendJson(res, 400, {
              error: err instanceof Error ? err.message : "Invalid JSON body",
            });
            return;
          }

          if((body as {action?:string})?.action!=="abort"){
            try{await checkResume(session.snapshot);}
            catch(error){return sendJson(res,409,{error:String(error)});}
          }
          if(session.snapshot.worktree){
            try{await validateTree(session.snapshot.worktree);}
            catch(err){return sendJson(res,409,{error:String(err)});}
          }
          if (session.snapshot.runStatus !== "paused" || session.snapshot.pendingInterrupt !== pending || (session.snapshot.epic&&queuePaused(session.snapshot.queueId))) {
            return sendJson(res, 409, { error: "This decision has already been handled." });
          }
          const clearParked = () => {
            if (session!.snapshot.parked) {
              if (!nextTask(sessions.values(), session!.snapshot.queueId, session)) {
                sendJson(res, 409, { error: "No compatible queue slot available. This task remains parked." });
                return false;
              }
              session!.snapshot.parked = false;
              delete session!.snapshot.parkedReason;
              session!.snapshot.unparkedAt = new Date().toISOString();
              store.save(session!.snapshot);
            }
            return true;
          };
          const pendingType = session.snapshot.pendingInterrupt.type;
          if(pending.type==="ci"){
            if(session.workers.size)return sendJson(res,409,{error:"Wait for the active check."});
            let choice;
            try{
              choice=await validateCi(session.snapshot.state as WorkflowState,body);
              if(pending.epic&&choice.action==="passed"&&(!choice.epicUrl||choice.epicUrl===choice.url))
                throw Error("Provide a distinct Epic CI job for this SHA.");
            }
            catch(e){return sendJson(res,e instanceof z.ZodError?400:409,{error:"Provide current CI evidence for the reviewed commit."});}
            if(session.snapshot.pendingInterrupt!==pending || session.snapshot.runStatus!=="paused")
              return sendJson(res,409,{error:"CI decision already handled."});
            if (!clearParked()) return;
            session.execution=executeRun(session,new Command({resume:choice}));
            return sendJson(res,202,{threadId,status:"running"});
          }
          if(pending.type==="clarification"){
            const parsed=InterviewChoice.safeParse(body);
            if(!parsed.success)return sendJson(res,400,{error:"Invalid clarification reply"});
            if(parsed.data.revision!==pending.revision || parsed.data.questionId!==pending.questionId)
              return sendJson(res,409,{error:"The question has changed. Refresh the run."});
            try{applyChoice(session.snapshot.state.clarification!,parsed.data);}
            catch{return sendJson(res,400,{error:"Invalid answer or revision target"});}
            if (!clearParked()) return;
            await new Promise<void>((resolve,reject)=>{
              session.execution=executeRun(session,new Command({resume:parsed.data}),resolve);
              session.execution.then(resolve,reject);
            });
            if(session.snapshot.state.clarification?.pending?.id===parsed.data.questionId&&parsed.data.action==="answer")
              return sendJson(res,409,{error:"Answer not checkpointed. Refresh the run."});
            return sendJson(res,202,{threadId,status:"running"});
          }
          if(pending.type==="quality" && (body as {action?:string})?.action==="confirm" &&
            (pending.evidence.block || (body as {version?:string}).version!==pending.version)) return sendJson(res,409,{error:"Cannot approve stale or blocked checks."});
          if(pending.type==="final"){
            const action=FinalDecision.safeParse(body);
            if(!action.success||action.data.version!==pending.version)return sendJson(res,409,{error:"Stale or invalid final decision."});
            if(action.data.action==="integrate"){
              try{
                const run=session.snapshot;
                await checkCandidate(run.worktree!,run.state.integration!,run.state as WorkflowState,session.verifier);
              }catch(err){return sendJson(res,409,{error:String(err)});}
              if(session.snapshot.pendingInterrupt!==pending||session.snapshot.runStatus!=="paused")return sendJson(res,409,{error:"Already handled."});
            }
          }
          if(pending.type==="budget"&&session.meter.blocked())return sendJson(res,409,{error:"Budget still exhausted. Update the operator budget and restart or stop this task."});
          const validation = pendingType==="budget"?z.object({action:z.literal("recheck")}).safeParse(body):pendingType==="rules"?RulesDecision.safeParse(body):pendingType==="final"?FinalDecision.safeParse(body):pendingType==="quality"?QualityDecision.safeParse(body):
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

          if (!clearParked()) return;

          session.execution = executeRun(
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
          const run = session.snapshot;
          if (!["running", "paused", "queued", "interrupted"].includes(run.runStatus)) {
            return sendJson(res, 409, { error: "Task is not active." });
          }
          const wasRunning = run.runStatus === "running";
          const queued = run.runStatus === "queued";
          run.runStatus = wasRunning ? "stopping" : "stopped";
          run.queueHold=false;
          run.parked=false;
          delete run.parkedReason;
          run.queuePaused = (!queued||!!run.epic) && !wasRunning;
          run.pendingInterrupt = null;
          run.updatedAt = new Date().toISOString();
          if (!wasRunning) run.activeNode = null;
          publish(session, wasRunning ? "snapshot" : "complete", run);
          session.abortController.abort();
          sendJson(res, 200, { threadId, status: run.runStatus });
          return;
        }

        if (subRoute === "logs" && req.method === "DELETE") {
          session.snapshot.logs = [];
          session.snapshot.updatedAt = new Date().toISOString();
          publish(session, "snapshot", session.snapshot);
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
  }).catch(error => { store.saver.db.close(); throw error; });

  for (const id of new Set(Array.from(sessions.values(), s => s.snapshot.queueId))) dispatch(id);
  const addr = server.address() as AddressInfo;
  const boundPort = addr.port;
  const baseUrl = `http://${host}:${boundPort}`;

  return {
    server,
    host,
    port: boundPort,
    baseUrl,
    async close() {
      if (closing) return;
      closing = true;
      for (const client of subscribers) client.end();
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
      await Promise.all(Array.from(sessions.values(), s => s.execution));
      await Promise.allSettled(Array.from(sessions.values()).flatMap(s => [...s.workers]));
      store.saver.db.close();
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
  createWorkflowServer({ databasePath: process.env.STUDIO_DB_PATH || undefined }).then(
    (srv) => {
      console.log(`AGY+Codex Workflow API server listening at ${srv.baseUrl}`);
      const shutdown = () => void srv.close();
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    },
    (err) => {
      console.error("Failed to start workflow server:", err);
      process.exitCode = 1;
    }
  );
}
