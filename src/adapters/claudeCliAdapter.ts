import { rulesPrompt } from "../nodes/projectRules.js";
import { epicNotesPrompt } from "../nodes/lessons.js";
import {
  CodexExecutionSchema,
  PartReviewSchema,
  ReviewSchema,
  type CodexExecution,
  type Review,
} from "../state/schemas.js";
import {
  runWithSchemaRetry,
  toStrictJsonSchema,
} from "./schemaEnforcer.js";
import {
  SubprocessExecutionError,
  runSubprocess,
} from "./subprocess.js";
import type {
  CodexAdapter,
  CodexExecuteRequest,
  ReviewerAdapter,
  ReviewRequest,
  SubprocessRunnerFn,
} from "./types.js";

export const CLAUDE_READ_ONLY_DISALLOWED_TOOLS =
  "Edit,Write,MultiEdit,NotebookEdit,Bash";

export interface ClaudeCliAdapterOptions {
  bin: string;
  model?: string;
  effort?: string;
  extraArgs?: string[];
  timeoutMs: number;
  maxRetries?: number;
}

function sanitizeClaudeExtraArgs(
  extraArgs: readonly string[],
  readOnly: boolean,
  restrictedPhase: boolean
): string[] {
  if (!readOnly && !restrictedPhase) {
    return [...extraArgs];
  }
  const sanitized: string[] = [];
  for (let i = 0; i < extraArgs.length; i++) {
    const arg = extraArgs[i]!;
    if (
      arg === "--allowedTools" ||
      arg === "--disallowedTools" ||
      arg === "--permission-mode"
    ) {
      i++;
      continue;
    }
    if (
      arg.startsWith("--allowedTools=") ||
      arg.startsWith("--disallowedTools=") ||
      arg.startsWith("--permission-mode=") ||
      arg === "--dangerously-skip-permissions"
    ) {
      continue;
    }
    sanitized.push(arg);
  }
  return sanitized;
}

function extractClaudeEnvelope(
  envelope: Record<string, unknown>,
  stderr: string,
  bin: string
): unknown {
  if (
    envelope.is_error === true ||
    (typeof envelope.subtype === "string" &&
      envelope.subtype.toLowerCase() === "error")
  ) {
    const detail =
      (typeof envelope.result === "string" && envelope.result.trim()) ||
      (typeof envelope.error === "string" && envelope.error.trim()) ||
      stderr.trim() ||
      "Claude CLI returned an error result";
    throw new SubprocessExecutionError(`Claude CLI error: ${detail}`, {
      command: bin,
      exitCode: 0,
      timedOut: false,
      aborted: false,
      stderr,
    });
  }

  if (
    envelope.structured_output !== undefined &&
    envelope.structured_output !== null
  ) {
    return envelope.structured_output;
  }
  if (typeof envelope.result === "string" && envelope.result.trim().length > 0) {
    return envelope.result;
  }
  return "";
}

function unwrapClaudeStdout(
  stdout: string,
  stderr: string,
  bin: string
): unknown {
  const trimmed = stdout.trim();
  if (!trimmed) return "";

  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(lines[i]!) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        if (
          record.type === "result" ||
          "structured_output" in record ||
          "is_error" in record
        ) {
          return extractClaudeEnvelope(record, stderr, bin);
        }
      }
    } catch (err) {
      if (err instanceof SubprocessExecutionError) {
        throw err;
      }
    }
  }

  return stdout;
}

function buildClaudeExecutePrompt(
  input: CodexExecuteRequest,
  attempt: number,
  retryFeedback?: string
): string {
  if (attempt > 0) {
    return [
      "SCHEMA REPAIR MODE (READ-ONLY).",
      "Do not modify or rewrite any files in the repository.",
      "Inspect the current workspace changes from your previous execution and return ONLY a single valid JSON object matching the required output schema (`status`, `summary`, `modifiedFiles`).",
      "",
      "=== SCHEMA VALIDATION FEEDBACK ===",
      retryFeedback ?? "Previous output was not valid JSON matching the schema.",
    ].join("\n");
  }

  const sections = [
    "You are Claude Worker, a disciplined implementation engineer.",
    ...(input.phase
      ? [
          "Do not run shell commands or tests. Review edits by reading.",
          input.phase === "tests"
            ? "Write failing regression tests only. No production changes."
            : "Implement minimal changes. Do not change tests.",
        ]
      : []),
    `Iteration: ${input.iteration}`,
    "",
    "STRICT SCOPE RULES:",
    "- You may ONLY create, edit, or delete files explicitly listed in ALLOWED FILES below.",
    "- Do NOT expand scope or touch any file outside ALLOWED FILES.",
    "- Do NOT run git commit or modify git HEAD.",
    "- Extend existing repository patterns instead of adding a second implementation for the same behavior.",
    "- Fix root causes directly; do not add workarounds, fake data, or weakened tests.",
    "- Finish by returning ONLY a JSON object matching the output schema (`status`, `summary`, `modifiedFiles`, optional single-line `learned` <= 240 chars if a reusable repo pitfall or command was discovered).",
    "",
    "=== TASK ===",
    input.task,
    rulesPrompt(input.rules),
    epicNotesPrompt(input.epicNotes),
    "",
    "=== PLAN STEPS ===",
    input.plan.steps.map((s, i) => `${i + 1}. ${s}`).join("\n"),
    "",
    "=== ALLOWED FILES (EXACT PATHS ONLY) ===",
    input.plan.allowedFiles.join("\n"),
    "",
    "=== ACCEPTANCE CRITERIA ===",
    input.plan.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join("\n"),
  ];

  if (input.reviewFeedback) {
    sections.push(
      "",
      "=== REVIEW FEEDBACK FROM PREVIOUS ITERATION ===",
      `Decision: ${input.reviewFeedback.decision}`,
      "Issues:",
      ...input.reviewFeedback.issues.map((issue) => `- ${issue}`),
      `Instructions: ${input.reviewFeedback.instructions}`
    );
  }

  if (input.humanGuidance) {
    sections.push("", "=== HUMAN ESCALATION GUIDANCE ===", input.humanGuidance);
  }

  return sections.join("\n");
}

function buildClaudeReviewPrompt(
  input: ReviewRequest,
  retryFeedback?: string
): string {
  const sections = [
    "You are Claude Reviewer, a strict senior code reviewer.",
    "Inspect the git diff, deterministic verification results, and worker execution summary against the acceptance criteria.",
    "Do NOT execute shell commands and do NOT modify any files (read-only review mode).",
    "Return ONLY a single JSON object matching the schema (`decision`, `issues`, `instructions`).",
    "",
    ...(input.partId
      ? [
          "Review this part. Return partId exactly " +
            input.partId +
            " and cite location, severity and fix for each issue.",
        ]
      : []),
    "DECISION RULES:",
    '- Return "APPROVE" ONLY if `verifyResult.passed` is true AND every acceptance criterion is satisfied.',
    '- Return "REVISE" with concrete `issues` and actionable `instructions` if tests/checks failed or criteria are unmet.',
    '- Return "BLOCKED" only if human intervention or external clarification is required.',
    "",
    "REVIEW QUALITY RULES:",
    "- Report provable defects only, citing `file:line` or concrete check output; ignore style/naming/taste unless required by `Project references`.",
    "- Probe edge cases: empty/large input, concurrent execution, mid-flight failures, and legacy data or old checkpoints.",
    '- Mutation & test-quality check: return "REVISE" if a test would still pass with the bug restored or if assertions were weakened.',
    "- Reject workarounds and duplicated patterns even when deterministic checks pass.",
    "- Optionally include `remediationLevel` (`codebase | static_check | project_rule | skill | human_note`) when recommending the lowest durable layer for a systemic fix.",
    "",
    `Iteration: ${input.iteration} / ${input.maxIterations}`,
    "",
    "=== TASK ===",
    input.task,
    rulesPrompt(input.rules),
    epicNotesPrompt(input.epicNotes),
    "",
    "=== ALLOWED FILES ===",
    input.plan.allowedFiles.join("\n"),
    "",
    "=== ACCEPTANCE CRITERIA ===",
    input.plan.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join("\n"),
    "",
    "=== WORKER EXECUTION SUMMARY ===",
    input.codexResult
      ? JSON.stringify(input.codexResult, null, 2)
      : "(no summary)",
    "",
    "=== DETERMINISTIC VERIFY RESULT ===",
    JSON.stringify(input.verifyResult, null, 2),
    "",
    "=== GIT DIFF (SCOPED & TRUNCATED) ===",
    input.diff || "(empty diff)",
  ];

  if (retryFeedback) {
    sections.push("", "=== SCHEMA VALIDATION FEEDBACK ===", retryFeedback);
  }

  return sections.join("\n");
}

export class ClaudeCliAdapter implements CodexAdapter, ReviewerAdapter {
  readonly name = "ClaudeCliAdapter";

  constructor(
    private readonly options: ClaudeCliAdapterOptions,
    private readonly runner: SubprocessRunnerFn = runSubprocess
  ) {}

  private buildArgs(
    jsonSchema: Record<string, unknown>,
    readOnly: boolean,
    restrictedPhase: boolean
  ): string[] {
    const args = [
      "-p",
      "--output-format",
      "json",
      "--json-schema",
      JSON.stringify(jsonSchema),
    ];

    if (this.options.model) {
      args.push("--model", this.options.model);
    }
    if (this.options.effort) {
      args.push("--effort", this.options.effort);
    }

    if (readOnly) {
      args.push("--disallowedTools", CLAUDE_READ_ONLY_DISALLOWED_TOOLS);
    } else if (restrictedPhase) {
      args.push("--disallowedTools", "Bash");
    }

    if (this.options.extraArgs && this.options.extraArgs.length > 0) {
      args.push(
        ...sanitizeClaudeExtraArgs(
          this.options.extraArgs,
          readOnly,
          restrictedPhase
        )
      );
    }

    return args;
  }

  async execute(
    input: CodexExecuteRequest,
    signal?: AbortSignal
  ): Promise<CodexExecution> {
    const jsonSchema = toStrictJsonSchema(CodexExecutionSchema);

    return runWithSchemaRetry({
      schema: CodexExecutionSchema,
      maxRetries: this.options.maxRetries ?? 2,
      invoke: async (attempt, retryFeedback) => {
        const res = await this.runner({
          command: this.options.bin,
          args: this.buildArgs(
            jsonSchema,
            attempt > 0,
            Boolean(input.phase)
          ),
          cwd: input.repoPath,
          stdin: buildClaudeExecutePrompt(input, attempt, retryFeedback),
          timeoutMs: this.options.timeoutMs,
          signal,
        });

        if (res.timedOut || res.aborted || res.exitCode !== 0) {
          throw new SubprocessExecutionError(
            `Claude worker failed (exit=${String(res.exitCode)}, timedOut=${res.timedOut}, aborted=${res.aborted}): ${res.stderr.trim() || res.stdout.slice(0, 300)}`,
            {
              command: this.options.bin,
              exitCode: res.exitCode,
              timedOut: res.timedOut,
              aborted: res.aborted,
              stderr: res.stderr,
            }
          );
        }

        return unwrapClaudeStdout(res.stdout, res.stderr, this.options.bin);
      },
    });
  }

  async review(
    input: ReviewRequest,
    signal?: AbortSignal
  ): Promise<Review> {
    const schema = input.partId ? PartReviewSchema : ReviewSchema;
    const jsonSchema = toStrictJsonSchema(schema);

    return runWithSchemaRetry<Review>({
      schema,
      maxRetries: this.options.maxRetries ?? 2,
      invoke: async (_attempt, retryFeedback) => {
        const res = await this.runner({
          command: this.options.bin,
          args: this.buildArgs(jsonSchema, true, true),
          cwd: input.repoPath,
          stdin: buildClaudeReviewPrompt(input, retryFeedback),
          timeoutMs: this.options.timeoutMs,
          signal,
        });

        if (res.timedOut || res.aborted || res.exitCode !== 0) {
          throw new SubprocessExecutionError(
            `Claude reviewer failed (exit=${String(res.exitCode)}, timedOut=${res.timedOut}, aborted=${res.aborted}): ${res.stderr.trim() || res.stdout.slice(0, 300)}`,
            {
              command: this.options.bin,
              exitCode: res.exitCode,
              timedOut: res.timedOut,
              aborted: res.aborted,
              stderr: res.stderr,
            }
          );
        }

        return unwrapClaudeStdout(res.stdout, res.stderr, this.options.bin);
      },
    });
  }
}
