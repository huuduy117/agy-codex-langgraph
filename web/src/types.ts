export type DryRunScenario = "approve" | "revise" | "escalate";

export type CodexSandboxMode =
  | "read-only"
  | "workspace-write"
  | "danger-full-access";

export interface RuntimeSettingsDraft {
  codexSandbox: CodexSandboxMode | "";
  agentTimeoutMs: number | "";
}

export type EffortLevel = "none" | "low" | "medium" | "high" | "xhigh" | "max";

export type TaskTier = "mechanical" | "normal" | "hard" | "critical";

export interface TierPreset {
  agyPlanner?: { model?: string; effort?: EffortLevel };
  codexWorker?: { model?: string; effort?: EffortLevel };
  agyReviewer?: { model?: string; effort?: EffortLevel };
}

export type AgentKey = "agyPlanner" | "codexWorker" | "agyReviewer";

export interface AgentSettingDraft {
  model: string;
  effort: EffortLevel | "";
}

export interface AgentConfigsDraft {
  agyPlanner: AgentSettingDraft;
  codexWorker: AgentSettingDraft;
  agyReviewer: AgentSettingDraft;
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

export interface ModelOption {
  id: string;
  label: string;
}

export interface AgentCatalogSection {
  source: "cli" | "config" | "fallback";
  defaultModel: string | null;
  defaultEffort: string | null;
  models: ModelOption[];
  efforts: EffortLevel[];
}

export interface ModelCatalog {
  fetchedAt: string;
  agy: AgentCatalogSection;
  codex: AgentCatalogSection;
  claude?: AgentCatalogSection;
  workerRuntime?: "codex" | "claude";
  reviewerRuntime?: "agy" | "claude" | "codex";
  tiers?: Partial<Record<TaskTier, TierPreset>>;
}

export interface DirectoryEntryInfo {
  name: string;
  path: string;
  isGitRepo: boolean;
}

export interface FsListResult {
  currentPath: string;
  parentPath: string | null;
  drives: string[];
  entries: DirectoryEntryInfo[];
}

export interface WorkspaceInspection {
  path: string;
  name: string;
  exists: boolean;
  isDirectory: boolean;
  isGitRepo: boolean;
  gitRoot: string | null;
  branch: string | null;
  dirtyCount: number;
  packageScripts: string[];
  suggestedVerifyCommands: string[];
  error?: string;
}

export interface SavedWorkspace {
  id: string;
  name: string;
  path: string;
  verifyCommands: string[];
}

export type WorkflowStatus =
  | "RULES_CHANGED"
  | "PLANNING"
  | "AWAITING_APPROVAL"
  | "CODING"
  | "VERIFYING"
  | "AWAITING_FINAL"
  | "INTEGRATING"
  | "REVIEWING"
  | "DONE"
  | "FAILED";

export type RunLifecycleStatus =
  | "queued"
  | "stopping"
  | "interrupted"
  | "running"
  | "paused"
  | "done"
  | "failed"
  | "stopped";

export interface Plan {
  steps: string[];
  allowedFiles: string[];
  acceptanceCriteria: string[];
}

export interface CodexExecution {
  status: "COMPLETED" | "PARTIAL" | "FAILED";
  summary: string;
  modifiedFiles: string[];
}

export interface Evidence {
  version: string;
  block?:string;
  note?:string;
  criteria:{id:string;text:string;manual:boolean;checks:string[]}[];
  checks:{name:string;status:string;detail:string;durationMs:number}[];
}
export interface VerifyResult {
  evidence?:Evidence;
  passed: boolean;
  exitCode: number;
  summary: string;
  rawErrorTail: string;
  outOfScopeFiles: string[];
}

export interface Review {
  decision: "APPROVE" | "REVISE" | "BLOCKED";
  issues: string[];
  instructions: string;
  remediationLevel?:
    | "codebase"
    | "static_check"
    | "project_rule"
    | "skill"
    | "human_note";
}

export interface HistoryEntry {
  timestamp: string;
  node: string;
  iteration: number;
  durationMs: number;
  status: WorkflowStatus;
  summary: string;
  decision?: string;
}

export interface WorkspaceSnapshot {
  headCommit: string | null;
  entries: Record<
    string,
    {
      statusCode: string;
      exists: boolean;
      workingSha256: string | null;
      stagedBlobHash: string | null;
    }
  >;
}

export type ClarificationMode="off"|"auto"|"always";
export interface Decision {
  id:string; question:{text:string;topic:string}; text:string;answeredBy:"subagent"|"user";sourceRefs:string[];
}
export interface InterviewInterrupt {
  type:"clarification";revision:number;questionId:string;rounds:number;limit:number;block?:string;
  decisions:Decision[];
  pending:null|{text:string;topic:string;rationale:string;fileRefs:string[];options:{id:string;label:string}[];recommendedId:string|null};
}
export interface CiInterrupt {
  type:"ci";epic?:boolean;version:string;tree:string;sha:string;base:string;testHash?:string;files:string[];summary:string;checks:string[];
}
export interface WorkflowStateSlice {
  clarification?:{mode:ClarificationMode;revision:number;decisions:Decision[];
    history:{revision:number;decisions:Decision[]}[];skipReason?:string;
    specs:{version:number;revision:number;objective:string;acceptanceCriteria:{id:string;text:string;source:string;verification:string}[]}[]}|null;
  ci?:{status:string;sha:string;url?:string;log?:string}|null;
  tdd?:{files:string[];hash:string}|null;
  rules?:{branch:string;version:string;block?:string;sources:{path:string;scope:string;blob:string;text:string}[];inactive:string[]}|null;
  integration?:{version:string;target:string;base:string;dir:string;sha:string;diff:string;checks?:VerifyResult;block?:string;review?:Review;integrated?:string}|null;
  coverage?:{files:string[];manual:string[];parts:{id:string;file:string;kind:string;offset:number;text:string;result?:Review & {partId:string}}[]}|null;
  task?: string;
  repoPath?: string;
  autoApprovePlan?: boolean;
  plan?: Plan | null;
  codexResult?: CodexExecution | null;
  workspaceBaseline?: WorkspaceSnapshot | null;
  diff?: string;
  verifyResult?: VerifyResult | null;
  review?: Review | null;
  humanGuidance?: string | null;
  history?: HistoryEntry[];
  iteration?: number;
  maxIterations?: number;
  status?: WorkflowStatus;
}

export interface StepLogEvent {
  timestamp: string;
  threadId?: string;
  node: string;
  iteration: number;
  maxIterations: number;
  durationMs: number;
  status: WorkflowStatus;
  summary: string;
  decision?: string;
  routeTo?: string;
}

export interface PlanApprovalInterrupt {
  impact?: {files: {path: string; reason: string}[]; warnings: string[]; requiresReview: boolean};
  type: "plan_approval";
  task: string;
  plan: Plan;
}

export interface HumanEscalationInterrupt {
  type: "human_escalation";
  reason: string;
  iteration: number;
  maxIterations: number;
  review: Review | null;
  verifyResult: VerifyResult | null;
  plan: Plan | null;
}

export type PendingInterrupt = InterviewInterrupt | CiInterrupt | {type:"budget";reason:string;node:string} | {type:"rules";reason:string} | {type:"final";version:string;block?:string} | {type:"quality";version:string;evidence:Evidence} | PlanApprovalInterrupt | HumanEscalationInterrupt;

export interface VisitedEdge {
  source: string;
  target: string;
}

export interface RunSnapshot {
  interview?:{mode:ClarificationMode;limit:number};
  queueHold?:boolean;
  parked?:boolean;
  parkedReason?:string;
  unparkedAt?:string;
  retired?:boolean;
  proposal?:unknown;
  epic?:{parent?:{threadId:string;revision:number};id:string;version:string;title:string;target:string;key:string;depends:string[];files:string[];resources:string[];criteria:string[];replacedBy?:string;replaces?:string;slots:number;overall?:{sha:string;passed:boolean;summary:string}};
  worktree?:{branch:string;dir:string;base:string;target:string;cwd:string;ready:boolean;bytes?:number;removed?:boolean};
  queueId: string;
  queuePaused: boolean;
  threadId: string;
  createdAt: string;
  updatedAt: string;
  task: string;
  repoPath: string;
  dryRun: boolean;
  dryRunScenario: DryRunScenario;
  autoApprovePlan: boolean;
  maxIterations: number;
  codexSandbox?: CodexSandboxMode;
  agentTimeoutMs?: number;
  verifyCommands?: string[];
  agentConfigs?: ResolvedRunAgentConfigs;
  runStatus: RunLifecycleStatus;
  activeNode: string | null;
  visitedNodes: string[];
  visitedEdges: VisitedEdge[];
  state: WorkflowStateSlice;
  pendingInterrupt: PendingInterrupt | null;
  logs: StepLogEvent[];
  errorMessage: string | null;
}

export interface HealthInfo {
  retentionDays?:number;
  epics?:boolean;
  isolated?:boolean;
  queues?: boolean;
  ok: boolean;
  host: string;
  cwd: string;
  defaults: {
    repoPath: string;
    agyMode: string;
    codexMode: string;
    codexSandbox: string;
    agentTimeoutMs?: number;
    agyModel?: string | null;
    agyEffort?: string | null;
    codexModel?: string | null;
    codexEffort?: string | null;
    maxIterations: number;
    verifyCommands: string[];
  };
}

export interface CreateRunPayload {
  clarificationMode?:ClarificationMode;
  allowDirtyBase?:boolean;
  task: string;
  repoPath?: string;
  dryRun: boolean;
  dryRunScenario: DryRunScenario;
  autoApprovePlan: boolean;
  maxIterations: number;
  stepDelayMs?: number;
  codexSandbox?: CodexSandboxMode;
  agentTimeoutMs?: number;
  verifyCommands?: string[];
  agentConfigs?: {
    agyPlanner?: { model?: string; effort?: EffortLevel };
    codexWorker?: { model?: string; effort?: EffortLevel };
    agyReviewer?: { model?: string; effort?: EffortLevel };
  };
}

export type CenterTab = "epics" | "editor" | "runs" | "checks";
export type StudioTab = "run" | "inspect";
