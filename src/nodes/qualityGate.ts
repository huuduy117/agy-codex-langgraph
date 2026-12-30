import { interrupt } from "@langchain/langgraph";
import { QualityDecision, type Evidence } from "../state/schemas.js";
import type {
  WorkflowState,
  WorkflowStateUpdate,
} from "../state/workflowState.js";
import type { Verifier } from "../adapters/types.js";
import { createHash } from "node:crypto";

export interface QualityInterrupt {
  type: "quality";
  version: string;
  evidence: Evidence;
}

export function needsQualityGate(state: WorkflowState) {
  const v = state.verifyResult;
  return (
    !!v?.evidence && (!!v.evidence.block || (v.exitCode === 0 && !v.passed))
  );
}
export async function evidenceCurrent(
  state: WorkflowState,
  verifier: Verifier,
) {
  const evidence = state.verifyResult?.evidence;
  if (!evidence) return true;
  const current = await verifier.captureBaseline(state.repoPath);
  return (
    createHash("sha256").update(JSON.stringify(current)).digest("hex") ===
    evidence.workspace
  );
}
export function createQualityGate(verifier: Verifier) {
  return async (state: WorkflowState): Promise<WorkflowStateUpdate> => {
    const result = state.verifyResult!;
    const evidence = result.evidence!;
    const payload: QualityInterrupt = {
      type: "quality",
      version: evidence.version,
      evidence,
    };
    const choice = QualityDecision.parse(interrupt(payload));
    if (choice.action === "abort") return { status: "FAILED" };
    if (
      choice.action === "recheck" ||
      evidence.block ||
      choice.version !== evidence.version ||
      !(await evidenceCurrent(state, verifier))
    ) {
      return { verifyResult: null, status: "VERIFYING", diff: "" };
    }
    return {
      verifyResult: {
        ...result,
        evidence: { ...evidence, note: choice.note },
        passed: true,
        summary: "Automated and manual checks passed",
      },
      status: "REVIEWING",
    };
  };
}
