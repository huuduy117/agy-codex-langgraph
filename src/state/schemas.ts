import { z } from "zod";

export function normalizeRelativeRepoPath(input: string): string {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    throw new Error("Allowed file path must not be empty.");
  }

  if (/[*?]/.test(trimmed)) {
    throw new Error(
      `Glob characters (*, ?) are not allowed in allowedFiles: "${input}"`
    );
  }

  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\") ||
    /^[A-Za-z]:/.test(trimmed)
  ) {
    throw new Error(
      `Absolute paths are not allowed in allowedFiles: "${input}"`
    );
  }

  let normalized = trimmed.replace(/\\/g, "/");
  normalized = normalized.replace(/\/+/g, "/");

  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }

  if (normalized.endsWith("/") && normalized.length > 1) {
    normalized = normalized.slice(0, -1);
  }

  if (normalized.length === 0 || normalized === ".") {
    throw new Error(`Invalid relative file path: "${input}"`);
  }

  const segments = normalized.split("/");
  for (const segment of segments) {
    if (segment === "..") {
      throw new Error(
        `Parent traversal ("..") is not allowed in allowedFiles: "${input}"`
      );
    }
    if (segment === ".") {
      throw new Error(
        `Unnormalized "." segment is not allowed in allowedFiles: "${input}"`
      );
    }
  }

  return normalized;
}

export const AllowedFilePathSchema = z
  .string()
  .min(1)
  .superRefine((value, ctx) => {
    try {
      normalizeRelativeRepoPath(value);
    } catch (err) {
      ctx.addIssue({
        code: "custom",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  })
  .transform((value) => normalizeRelativeRepoPath(value));

export function mergeAllowedFiles(
  existing: readonly string[],
  additions: readonly string[]
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of [...existing, ...additions]) {
    const normalized = normalizeRelativeRepoPath(raw);
    const dedupeKey =
      process.platform === "win32" ? normalized.toLowerCase() : normalized;
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      result.push(normalized);
    }
  }

  return result;
}

export const WorkflowStatusSchema = z.enum([
  "PLANNING",
  "AWAITING_APPROVAL",
  "CODING",
  "VERIFYING",
  "REVIEWING",
  "DONE",
  "FAILED",
]);
export type WorkflowStatus = z.infer<typeof WorkflowStatusSchema>;

export const PlanSchema = z.object({
  steps: z.array(z.string().min(1)).min(1),
  allowedFiles: z.array(AllowedFilePathSchema).min(1),
  acceptanceCriteria: z.array(z.string().min(1)).min(1),
});
export type Plan = z.infer<typeof PlanSchema>;

export const CodexExecutionSchema = z.object({
  status: z.enum(["COMPLETED", "PARTIAL", "FAILED"]),
  summary: z.string().min(1),
  modifiedFiles: z.array(z.string()),
});
export type CodexExecution = z.infer<typeof CodexExecutionSchema>;

export const VerifyResultSchema = z.object({
  passed: z.boolean(),
  exitCode: z.number().int(),
  summary: z.string(),
  rawErrorTail: z.string(),
  outOfScopeFiles: z.array(z.string()).default([]),
});
export type VerifyResult = z.infer<typeof VerifyResultSchema>;

export const ReviewSchema = z.object({
  decision: z.enum(["APPROVE", "REVISE", "BLOCKED"]),
  issues: z.array(z.string()),
  instructions: z.string(),
});
export type Review = z.infer<typeof ReviewSchema>;

export const HistoryEntrySchema = z.object({
  timestamp: z.string(),
  node: z.string(),
  iteration: z.number().int().min(0),
  durationMs: z.number().min(0),
  status: WorkflowStatusSchema,
  summary: z.string(),
  decision: z.string().optional(),
});
export type HistoryEntry = z.infer<typeof HistoryEntrySchema>;

export const WorkspaceFileEntrySchema = z.object({
  statusCode: z.string(),
  exists: z.boolean(),
  workingSha256: z.string().nullable(),
  stagedBlobHash: z.string().nullable(),
});
export type WorkspaceFileEntry = z.infer<typeof WorkspaceFileEntrySchema>;

export const WorkspaceSnapshotSchema = z.object({
  headCommit: z.string().nullable(),
  entries: z.record(z.string(), WorkspaceFileEntrySchema),
});
export type WorkspaceSnapshot = z.infer<typeof WorkspaceSnapshotSchema>;

export const PlanGateResumeSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("approve"),
  }),
  z.object({
    action: z.literal("edit"),
    plan: PlanSchema,
  }),
  z.object({
    action: z.literal("reject"),
    reason: z.string().optional(),
  }),
]);
export type PlanGateResume = z.infer<typeof PlanGateResumeSchema>;

export const EscalationResumeSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("continue"),
    instructions: z.string().trim().min(1),
    extraIterations: z.number().int().min(1).default(1),
    addAllowedFiles: z.array(AllowedFilePathSchema).optional(),
  }),
  z.object({
    action: z.literal("abort"),
    reason: z.string().optional(),
  }),
]);
export type EscalationResume = z.infer<typeof EscalationResumeSchema>;
