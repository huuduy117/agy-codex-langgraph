import type { Verifier } from "../adapters/types.js";
import {
  withStepTelemetry,
  type WorkflowLogger,
} from "../observability/logger.js";

export interface VerifyNodeDeps {
  verifier: Verifier;
  logger: WorkflowLogger;
}

export function createVerifyNode(deps: VerifyNodeDeps) {
  return withStepTelemetry("verify_node", deps.logger, async (state, config) => {
    if (!state.plan) {
      throw new Error("verify_node reached without a plan.");
    }

    const { diff, verifyResult,coverage } = await deps.verifier.verify(
      {
        repoPath: state.repoPath,
        plan: state.plan,
        baseline: state.workspaceBaseline,
        iteration: state.iteration,
      },
      config?.signal
    );

    return {
      update: {
        diff,
        coverage:coverage??null,
        verifyResult,
        status: "REVIEWING",
      },
      summary: verifyResult.summary,
      decision: verifyResult.passed ? "VERIFY_PASS" : "VERIFY_FAIL",
      routeTo: verifyResult.evidence && (verifyResult.evidence.block||(!verifyResult.passed&&!verifyResult.exitCode))?"quality_gate":"agy_reviewer",
    };
  });
}
