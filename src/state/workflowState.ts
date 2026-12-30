import type { Impact } from "../nodes/context.js";
import { Annotation } from "@langchain/langgraph";
import type {
  CodexExecution,
  HistoryEntry,
  Plan,
  Review,
  VerifyResult,
  WorkflowStatus,
  WorkspaceSnapshot,
} from "./schemas.js";

const replaceValue = <T>(prev: T, next: T): T =>
  next !== undefined ? next : prev;

export function createWorkflowState(maxHistoryEntries = 20) {
  const limit = Math.max(1, Math.floor(maxHistoryEntries));

  return Annotation.Root({
    clarification: Annotation<import("./clarification.js").Interview | null>({reducer:replaceValue,default:()=>null}),
    ci: Annotation<import("../nodes/offload.js").CiState|null>({reducer:replaceValue,default:()=>null}),
    tdd: Annotation<import("../nodes/offload.js").TestReceipt|null>({reducer:replaceValue,default:()=>null}),
    task: Annotation<string>({
      reducer: replaceValue,
      default: () => "",
    }),
    repoPath: Annotation<string>({
      reducer: replaceValue,
      default: () => process.cwd(),
    }),
    autoApprovePlan: Annotation<boolean>({
      reducer: replaceValue,
      default: () => false,
    }),
    rules:Annotation<import("../nodes/projectRules.js").ProjectRules|null>({reducer:replaceValue,default:()=>null}),
    integration: Annotation<import("../nodes/integration.js").Candidate|null>({reducer:replaceValue,default:()=>null}),
    coverage: Annotation<import("../verify/coverage.js").Coverage | null>({reducer: replaceValue, default:()=>null}),
    impact: Annotation<Impact | null>({ reducer: replaceValue, default: () => null }),
    plan: Annotation<Plan | null>({
      reducer: replaceValue,
      default: () => null,
    }),
    codexResult: Annotation<CodexExecution | null>({
      reducer: replaceValue,
      default: () => null,
    }),
    iterationBaseline: Annotation<WorkspaceSnapshot | null>({
      reducer: replaceValue,
      default: () => null,
    }),
    workspaceBaseline: Annotation<WorkspaceSnapshot | null>({
      reducer: (prev, next) => (next !== undefined ? next : prev),
      default: () => null,
    }),
    diff: Annotation<string>({
      reducer: replaceValue,
      default: () => "",
    }),
    verifyResult: Annotation<VerifyResult | null>({
      reducer: replaceValue,
      default: () => null,
    }),
    review: Annotation<Review | null>({
      reducer: replaceValue,
      default: () => null,
    }),
    humanGuidance: Annotation<string | null>({
      reducer: replaceValue,
      default: () => null,
    }),
    history: Annotation<HistoryEntry[]>({
      reducer: (prev, next) => {
        const merged = [...prev, ...next];
        return merged.length > limit ? merged.slice(-limit) : merged;
      },
      default: () => [],
    }),
    iteration: Annotation<number>({
      reducer: replaceValue,
      default: () => 0,
    }),
    maxIterations: Annotation<number>({
      reducer: replaceValue,
      default: () => 3,
    }),
    status: Annotation<WorkflowStatus>({
      reducer: replaceValue,
      default: () => "PLANNING",
    }),
  });
}

export const WorkflowStateAnnotation = createWorkflowState();
export type WorkflowState = typeof WorkflowStateAnnotation.State;
export type WorkflowStateUpdate = typeof WorkflowStateAnnotation.Update;
