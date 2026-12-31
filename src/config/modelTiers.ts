import { z } from "zod";
import type { EnvConfig } from "./env.js";
import type { PerAgentOverrides } from "../adapters/types.js";

export const TASK_TIERS = [
  "mechanical",
  "normal",
  "hard",
  "critical",
] as const;

export const TaskTierSchema = z.enum(TASK_TIERS);
export type TaskTier = z.infer<typeof TaskTierSchema>;

const TierEffortSchema = z.enum([
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

const optionalTrimmed = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = value?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : undefined;
  });

const optionalEffort = z
  .union([TierEffortSchema, z.literal("")])
  .optional()
  .transform((value) => (value && value.length > 0 ? value : undefined));

const TierAgentOverrideSchema = z
  .object({
    model: optionalTrimmed,
    effort: optionalEffort,
  })
  .strict();

const TierPresetSchema = z
  .object({
    agyPlanner: TierAgentOverrideSchema.optional(),
    codexWorker: TierAgentOverrideSchema.optional(),
    agyReviewer: TierAgentOverrideSchema.optional(),
  })
  .strict();

export const TierTableSchema = z
  .object({
    mechanical: TierPresetSchema.optional(),
    normal: TierPresetSchema.optional(),
    hard: TierPresetSchema.optional(),
    critical: TierPresetSchema.optional(),
  })
  .strict();

export type TierTable = z.infer<typeof TierTableSchema>;
export type ResolvedTierTable = Record<TaskTier, PerAgentOverrides>;

export const DEFAULT_MODEL_TIERS: ResolvedTierTable = {
  mechanical: {
    agyPlanner: { model: "gemini-4-carbon-medium", effort: "medium" },
    codexWorker: { model: "gpt-5.2-codex", effort: "low" },
    agyReviewer: { model: "gemini-4-carbon-medium", effort: "medium" },
  },
  normal: {
    agyPlanner: { model: "gemini-4-neon-medium", effort: "medium" },
    codexWorker: { model: "gpt-5.4", effort: "medium" },
    agyReviewer: { model: "gemini-4-neon-medium", effort: "medium" },
  },
  hard: {
    agyPlanner: { model: "gemini-4-neon-high", effort: "high" },
    codexWorker: { model: "gpt-5.4", effort: "xhigh" },
    agyReviewer: { model: "gemini-4-neon-high", effort: "high" },
  },
  critical: {
    agyPlanner: { model: "gemini-4-neon-xhigh", effort: "xhigh" },
    codexWorker: { model: "gpt-6.3-astra", effort: "max" },
    agyReviewer: { model: "gemini-4-neon-xhigh", effort: "xhigh" },
  },
};

function mergeRole(
  base?: { model?: string; effort?: string },
  override?: { model?: string; effort?: string }
): { model?: string; effort?: string } | undefined {
  const model = override?.model ?? base?.model;
  const effort = override?.effort ?? base?.effort;
  if (model === undefined && effort === undefined) {
    return undefined;
  }
  const merged: { model?: string; effort?: string } = {};
  if (model !== undefined) merged.model = model;
  if (effort !== undefined) merged.effort = effort;
  return merged;
}

function mergeOverrides(
  base?: PerAgentOverrides,
  override?: PerAgentOverrides
): PerAgentOverrides {
  const merged: PerAgentOverrides = {};
  const agyPlanner = mergeRole(base?.agyPlanner, override?.agyPlanner);
  const codexWorker = mergeRole(base?.codexWorker, override?.codexWorker);
  const agyReviewer = mergeRole(base?.agyReviewer, override?.agyReviewer);
  if (agyPlanner) merged.agyPlanner = agyPlanner;
  if (codexWorker) merged.codexWorker = codexWorker;
  if (agyReviewer) merged.agyReviewer = agyReviewer;
  return merged;
}

type Runtimes = Pick<EnvConfig, "workerRuntime" | "reviewerRuntime">;

export function mergeTierTables(custom?: TierTable, runtimes?: Runtimes): ResolvedTierTable {
  const table = {} as ResolvedTierTable;
  for (const tier of TASK_TIERS) {
    const preset = mergeOverrides(DEFAULT_MODEL_TIERS[tier], custom?.[tier]);
    // The built-in tiers only define AGY and Codex models.
    if (runtimes?.reviewerRuntime === "codex") preset.agyReviewer = preset.codexWorker;
    if (runtimes?.reviewerRuntime === "claude") delete preset.agyReviewer;
    if (runtimes?.workerRuntime === "claude") delete preset.codexWorker;
    table[tier] = preset;
  }
  return table;
}

export function resolveTierAgentConfigs(
  tier: TaskTier | undefined,
  explicit?: PerAgentOverrides,
  customTable?: TierTable,
  runtimes?: Runtimes
): PerAgentOverrides {
  if (!tier) {
    return explicit ?? {};
  }
  const table = mergeTierTables(customTable, runtimes);
  return mergeOverrides(table[tier], explicit);
}
