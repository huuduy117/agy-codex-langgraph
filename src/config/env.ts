import {BudgetSchema} from "../observability/metrics.js";
import {TierTableSchema, type TierTable} from "./modelTiers.js";
import {Mode} from "../state/clarification.js";
import { RulePolicies,type RulesOptions } from "../nodes/projectRules.js";
import { GatesSchema, type Gates } from "../state/schemas.js";
import { z } from "zod";

export const AdapterModeSchema = z.enum(["cli", "mock", "api"]);
export type AdapterMode = z.infer<typeof AdapterModeSchema>;

export const WorkerRuntimeSchema = z.enum(["codex", "claude"]);
export type WorkerRuntime = z.infer<typeof WorkerRuntimeSchema>;

export const ReviewerRuntimeSchema = z.enum(["agy", "claude", "codex"]);
export type ReviewerRuntime = z.infer<typeof ReviewerRuntimeSchema>;

export const CodexSandboxSchema = z.enum([
  "read-only",
  "workspace-write",
  "danger-full-access",
]);
export type CodexSandboxMode = z.infer<typeof CodexSandboxSchema>;

export const CheckpointerProviderSchema = z.enum(["memory", "sqlite", "postgres"]);
export type CheckpointerProvider = z.infer<typeof CheckpointerProviderSchema>;

export const LogFormatSchema = z.enum(["pretty", "json"]);
export type LogFormat = z.infer<typeof LogFormatSchema>;

export function splitArgsString(input: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let escaping = false;
  let tokenStarted = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;

    if (escaping) {
      current += ch;
      escaping = false;
      tokenStarted = true;
      continue;
    }

    if (ch === "\\" && quote === '"') {
      const next = input[i + 1];
      if (next === '"' || next === "\\") {
        escaping = true;
        continue;
      }
    }

    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      tokenStarted = true;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      tokenStarted = true;
      continue;
    }

    if (/\s/.test(ch)) {
      if (tokenStarted) {
        args.push(current);
        current = "";
        tokenStarted = false;
      }
      continue;
    }

    current += ch;
    tokenStarted = true;
  }

  if (quote !== null) {
    throw new Error(`Unterminated quote in argument string: ${input}`);
  }
  if (tokenStarted) {
    args.push(current);
  }
  return args;
}

export function parseVerifyCommands(raw: string): string[] {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return [];
  }

  if (trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed) as unknown;
    return z
      .array(z.string().trim().min(1))
      .parse(parsed);
  }

  const commands: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;

    if (quote !== null) {
      if (ch === "\\" && quote === '"' && i + 1 < trimmed.length) {
        current += ch + trimmed[i + 1]!;
        i++;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      current += ch;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }

    if (ch === "&" && trimmed[i + 1] === "&") {
      const segment = current.trim();
      if (segment.length > 0) {
        commands.push(segment);
      }
      current = "";
      i++;
      continue;
    }

    current += ch;
  }

  if (quote !== null) {
    throw new Error(`Unterminated quote in VERIFY_COMMANDS: ${raw}`);
  }

  const tail = current.trim();
  if (tail.length > 0) {
    commands.push(tail);
  }

  return commands;
}

const optionalTrimmedString = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = value?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : undefined;
  });

const booleanString = (defaultValue: boolean) =>
  z
    .string()
    .optional()
    .transform((value) => {
      const normalized = value?.trim().toLowerCase();
      if (!normalized) return defaultValue;
      if (normalized === "true" || normalized === "1" || normalized === "yes") {
        return true;
      }
      if (normalized === "false" || normalized === "0" || normalized === "no") {
        return false;
      }
      throw new Error(`Invalid boolean env value: "${value}"`);
    });

const positiveIntString = (defaultValue: number) =>
  z
    .string()
    .optional()
    .transform((value) => {
      const trimmed = value?.trim();
      if (!trimmed) return defaultValue;
      const parsed = Number(trimmed);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new Error(`Expected positive integer, got "${value}"`);
      }
      return parsed;
    });

const RawEnvSchema = z.object({
  AGY_MODE: optionalTrimmedString.pipe(AdapterModeSchema.default("cli")),
  CODEX_MODE: optionalTrimmedString.pipe(AdapterModeSchema.default("cli")),
  WORKER_RUNTIME: optionalTrimmedString.pipe(
    WorkerRuntimeSchema.default("codex")
  ),
  REVIEWER_RUNTIME: optionalTrimmedString.pipe(
    ReviewerRuntimeSchema.default("agy")
  ),
  AGY_BIN: optionalTrimmedString.transform((v) => v ?? "agy"),
  CODEX_BIN: optionalTrimmedString.transform((v) => v ?? "codex"),
  CLAUDE_BIN: optionalTrimmedString.transform((v) => v ?? "claude"),
  AGY_MODEL: optionalTrimmedString,
  AGY_EFFORT: optionalTrimmedString,
  CODEX_MODEL: optionalTrimmedString,
  CODEX_EFFORT: optionalTrimmedString,
  CLAUDE_MODEL: optionalTrimmedString,
  CLAUDE_EFFORT: optionalTrimmedString,
  CODEX_SANDBOX: optionalTrimmedString.pipe(
    CodexSandboxSchema.default("workspace-write")
  ),
  CODEX_APPROVE_FOR_ME: booleanString(false),
  AGY_EXTRA_ARGS: optionalTrimmedString.transform((v) =>
    v ? splitArgsString(v) : []
  ),
  CODEX_EXTRA_ARGS: optionalTrimmedString.transform((v) =>
    v ? splitArgsString(v) : []
  ),
  CLAUDE_EXTRA_ARGS: optionalTrimmedString.transform((v) =>
    v ? splitArgsString(v) : []
  ),
  AGENT_TIMEOUT_MS: positiveIntString(180_000),
  STUDIO_BUDGET:optionalTrimmedString.transform(raw=>raw?BudgetSchema.parse(JSON.parse(raw)):undefined),
  STUDIO_MODEL_TIERS:optionalTrimmedString.transform(raw=>raw?TierTableSchema.parse(JSON.parse(raw)):undefined),
  STUDIO_RETENTION_DAYS:positiveIntString(30),
  STUDIO_CLARIFICATION_MODE:Mode.default("off"),
  STUDIO_CLARIFICATION_MAX_ROUNDS:z.coerce.number().int().min(1).max(64).default(8),
  STUDIO_RULES: optionalTrimmedString.transform(raw=>raw?RulePolicies.parse(JSON.parse(raw)):undefined),
  STUDIO_EPIC_CHECK: optionalTrimmedString,
  STUDIO_FINAL_REVIEW: booleanString(false),
  STUDIO_NPM_CI: booleanString(false),
  STUDIO_WORKTREES: optionalTrimmedString,
  STUDIO_GATES: optionalTrimmedString.transform(raw=>raw ? GatesSchema.parse(JSON.parse(raw)) : undefined),
  VERIFY_COMMANDS: optionalTrimmedString.transform((v) =>
    parseVerifyCommands(v ?? "")
  ),
  VERIFY_TIMEOUT_MS: positiveIntString(120_000),
  MAX_ITERATIONS: positiveIntString(3),
  MAX_HISTORY_ENTRIES: positiveIntString(20),
  MAX_DIFF_CHARS: positiveIntString(24_000),
  MAX_ERROR_TAIL_CHARS: positiveIntString(8_000),
  CHECKPOINTER_PROVIDER: optionalTrimmedString.pipe(
    CheckpointerProviderSchema.default("memory")
  ),
  CHECKPOINTER_CONNECTION_STRING: optionalTrimmedString,
  LOG_FORMAT: optionalTrimmedString.pipe(LogFormatSchema.default("pretty")),
});

export interface EnvConfig {
  clarificationMode?:z.infer<typeof Mode>;
  clarificationMaxRounds?:number;
  agyMode: AdapterMode;
  codexMode: AdapterMode;
  workerRuntime: WorkerRuntime;
  reviewerRuntime: ReviewerRuntime;
  agyBin: string;
  codexBin: string;
  claudeBin: string;
  agyModel?: string;
  agyEffort?: string;
  codexModel?: string;
  codexEffort?: string;
  claudeModel?: string;
  claudeEffort?: string;
  codexSandbox: CodexSandboxMode;
  codexApproveForMe: boolean;
  agyExtraArgs: string[];
  codexExtraArgs: string[];
  claudeExtraArgs: string[];
  agentTimeoutMs: number;
  budget?:z.infer<typeof BudgetSchema>;
  modelTiers?:TierTable;
  retentionDays?:number;
  rulePolicies?:RulesOptions["policies"];
  epicCheck?:string;
  finalReview?:boolean;
  installDependencies?:boolean;
  worktreeHome?: string;
  gates?: Gates;
  verifyCommands: string[];
  verifyTimeoutMs: number;
  maxIterations: number;
  maxHistoryEntries: number;
  maxDiffChars: number;
  maxErrorTailChars: number;
  checkpointerProvider: CheckpointerProvider;
  checkpointerConnectionString?: string;
  logFormat: LogFormat;
}

export function loadEnvConfig(env: NodeJS.ProcessEnv = process.env): EnvConfig {
  const parsed = RawEnvSchema.parse(env);
  if(parsed.STUDIO_FINAL_REVIEW&&(!parsed.STUDIO_WORKTREES||!parsed.STUDIO_GATES))
    throw Error("STUDIO_FINAL_REVIEW requires STUDIO_WORKTREES and STUDIO_GATES");
  return {
    agyMode: parsed.AGY_MODE,
    clarificationMode:parsed.STUDIO_CLARIFICATION_MODE,
    clarificationMaxRounds:parsed.STUDIO_CLARIFICATION_MAX_ROUNDS,
    codexMode: parsed.CODEX_MODE,
    workerRuntime: parsed.WORKER_RUNTIME,
    reviewerRuntime: parsed.REVIEWER_RUNTIME,
    agyBin: parsed.AGY_BIN,
    codexBin: parsed.CODEX_BIN,
    claudeBin: parsed.CLAUDE_BIN,
    agyModel: parsed.AGY_MODEL,
    agyEffort: parsed.AGY_EFFORT,
    codexModel: parsed.CODEX_MODEL,
    codexEffort: parsed.CODEX_EFFORT,
    claudeModel: parsed.CLAUDE_MODEL,
    claudeEffort: parsed.CLAUDE_EFFORT,
    codexSandbox: parsed.CODEX_SANDBOX,
    codexApproveForMe: parsed.CODEX_APPROVE_FOR_ME,
    agyExtraArgs: parsed.AGY_EXTRA_ARGS,
    codexExtraArgs: parsed.CODEX_EXTRA_ARGS,
    claudeExtraArgs: parsed.CLAUDE_EXTRA_ARGS,
    agentTimeoutMs: parsed.AGENT_TIMEOUT_MS,
    budget:parsed.STUDIO_BUDGET,
    modelTiers:parsed.STUDIO_MODEL_TIERS,
    retentionDays:parsed.STUDIO_RETENTION_DAYS,
    rulePolicies:parsed.STUDIO_RULES,
    epicCheck:parsed.STUDIO_EPIC_CHECK,
    finalReview:parsed.STUDIO_FINAL_REVIEW,
    installDependencies:parsed.STUDIO_NPM_CI,
    worktreeHome:parsed.STUDIO_WORKTREES,
    gates: parsed.STUDIO_GATES,
    verifyCommands: parsed.VERIFY_COMMANDS,
    verifyTimeoutMs: parsed.VERIFY_TIMEOUT_MS,
    maxIterations: parsed.MAX_ITERATIONS,
    maxHistoryEntries: parsed.MAX_HISTORY_ENTRIES,
    maxDiffChars: parsed.MAX_DIFF_CHARS,
    maxErrorTailChars: parsed.MAX_ERROR_TAIL_CHARS,
    checkpointerProvider: parsed.CHECKPOINTER_PROVIDER,
    checkpointerConnectionString: parsed.CHECKPOINTER_CONNECTION_STRING,
    logFormat: parsed.LOG_FORMAT,
  };
}
