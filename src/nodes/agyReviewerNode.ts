import type { AgyAdapter } from "../adapters/types.js";
import {
  withStepTelemetry,
  type WorkflowLogger,
} from "../observability/logger.js";
import {
  ReviewSchema,
  type Review,
  type WorkflowStatus,
} from "../state/schemas.js";

export interface AgyReviewerNodeDeps {
  agy: AgyAdapter;
  logger: WorkflowLogger;
}

export function createAgyReviewerNode(deps: AgyReviewerNodeDeps) {
  return withStepTelemetry("agy_reviewer", deps.logger, async (state, config) => {
    if (!state.plan) {
      throw new Error("agy_reviewer reached without a plan.");
    }
    if (!state.verifyResult) {
      throw new Error("agy_reviewer reached without verifyResult.");
    }

    const rawReview = await deps.agy.review(
      {
        task: state.task,
        repoPath: state.repoPath,
        plan: state.plan,
        diff: state.diff,
        verifyResult: state.verifyResult,
        codexResult: state.codexResult,
        iteration: state.iteration,
        maxIterations: state.maxIterations,
      },
      config?.signal
    );

    let review: Review = ReviewSchema.parse(rawReview);

    // Safety guard: never allow APPROVE when deterministic verification failed
    if (review.decision === "APPROVE" && !state.verifyResult.passed) {
      const guardIssue =
        "Verification failed despite APPROVE decision; fix failing verification checks.";
      const combinedInstructions = [
        review.instructions,
        state.verifyResult.summary,
        state.verifyResult.rawErrorTail,
      ]
        .filter((part) => part && part.trim().length > 0)
        .join("\n\n");

      review = {
        decision: "REVISE",
        issues: [...review.issues, guardIssue],
        instructions: combinedInstructions || guardIssue,
      };
    }

    let nextStatus: WorkflowStatus;
    let routeTo: string;

    if (review.decision === "APPROVE" && state.verifyResult.passed) {
      nextStatus = "DONE";
      routeTo = "END";
    } else if (
      review.decision === "BLOCKED" ||
      state.iteration >= state.maxIterations
    ) {
      nextStatus = "AWAITING_APPROVAL";
      routeTo = "human_escalation";
    } else {
      nextStatus = "CODING";
      routeTo = "codex_worker";
    }

    return {
      update: {
        review,
        status: nextStatus,
      },
      summary: `Review ${review.decision} (${review.issues.length} issue(s))`,
      decision: review.decision,
      routeTo,
    };
  });
}
