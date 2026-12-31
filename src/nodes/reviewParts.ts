import {taskWithSpec} from "../state/clarification.js";
import type { ReviewerAdapter, Verifier } from "../adapters/types.js";
import type {
  WorkflowState,
  WorkflowStateUpdate,
} from "../state/workflowState.js";
import { PartReviewSchema, type Review } from "../state/schemas.js";
import { evidenceCurrent } from "./qualityGate.js";

export function reviewTarget(state: WorkflowState) {
  if (!state.verifyResult) return "verify_node";
  return state.verifyResult.passed &&
    state.coverage?.parts.some((p) => !p.result)
    ? "review_part"
    : "agy_reviewer";
}

export function reviewPart(agy: ReviewerAdapter, verifier: Verifier) {
  return async (
    state: WorkflowState,
    config: { signal?: AbortSignal },
  ): Promise<WorkflowStateUpdate> => {
    if (!(await evidenceCurrent(state, verifier)))
      return {
        verifyResult: null,
        coverage: null,
        diff: "",
        status: "VERIFYING",
      };
    const coverage = state.coverage!;
    const part = coverage.parts.find((p) => !p.result)!;
    const answer = await agy.review(
      {
        task: taskWithSpec(state),
          rules:state.rules,
        repoPath: state.repoPath,
        plan: state.plan!,
        iteration: state.iteration,
        maxIterations: state.maxIterations,
        codexResult: state.codexResult,
        verifyResult: state.verifyResult!,
        partId: part.id,
        diff:
          part.file +
          " · " +
          part.kind +
          " @ " +
          part.offset +
          "\n" +
          part.text,
      },
      config.signal,
    );
    const parsed = PartReviewSchema.safeParse(answer);
    const result =
      parsed.success && parsed.data.partId === part.id
        ? parsed.data
        : {
            partId: "",
            decision: "BLOCKED" as const,
            issues: ["Invalid or duplicate review receipt"],
            instructions: "Review the missing section again.",
          };
    return {
      coverage: {
        ...coverage,
        parts: coverage.parts.map((p) =>
          p.id === part.id ? { ...p, result } : p,
        ),
      },
    };
  };
}

export function synthesis(state: WorkflowState) {
  const c = state.coverage;
  if (!c) return state.diff;
  return [
    "Check contracts and dependencies across these modules, files and callers.",
    ...c.parts.map((p) =>
      [
        p.file,
        p.kind,
        p.offset,
        p.result?.decision,
        p.result?.issues.join(", "),
        p.result?.instructions.slice(0, 400),
      ].join(" · "),
    ),
    ...c.manual.map((file) => "Manual review: " + file),
    state.diff,
  ].join("\n");
}
export function guardCoverage(state: WorkflowState, summary: Review): Review {
  const c = state.coverage;
  if (!c)
    return state.verifyResult?.evidence && state.verifyResult.passed
      ? {
          decision: "BLOCKED",
          issues: ["No review manifest"],
          instructions: "Recheck files.",
        }
      : summary;
  const missing = c.files.filter(
    (file) =>
      !c.parts.some((p) => p.file === file) &&
      !(c.manual.includes(file) && state.verifyResult?.evidence?.note),
  );
  const invalid = c.parts.filter((p) => p.result?.partId !== p.id);
  const rejected = c.parts.filter(
    (p) => p.result?.decision !== "APPROVE" || p.result.issues.length,
  );
  const block =
    missing.length ||
    invalid.length ||
    rejected.some((p) => p.result?.decision === "BLOCKED") ||
    new Set(c.parts.map((p) => p.id)).size !== c.parts.length;
  if (!block && !rejected.length && !summary.issues.length) return summary;
  return {
    decision: block || summary.decision === "BLOCKED" ? "BLOCKED" : "REVISE",
    issues: [
      ...missing.map((file) => "Missing review: " + file),
      ...invalid.map((p) => "Invalid receipt: " + p.file),
      ...rejected.flatMap((p) =>
        (p.result?.issues.length
          ? p.result.issues
          : [p.result?.instructions ?? "No review"]
        ).map((issue) => p.file + " @ " + p.offset + " · " + issue),
      ),
      ...summary.issues,
    ],
    instructions: rejected
      .map((p) => p.result?.instructions)
      .concat(summary.instructions)
      .join("\n"),
  };
}
