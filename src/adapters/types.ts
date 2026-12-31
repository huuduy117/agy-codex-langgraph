import type {
  CodexExecution,
  Plan,
  Review,
  VerifyResult,
  WorkspaceSnapshot,
} from "../state/schemas.js";
import type { SubprocessOptions, SubprocessResult } from "./subprocess.js";

export type SubprocessRunnerFn = (
  options: SubprocessOptions
) => Promise<SubprocessResult>;

export interface PlanRequest {
  rules?:import("../nodes/projectRules.js").ProjectRules|null;
  epicNotes?: string[];
  task: string;
  repoPath: string;
  repoContext: string;
}

export interface ReviewRequest {
  rules?:import("../nodes/projectRules.js").ProjectRules|null;
  epicNotes?: string[];
  partId?:string;
  task: string;
  repoPath: string;
  plan: Plan;
  diff: string;
  verifyResult: VerifyResult;
  codexResult: CodexExecution | null;
  iteration: number;
  maxIterations: number;
}

export interface CodexExecuteRequest {
  phase?:"tests"|"implementation";
  rules?:import("../nodes/projectRules.js").ProjectRules|null;
  epicNotes?: string[];
  task: string;
  repoPath: string;
  plan: Plan;
  iteration: number;
  reviewFeedback?: Review | null;
  humanGuidance?: string | null;
}

export interface VerifyRequest {
  repoPath: string;
  plan: Plan;
  baseline: WorkspaceSnapshot | null;
  iteration: number;
}

export interface VerifyOutcome {
  coverage?:import("../verify/coverage.js").Coverage;
  diff: string;
  verifyResult: VerifyResult;
}

export type WorkerRuntime = "codex" | "claude";
export type ReviewerRuntime = "agy" | "claude" | "codex";

export interface AgyAdapter {
  clarify?(input: import("../state/clarification.js").ClarifyRequest, signal?: AbortSignal):
    Promise<import("zod").infer<typeof import("../state/clarification.js").Reply>>;
  readRequirement?(input: import("../state/clarification.js").ClarifyRequest, signal?: AbortSignal):
    Promise<import("zod").infer<typeof import("../state/clarification.js").ReaderReply>>;
  readonly name: string;
  plan(input: PlanRequest, signal?: AbortSignal): Promise<Plan>;
  review(input: ReviewRequest, signal?: AbortSignal): Promise<Review>;
}

export type ReviewerAdapter = Pick<AgyAdapter, "name" | "review">;

export interface CodexAdapter {
  readonly name: string;
  execute(
    input: CodexExecuteRequest,
    signal?: AbortSignal
  ): Promise<CodexExecution>;
}

export interface Verifier {
  captureBaseline(repoPath: string): Promise<WorkspaceSnapshot>;
  verify(input: VerifyRequest, signal?: AbortSignal): Promise<VerifyOutcome>;
}

export interface AgentOverrideConfig {
  model?: string;
  effort?: string;
}

export interface PerAgentOverrides {
  agyPlanner?: AgentOverrideConfig;
  codexWorker?: AgentOverrideConfig;
  agyReviewer?: AgentOverrideConfig;
}

export interface AdapterBundle {
  agy: AgyAdapter;
  agyReviewer?: ReviewerAdapter;
  codex: CodexAdapter;
  verifier: Verifier;
}

export class UnsupportedAdapterModeError extends Error {
  readonly adapter: "agy" | "codex";
  readonly mode: string;

  constructor(adapter: "agy" | "codex", mode: string) {
    super(
      `Adapter "${adapter}" mode "${mode}" is reserved for v2 (HTTP API mode is not implemented in v1). Set ${adapter.toUpperCase()}_MODE=cli or mock.`
    );
    this.name = "UnsupportedAdapterModeError";
    this.adapter = adapter;
    this.mode = mode;
  }
}
