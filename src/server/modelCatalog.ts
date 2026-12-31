import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { runSubprocess } from "../adapters/subprocess.js";
import type { SubprocessRunnerFn } from "../adapters/types.js";
import type { EnvConfig } from "../config/env.js";
import {
  TASK_TIERS,
  TaskTierSchema,
  mergeTierTables,
  type ResolvedTierTable,
  type TaskTier,
  type TierTable,
} from "../config/modelTiers.js";

export {
  TASK_TIERS,
  TaskTierSchema,
  type ResolvedTierTable,
  type TaskTier,
  type TierTable,
};

export const EFFORT_LEVELS = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export type EffortLevel = (typeof EFFORT_LEVELS)[number];

export const EffortLevelSchema = z.enum(EFFORT_LEVELS);

const optionalTrimmedModel = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = value?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : undefined;
  });

const optionalEffort = z
  .union([EffortLevelSchema, z.literal("")])
  .optional()
  .transform((value) => (value && value.length > 0 ? value : undefined));

export const AgentRuntimeConfigSchema = z.object({
  model: optionalTrimmedModel,
  effort: optionalEffort,
});

export type AgentRuntimeConfig = z.infer<typeof AgentRuntimeConfigSchema>;

export const RunAgentConfigsSchema = z.object({
  agyPlanner: AgentRuntimeConfigSchema.optional(),
  codexWorker: AgentRuntimeConfigSchema.optional(),
  agyReviewer: AgentRuntimeConfigSchema.optional(),
});

export type RunAgentConfigs = z.infer<typeof RunAgentConfigsSchema>;

export interface ModelOption {
  id: string;
  label: string;
}

export interface AgentCatalogSection {
  source: "cli" | "config" | "fallback";
  defaultModel: string | null;
  defaultEffort: string | null;
  models: ModelOption[];
  efforts: readonly EffortLevel[];
}

export interface ModelCatalogResponse {
  fetchedAt: string;
  agy: AgentCatalogSection;
  codex: AgentCatalogSection;
  claude: AgentCatalogSection;
  workerRuntime: EnvConfig["workerRuntime"];
  reviewerRuntime: EnvConfig["reviewerRuntime"];
  tiers: ResolvedTierTable;
}

const FALLBACK_AGY_MODELS: ModelOption[] = [
  { id: "gemini-4-neon-high", label: "Gemini Neon (High)" },
  { id: "gemini-4-neon-xhigh", label: "Gemini Neon (XHigh)" },
  { id: "gemini-4-neon-medium", label: "Gemini Neon (Medium)" },
  { id: "gemini-4-carbon-high", label: "Gemini Carbon (High)" },
  { id: "gemini-4-carbon-medium", label: "Gemini Carbon (Medium)" },
  { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" },
  { id: "claude-sonnet-5-5-high", label: "Claude Sonnet 5.5 (High)" },
];

const FALLBACK_CODEX_MODELS: ModelOption[] = [
  { id: "gpt-6.3-astra", label: "GPT-6.3 Astra" },
  { id: "gpt-5.4", label: "GPT-5.4" },
  { id: "gpt-5.3-codex", label: "GPT-5.3 Codex" },
  { id: "gpt-5.2-codex", label: "GPT-5.2 Codex" },
  { id: "gpt-5-codex", label: "GPT-5 Codex" },
  { id: "o3", label: "o3" },
];

const FALLBACK_CLAUDE_MODELS: ModelOption[] = [
  { id: "opus", label: "Claude Opus" },
  { id: "sonnet", label: "Claude Sonnet" },
  { id: "haiku", label: "Claude Haiku" },
];

export function parseAgyModelsOutput(stdout: string): ModelOption[] {
  const seen = new Set<string>();
  const models: ModelOption[] = [];

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.toLowerCase().startsWith("fetching ")) {
      continue;
    }

    const tabIdx = line.indexOf("\t");
    if (tabIdx > 0) {
      const id = line.slice(0, tabIdx).trim();
      const label = line.slice(tabIdx + 1).trim() || id;
      if (id && !seen.has(id)) {
        seen.add(id);
        models.push({ id, label });
      }
    }
  }

  return models;
}

function stripTomlInlineComment(value: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < value.length) {
        i++;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#") {
      return value.slice(0, i).trim();
    }
  }
  return value.trim();
}

function unquoteTomlString(raw: string): string | undefined {
  const cleaned = stripTomlInlineComment(raw);
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    const inner = cleaned.slice(1, -1).trim();
    return inner.length > 0 ? inner : undefined;
  }
  return cleaned.length > 0 ? cleaned : undefined;
}

export function parseCodexConfigToml(raw: string): {
  model?: string;
  effort?: string;
} {
  let model: string | undefined;
  let effort: string | undefined;

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    // Stop scanning top-level keys once any TOML [table] starts
    if (line.startsWith("[")) {
      break;
    }

    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;

    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim();

    if (key === "model") {
      model = unquoteTomlString(val);
    } else if (key === "model_reasoning_effort") {
      effort = unquoteTomlString(val);
    }
  }

  return { model, effort };
}

function mergeUniqueModels(
  primary: ModelOption[],
  extras: Array<string | undefined>
): ModelOption[] {
  const seen = new Set<string>();
  const out: ModelOption[] = [];

  for (const extra of extras) {
    const id = extra?.trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      const existing = primary.find((m) => m.id === id);
      out.push(existing ?? { id, label: id });
    }
  }

  for (const item of primary) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      out.push(item);
    }
  }

  return out;
}

export interface ModelCatalogServiceOptions {
  envConfig: EnvConfig;
  runner?: SubprocessRunnerFn;
  codexConfigPath?: string;
  cacheTtlMs?: number;
}

export interface ModelCatalogService {
  getCatalog(forceRefresh?: boolean): Promise<ModelCatalogResponse>;
}

export function createModelCatalogService(
  options: ModelCatalogServiceOptions
): ModelCatalogService {
  const runner = options.runner ?? runSubprocess;
  const cacheTtlMs = options.cacheTtlMs ?? 5 * 60_000;
  const codexConfigPath =
    options.codexConfigPath ?? path.join(os.homedir(), ".codex", "config.toml");

  let cached: { expiresAt: number; value: ModelCatalogResponse } | null = null;

  const fetchFresh = async (): Promise<ModelCatalogResponse> => {
    // 1. Discover AGY models via `agy models`
    let agyModels: ModelOption[] = [];
    let agySource: "cli" | "fallback" = "fallback";
    try {
      const res = await runner({
        command: options.envConfig.agyBin,
        args: ["models"],
        cwd: process.cwd(),
        timeoutMs: 8_000,
      });
      if (res.exitCode === 0) {
        const parsed = parseAgyModelsOutput(res.stdout);
        if (parsed.length > 0) {
          agyModels = parsed;
          agySource = "cli";
        }
      }
    } catch {
      // Fallback safely if AGY binary is missing or fails
    }

    const finalAgyModels =
      agySource === "cli"
        ? mergeUniqueModels(agyModels, [options.envConfig.agyModel])
        : mergeUniqueModels(FALLBACK_AGY_MODELS, [options.envConfig.agyModel]);

    // 2. Read Codex config defaults from ~/.codex/config.toml
    let codexFromToml: { model?: string; effort?: string } = {};
    let codexSource: "config" | "fallback" = "fallback";
    try {
      const rawToml = await readFile(codexConfigPath, "utf8");
      codexFromToml = parseCodexConfigToml(rawToml);
      if (codexFromToml.model || codexFromToml.effort) {
        codexSource = "config";
      }
    } catch {
      // Ignore missing ~/.codex/config.toml
    }

    const codexDefaultModel =
      options.envConfig.codexModel ?? codexFromToml.model ?? null;
    const codexDefaultEffort =
      options.envConfig.codexEffort ?? codexFromToml.effort ?? null;

    const finalCodexModels = mergeUniqueModels(FALLBACK_CODEX_MODELS, [
      options.envConfig.codexModel,
      codexFromToml.model,
    ]);

    return {
      fetchedAt: new Date().toISOString(),
      agy: {
        source: agySource,
        defaultModel: options.envConfig.agyModel ?? null,
        defaultEffort: options.envConfig.agyEffort ?? null,
        models: finalAgyModels,
        efforts: EFFORT_LEVELS,
      },
      codex: {
        source: codexSource,
        defaultModel: codexDefaultModel,
        defaultEffort: codexDefaultEffort,
        models: finalCodexModels,
        efforts: EFFORT_LEVELS,
      },
      claude: {
        source: "fallback",
        defaultModel: options.envConfig.claudeModel ?? null,
        defaultEffort: options.envConfig.claudeEffort ?? null,
        models: mergeUniqueModels(FALLBACK_CLAUDE_MODELS, [
          options.envConfig.claudeModel,
        ]),
        efforts: EFFORT_LEVELS,
      },
      workerRuntime: options.envConfig.workerRuntime,
      reviewerRuntime: options.envConfig.reviewerRuntime,
      tiers: mergeTierTables(options.envConfig.modelTiers, options.envConfig),
    };
  };

  return {
    async getCatalog(forceRefresh = false): Promise<ModelCatalogResponse> {
      const now = Date.now();
      if (!forceRefresh && cached && now < cached.expiresAt) {
        return cached.value;
      }
      const value = await fetchFresh();
      cached = {
        expiresAt: now + cacheTtlMs,
        value,
      };
      return value;
    },
  };
}
