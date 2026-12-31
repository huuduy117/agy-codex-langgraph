import {rulesPrompt} from "../nodes/projectRules.js";
import {epicNotesPrompt} from "../nodes/lessons.js";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CodexSandboxMode } from "../config/env.js";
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
import { withTempRunDir } from "./tempFiles.js";
import type {
  CodexAdapter,
  CodexExecuteRequest,
  ReviewerAdapter,
  ReviewRequest,
  SubprocessRunnerFn,
} from "./types.js";

export interface CodexCliAdapterOptions {
  bin: string;
  sandbox: CodexSandboxMode;
  approveForMe: boolean;
  model?: string;
  effort?: string;
  extraArgs?: string[];
  timeoutMs: number;
  maxRetries?: number;
}

function buildCodexPrompt(
  input: CodexExecuteRequest,
  attempt: number,
  retryFeedback?: string
): string {
  if (attempt > 0) {
    return [
      "SCHEMA REPAIR MODE (READ-ONLY SANDBOX).",
      "Do not modify or rewrite any files in the repository.",
      "Inspect the current workspace changes from your previous execution and return ONLY a single valid JSON object matching the required output schema (`status`, `summary`, `modifiedFiles`).",
      "",
      "=== SCHEMA VALIDATION FEEDBACK ===",
      retryFeedback ?? "Previous output was not valid JSON matching the schema.",
    ].join("\n");
  }

  const sections = [
    "You are Codex Worker, a disciplined implementation engineer.",
    ...(input.phase?["Do not run commands or tests. Review edits by reading. Use only the file patch tool.",
      input.phase==="tests"?"Write failing regression tests only. No production changes.":"Implement minimal changes. Do not change tests."]:[]),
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
    sections.push(
      "",
      "=== HUMAN ESCALATION GUIDANCE ===",
      input.humanGuidance
    );
  }

  return sections.join("\n");
}

function extractLastMessageFromJsonl(stdout: string): string {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  let lastAgentText = "";

  for (const line of lines) {
    try {
      const event = JSON.parse(line) as Record<string, unknown>;
      if (event.item && typeof event.item === "object") {
        const item = event.item as Record<string, unknown>;
        if (
          typeof item.text === "string" &&
          (item.type === "agent_message" || item.type === "message")
        ) {
          lastAgentText = item.text;
        }
      } else if (typeof event.last_agent_message === "string") {
        lastAgentText = event.last_agent_message;
      } else if (typeof event.message === "string") {
        lastAgentText = event.message;
      }
    } catch {
      // Ignore non-JSON lines
    }
  }

  return lastAgentText || stdout;
}

function hasApprovalOverrideInExtraArgs(extraArgs: readonly string[]): boolean {
  for (let i = 0; i < extraArgs.length; i++) {
    const arg = extraArgs[i]!;
    if (
      arg === "--approve-for-me" ||
      arg === "--approvals-reviewer" ||
      arg.startsWith("--approvals-reviewer=") ||
      arg === "--dangerously-bypass-approvals-and-sandbox" ||
      arg.includes("approval_policy")
    ) {
      return true;
    }
    if ((arg === "-c" || arg === "--config") && i + 1 < extraArgs.length) {
      if (extraArgs[i + 1]!.includes("approval_policy")) {
        return true;
      }
    }
  }
  return false;
}

function sanitizeExtraArgsForReadOnlyRetry(
  extraArgs: readonly string[]
): string[] {
  const sanitized: string[] = [];
  for (let i = 0; i < extraArgs.length; i++) {
    const arg = extraArgs[i]!;
    if (
      arg === "-s" ||
      arg === "--sandbox" ||
      arg === "--approvals-reviewer"
    ) {
      i++; // Skip the flag's value token as well
      continue;
    }
    if ((arg === "-c" || arg === "--config") && i + 1 < extraArgs.length) {
      const nextVal = extraArgs[i + 1]!;
      if (/sandbox_mode/i.test(nextVal)) {
        i++;
        continue;
      }
    }
    if (
      arg.startsWith("--sandbox=") ||
      arg.startsWith("-s=") ||
      arg.startsWith("--approvals-reviewer=") ||
      /^(--config=|-c=).*sandbox_mode/i.test(arg) ||
      arg === "--approve-for-me" ||
      arg === "--dangerously-bypass-approvals-and-sandbox" ||
      arg === "--full-auto"
    ) {
      continue;
    }
    sanitized.push(arg);
  }
  return sanitized;
}

function buildCodexReviewPrompt(
  input: ReviewRequest,
  retryFeedback?: string
): string {
  const sections = [
    "You are Codex Reviewer, a strict senior code reviewer.",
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

export class CodexCliAdapter implements CodexAdapter, ReviewerAdapter {
  readonly name = "CodexCliAdapter";

  constructor(
    private readonly options: CodexCliAdapterOptions,
    private readonly runner: SubprocessRunnerFn = runSubprocess
  ) {}

  private buildArgs(
    repoPath: string,
    schemaPath: string,
    lastMessagePath: string,
    attempt: number,
    restricted=false
  ): string[] {
    // On schema retry attempts (> 0), force OS-level read-only sandbox and omit --approve-for-me
    const effectiveSandbox: CodexSandboxMode =
      attempt > 0 ? "read-only" : this.options.sandbox;

    const args = [
      "exec",
      "-C",
      repoPath,
      "-s",
      effectiveSandbox,
      "--ephemeral",
      "--color",
      "never",
      "--output-schema",
      schemaPath,
      "-o",
      lastMessagePath,
      "--json",
    ];

    const safeExtraArgs =
      this.options.extraArgs && this.options.extraArgs.length > 0
        ? attempt > 0
          ? sanitizeExtraArgsForReadOnlyRetry(this.options.extraArgs)
          : this.options.extraArgs
        : [];

    if (
      attempt === 0 &&
      !restricted && this.options.approveForMe &&
      effectiveSandbox !== "read-only"
    ) {
      args.push("--approve-for-me");
    } else if (restricted || !hasApprovalOverrideInExtraArgs(safeExtraArgs)) {
      // Disable interactive approval prompts in non-interactive headless `codex exec`
      args.push("-c", 'approval_policy="never"');
    }

    if (this.options.model) {
      args.push("--model", this.options.model);
    }
    if (this.options.effort) {
      args.push("--effort", this.options.effort);
    }
    if(restricted){
      args.push("--disable","shell_tool","--disable","unified_exec","--disable","multi_agent","-c","mcp_servers={}");
    }else if (safeExtraArgs.length > 0) {
      args.push(...safeExtraArgs);
    }

    // Trailing "-" instructs `codex exec` to read the full prompt from stdin
    args.push("-");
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
      invoke: async (attempt, retryFeedback) =>
        withTempRunDir("codex-exec", async (dir) => {
          const schemaPath = path.join(dir, "schema.json");
          const lastMessagePath = path.join(dir, "last-message.json");
          await writeFile(
            schemaPath,
            JSON.stringify(jsonSchema, null, 2),
            "utf8"
          );

          const res = await this.runner({
            command: this.options.bin,
            args: this.buildArgs(
              input.repoPath,
              schemaPath,
              lastMessagePath,
              attempt,
              !!input.phase
            ),
            cwd: input.repoPath,
            stdin: buildCodexPrompt(input, attempt, retryFeedback),
            timeoutMs: this.options.timeoutMs,
            signal,
          });

          if (res.timedOut || res.aborted || res.exitCode !== 0) {
            throw new SubprocessExecutionError(
              `Codex worker failed (exit=${String(res.exitCode)}, timedOut=${res.timedOut}, aborted=${res.aborted}): ${res.stderr.trim() || res.stdout.slice(0, 300)}`,
              {
                command: this.options.bin,
                exitCode: res.exitCode,
                timedOut: res.timedOut,
                aborted: res.aborted,
                stderr: res.stderr,
              }
            );
          }

          let lastMessage = "";
          try {
            lastMessage = (await readFile(lastMessagePath, "utf8")).trim();
          } catch {
            // Fall through to JSONL stdout fallback
          }

          return lastMessage.length > 0
            ? lastMessage
            : extractLastMessageFromJsonl(res.stdout);
        }),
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
      invoke: async (_attempt, retryFeedback) =>
        withTempRunDir("codex-review", async (dir) => {
          const schemaPath = path.join(dir, "schema.json");
          const lastMessagePath = path.join(dir, "last-message.json");
          await writeFile(
            schemaPath,
            JSON.stringify(jsonSchema, null, 2),
            "utf8"
          );

          const res = await this.runner({
            command: this.options.bin,
            args: this.buildArgs(
              input.repoPath,
              schemaPath,
              lastMessagePath,
              1,
              true
            ),
            cwd: input.repoPath,
            stdin: buildCodexReviewPrompt(input, retryFeedback),
            timeoutMs: this.options.timeoutMs,
            signal,
          });

          if (res.timedOut || res.aborted || res.exitCode !== 0) {
            throw new SubprocessExecutionError(
              `Codex reviewer failed (exit=${String(res.exitCode)}, timedOut=${res.timedOut}, aborted=${res.aborted}): ${res.stderr.trim() || res.stdout.slice(0, 300)}`,
              {
                command: this.options.bin,
                exitCode: res.exitCode,
                timedOut: res.timedOut,
                aborted: res.aborted,
                stderr: res.stderr,
              }
            );
          }

          let lastMessage = "";
          try {
            lastMessage = (await readFile(lastMessagePath, "utf8")).trim();
          } catch {
            // Fall through to JSONL stdout fallback
          }

          return lastMessage.length > 0
            ? lastMessage
            : extractLastMessageFromJsonl(res.stdout);
        }),
    });
  }
}
