import { interrupt } from "@langchain/langgraph";
import {
  withStepTelemetry,
  type WorkflowLogger,
} from "../observability/logger.js";
import {
  EscalationResumeSchema,
  mergeAllowedFiles,
  type Plan,
  type Review,
  type VerifyResult,
} from "../state/schemas.js";

export interface HumanEscalationInterruptPayload {
  type: "human_escalation";
  reason: string;
  iteration: number;
  maxIterations: number;
  review: Review | null;
  verifyResult: VerifyResult | null;
  plan: Plan | null;
}

export interface HumanEscalationNodeDeps {
  logger: WorkflowLogger;
}

export function createHumanEscalationNode(deps: HumanEscalationNodeDeps) {
  return withStepTelemetry("human_escalation", deps.logger, async (state) => {
    const reason =
      state.review?.decision === "BLOCKED"
        ? `Reviewer returned BLOCKED: ${state.review.issues.join("; ") || state.review.instructions}`
        : `Reached maxIterations (${state.iteration}/${state.maxIterations}) without approval.`;

    // Pure node: zero side effects before interrupt() because LangGraph replays from top on resume.
    const payload: HumanEscalationInterruptPayload = {
      type: "human_escalation",
      reason,
      iteration: state.iteration,
      maxIterations: state.maxIterations,
      review: state.review,
      verifyResult: state.verifyResult,
      plan: state.plan,
    };

    const rawResume: unknown = interrupt(payload);
    const decision = EscalationResumeSchema.parse(rawResume);

    if (decision.action === "continue") {
      const updatedPlan =
        state.plan && decision.addAllowedFiles && decision.addAllowedFiles.length > 0
          ? {
              ...state.plan,
              allowedFiles: mergeAllowedFiles(
                state.plan.allowedFiles,
                decision.addAllowedFiles
              ),
            }
          : state.plan;

      const nextMaxIterations = state.maxIterations + decision.extraIterations;

      return {
        update: {
          plan: updatedPlan,
          maxIterations: nextMaxIterations,
          humanGuidance: decision.instructions,
          status: "CODING",
        },
        summary: `Human resumed workflow (+${decision.extraIterations} iteration(s), max=${nextMaxIterations})`,
        decision: "CONTINUE",
        routeTo: "codex_worker",
      };
    }

    return {
      update: {
        status: "FAILED",
      },
      summary: `Human aborted workflow${decision.reason ? `: ${decision.reason}` : ""}`,
      decision: "ABORT",
      routeTo: "END",
    };
  });
}
