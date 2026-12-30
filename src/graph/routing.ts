import { END } from "@langchain/langgraph";
import type { WorkflowState } from "../state/workflowState.js";

export type PlanGateRoute = "codex_worker" | typeof END;
export type ReviewerRoute =
  | "prepare_integration"
  | "codex_worker"
  | "human_escalation"
  | typeof END;
export type EscalationRoute = "codex_worker" | typeof END;

export function routeAfterPlanGate(state: WorkflowState): PlanGateRoute {
  return state.status === "FAILED" ? END : "codex_worker";
}

export function routeAfterReviewer(state: WorkflowState): ReviewerRoute {
  // Always check APPROVE && verifyResult.passed FIRST so the final iteration can succeed
  if (
    state.review?.decision === "APPROVE" &&
    state.codexResult?.status === "COMPLETED" &&
    state.verifyResult?.passed === true
  ) {
    return state.status === "INTEGRATING" ? "prepare_integration" : END;
  }

  if (
    state.review?.decision === "BLOCKED" ||
    state.iteration >= state.maxIterations
  ) {
    return "human_escalation";
  }

  return "codex_worker";
}

export function routeAfterEscalation(state: WorkflowState): EscalationRoute {
  return state.status === "FAILED" ? END : "codex_worker";
}
