export type DryRunScenario = "approve" | "revise" | "escalate";

export type WorkflowStatus =
  | "PLANNING"
  | "AWAITING_APPROVAL"
  | "CODING"
  | "VERIFYING"
  | "REVIEWING"
  | "DONE"
  | "FAILED";

export type RunLifecycleStatus =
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

export interface VerifyResult {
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

export interface WorkflowStateSlice {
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

export type PendingInterrupt = PlanApprovalInterrupt | HumanEscalationInterrupt;

export interface VisitedEdge {
  source: string;
  target: string;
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
  ok: boolean;
  host: string;
  cwd: string;
  defaults: {
    repoPath: string;
    agyMode: string;
    codexMode: string;
    codexSandbox: string;
    maxIterations: number;
    verifyCommands: string[];
  };
}

export interface CreateRunPayload {
  task: string;
  repoPath?: string;
  dryRun: boolean;
  dryRunScenario: DryRunScenario;
  autoApprovePlan: boolean;
  maxIterations: number;
  stepDelayMs?: number;
}

export type CenterTab = "editor" | "runs" | "checks";
export type StudioTab = "run" | "inspect";
