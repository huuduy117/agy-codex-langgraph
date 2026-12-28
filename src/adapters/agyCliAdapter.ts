import { writeFile } from "node:fs/promises";
import path from "node:path";
import {
  PlanSchema,
  ReviewSchema,
  type Plan,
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
import { withTempRunDir } from "./tempFiles.js";
import type {
  AgyAdapter,
  PlanRequest,
  ReviewRequest,
  SubprocessRunnerFn,
} from "./types.js";

export interface AgyCliAdapterOptions {
  bin: string;
  model?: string;
  effort?: string;
  extraArgs?: string[];
  timeoutMs: number;
  maxRetries?: number;
}

const STDIN_POINTER_PROMPT =
  "Read and follow all instructions provided on stdin. Output strictly valid JSON matching the schema.";

function buildPlanPrompt(input: PlanRequest, retryFeedback?: string): string {
  const sections = [
    "You are AGY Planner, a senior software architect.",
    "Analyze the task and repository context below, then produce a concrete implementation plan as a single JSON object matching the schema.",
    "",
    "STRICT RULES:",
    "1. `steps`: concrete, ordered implementation steps.",
    "2. `allowedFiles`: list of exact, concrete relative file paths inside the repository (e.g. `src/auth/validate.ts`).",
    "   - NEVER use glob wildcards (`*` or `?`).",
    "   - NEVER use absolute paths or parent traversal (`..`).",
    "3. `acceptanceCriteria`: objective, testable acceptance criteria.",
    "",
    "=== TASK ===",
    input.task,
    "",
    "=== REPOSITORY CONTEXT ===",
    input.repoContext || "(empty repository context)",
  ];

  if (retryFeedback) {
    sections.push("", "=== SCHEMA VALIDATION FEEDBACK ===", retryFeedback);
  }

  return sections.join("\n");
}

function buildReviewPrompt(
  input: ReviewRequest,
  retryFeedback?: string
): string {
  const sections = [
    "You are AGY Reviewer, a strict senior code reviewer.",
    "Inspect the git diff, deterministic verification results, and Codex execution summary against the acceptance criteria.",
    "Return ONLY a single JSON object matching the schema (`decision`, `issues`, `instructions`).",
    "",
    "DECISION RULES:",
    '- Return "APPROVE" ONLY if `verifyResult.passed` is true AND every acceptance criterion is satisfied.',
    '- Return "REVISE" with concrete `issues` and actionable `instructions` if tests/checks failed or criteria are unmet.',
    '- Return "BLOCKED" only if human intervention or external clarification is required.',
    "",
    `Iteration: ${input.iteration} / ${input.maxIterations}`,
    "",
    "=== TASK ===",
    input.task,
    "",
    "=== ALLOWED FILES ===",
    input.plan.allowedFiles.join("\n"),
    "",
    "=== ACCEPTANCE CRITERIA ===",
    input.plan.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join("\n"),
    "",
    "=== CODEX EXECUTION SUMMARY ===",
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

function unwrapAgyStdout(
  stdout: string,
  stderr: string,
  bin: string
): unknown {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return "";
  }

  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const envelope = parsed as Record<string, unknown>;
      const looksLikeEnvelope =
        "status" in envelope ||
        "structured_output" in envelope ||
        "conversation_id" in envelope;

      if (looksLikeEnvelope) {
        if (
          typeof envelope.status === "string" &&
          envelope.status.toUpperCase() !== "SUCCESS"
        ) {
          const detail =
            typeof envelope.response === "string" && envelope.response.trim()
              ? envelope.response.trim()
              : stderr.trim() || `status=${envelope.status}`;
          throw new SubprocessExecutionError(
            `AGY CLI returned non-SUCCESS status "${envelope.status}": ${detail}`,
            {
              command: bin,
              exitCode: 0,
              timedOut: false,
              aborted: false,
              stderr,
            }
          );
        }

        if (
          envelope.structured_output !== undefined &&
          envelope.structured_output !== null
        ) {
          return envelope.structured_output;
        }
        if (typeof envelope.response === "string") {
          return envelope.response;
        }
      }
    }
  } catch (err) {
    if (err instanceof SubprocessExecutionError) {
      throw err;
    }
    // Non-JSON stdout falls through to SchemaEnforcer extraction
  }

  return stdout;
}

export class AgyCliAdapter implements AgyAdapter {
  readonly name = "AgyCliAdapter";

  constructor(
    private readonly options: AgyCliAdapterOptions,
    private readonly runner: SubprocessRunnerFn = runSubprocess
  ) {}

  private buildArgs(schemaPath: string): string[] {
    const args = [
      "--print",
      "--output-format",
      "json",
      "--json-schema",
      schemaPath,
      "--disable-slash-commands",
      "--mode",
      "plan",
    ];

    if (this.options.model) {
      args.push("--model", this.options.model);
    }
    if (this.options.effort) {
      args.push("--effort", this.options.effort);
    }
    if (this.options.extraArgs && this.options.extraArgs.length > 0) {
      args.push(...this.options.extraArgs);
    }

    args.push(STDIN_POINTER_PROMPT);
    return args;
  }

  async plan(input: PlanRequest, signal?: AbortSignal): Promise<Plan> {
    const jsonSchema = toStrictJsonSchema(PlanSchema);

    return runWithSchemaRetry({
      schema: PlanSchema,
      maxRetries: this.options.maxRetries ?? 2,
      invoke: async (_attempt, retryFeedback) =>
        withTempRunDir("agy-plan", async (dir) => {
          const schemaPath = path.join(dir, "schema.json");
          await writeFile(
            schemaPath,
            JSON.stringify(jsonSchema, null, 2),
            "utf8"
          );

          const res = await this.runner({
            command: this.options.bin,
            args: this.buildArgs(schemaPath),
            cwd: input.repoPath,
            stdin: buildPlanPrompt(input, retryFeedback),
            timeoutMs: this.options.timeoutMs,
            signal,
          });

          if (res.timedOut || res.aborted || res.exitCode !== 0) {
            throw new SubprocessExecutionError(
              `AGY planner failed (exit=${String(res.exitCode)}, timedOut=${res.timedOut}, aborted=${res.aborted}): ${res.stderr.trim() || res.stdout.slice(0, 300)}`,
              {
                command: this.options.bin,
                exitCode: res.exitCode,
                timedOut: res.timedOut,
                aborted: res.aborted,
                stderr: res.stderr,
              }
            );
          }

          return unwrapAgyStdout(res.stdout, res.stderr, this.options.bin);
        }),
    });
  }

  async review(input: ReviewRequest, signal?: AbortSignal): Promise<Review> {
    const jsonSchema = toStrictJsonSchema(ReviewSchema);

    return runWithSchemaRetry({
      schema: ReviewSchema,
      maxRetries: this.options.maxRetries ?? 2,
      invoke: async (_attempt, retryFeedback) =>
        withTempRunDir("agy-review", async (dir) => {
          const schemaPath = path.join(dir, "schema.json");
          await writeFile(
            schemaPath,
            JSON.stringify(jsonSchema, null, 2),
            "utf8"
          );

          const res = await this.runner({
            command: this.options.bin,
            args: this.buildArgs(schemaPath),
            cwd: input.repoPath,
            stdin: buildReviewPrompt(input, retryFeedback),
            timeoutMs: this.options.timeoutMs,
            signal,
          });

          if (res.timedOut || res.aborted || res.exitCode !== 0) {
            throw new SubprocessExecutionError(
              `AGY reviewer failed (exit=${String(res.exitCode)}, timedOut=${res.timedOut}, aborted=${res.aborted}): ${res.stderr.trim() || res.stdout.slice(0, 300)}`,
              {
                command: this.options.bin,
                exitCode: res.exitCode,
                timedOut: res.timedOut,
                aborted: res.aborted,
                stderr: res.stderr,
              }
            );
          }

          return unwrapAgyStdout(res.stdout, res.stderr, this.options.bin);
        }),
    });
  }
}
