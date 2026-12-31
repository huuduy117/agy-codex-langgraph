import {taskWithSpec} from "../state/clarification.js";
import {synthesis,guardCoverage} from "./reviewParts.js";
import {evidenceCurrent} from "./qualityGate.js";
import type { ReviewerAdapter, Verifier } from "../adapters/types.js";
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
  offload?:boolean;
  epicNotes?: () => string[];
  agy: ReviewerAdapter;
  verifier?:Verifier;
  finalReview?:boolean;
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
        task: taskWithSpec(state),
          rules:state.rules,
          epicNotes: deps.epicNotes?.(),
        repoPath: state.repoPath,
        plan: state.plan,
        diff: synthesis(state),
        verifyResult: state.verifyResult,
        codexResult: state.codexResult,
        iteration: state.iteration,
        maxIterations: state.maxIterations,
      },
      config?.signal
    );

    let review: Review = guardCoverage(state,ReviewSchema.parse(rawReview));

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

    if(review.decision==="APPROVE" && state.codexResult?.status!=="COMPLETED") {
      review={decision:"REVISE",issues:["Worker did not complete"],instructions:"Complete the approved task before approval."};
    }
    if(deps.verifier && !await evidenceCurrent(state,deps.verifier)) {
      review={decision:"BLOCKED",issues:["Workspace changed after verification"],instructions:"Inspect the changes and verify again."};
    }
    let nextStatus: WorkflowStatus;
    let routeTo: string;

    if (review.decision === "APPROVE" && state.verifyResult.passed) {
      nextStatus = deps.finalReview?"INTEGRATING":deps.offload?"AWAITING_FINAL":"DONE";
      routeTo = deps.finalReview?"prepare_integration":"END";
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
