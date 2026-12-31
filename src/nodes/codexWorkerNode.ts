import {taskWithSpec} from "../state/clarification.js";
import { SchemaValidationError } from "../adapters/schemaEnforcer.js";
import { SubprocessExecutionError } from "../adapters/subprocess.js";
import type { CodexAdapter, Verifier } from "../adapters/types.js";
import {
  withStepTelemetry,
  type WorkflowLogger,
} from "../observability/logger.js";
import type { CodexExecution } from "../state/schemas.js";

export interface CodexWorkerNodeDeps {
  offload?:boolean;
  epicNotes?: () => string[];
  codex: CodexAdapter;
  verifier: Verifier;
  logger: WorkflowLogger;
}

export function createCodexWorkerNode(deps: CodexWorkerNodeDeps) {
  return withStepTelemetry("codex_worker", deps.logger, async (state, config) => {
    if (!state.plan) {
      throw new Error("codex_worker reached without an approved plan.");
    }

    const baseline =
      state.workspaceBaseline ??
      (await deps.verifier.captureBaseline(state.repoPath));
    const nextIteration = state.iteration + 1;

    let codexResult: CodexExecution;
    try {
      codexResult = await deps.codex.execute(
        {
          task: taskWithSpec(state),
          phase:deps.offload?"implementation":undefined,
          rules:state.rules,
          epicNotes: deps.epicNotes?.(),
          repoPath: state.repoPath,
          plan: state.plan,
          iteration: nextIteration,
          reviewFeedback: state.review,
          humanGuidance: state.humanGuidance,
        },
        config?.signal
      );
    } catch (err) {
      if (err instanceof SchemaValidationError) {
        // Exhausted schema retries fail the node transparently per spec Section 4 & 6.1.3
        throw err;
      }
      if (err instanceof SubprocessExecutionError) {
        // Convert timeout/non-zero exit into FAILED state so verify_node still audits disk changes
        codexResult = {
          status: "FAILED",
          summary: `Codex execution failed (exit=${String(err.exitCode)}, timedOut=${err.timedOut}, aborted=${err.aborted}): ${err.message}`,
          modifiedFiles: [],
        };
      } else {
        throw err;
      }
    }

    return {
      update: {
        workspaceBaseline: baseline,
        codexResult,
        iteration: nextIteration,
        humanGuidance: null,
        status: "VERIFYING",
      },
      summary: `Codex ${codexResult.status} (iter ${nextIteration}): ${codexResult.summary}`,
      decision: codexResult.status,
      routeTo: "verify_node",
    };
  });
}
