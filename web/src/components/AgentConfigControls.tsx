import {
  Bot,
  Cpu,
  GitBranch,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import type {
  AgentConfigsDraft,
  AgentKey,
  AgentSettingDraft,
  EffortLevel,
  ModelCatalog,
} from "../types";

export const DEFAULT_EFFORT_OPTIONS: EffortLevel[] = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export const EMPTY_AGENT_CONFIGS: AgentConfigsDraft = {
  agyPlanner: { model: "", effort: "" },
  codexWorker: { model: "", effort: "" },
  agyReviewer: { model: "", effort: "" },
};

export const AGENT_DISPLAY_META: Record<
  AgentKey,
  {
    title: string;
    subtitle: string;
    provider: "agy" | "codex";
    cliFlagHint: string;
  }
> = {
  agyPlanner: {
    title: "AGY Planner",
    subtitle: "Architecture & PlanSchema",
    provider: "agy",
    cliFlagHint: "agy --mode plan --model --effort",
  },
  codexWorker: {
    title: "Codex Worker",
    subtitle: "Bounded code implementation",
    provider: "codex",
    cliFlagHint: "codex exec --model --effort",
  },
  agyReviewer: {
    title: "AGY Reviewer",
    subtitle: "Diff & verification audit",
    provider: "agy",
    cliFlagHint: "agy --model --effort",
  },
};

export function resolveAgentKeyFromNode(nodeId: string | null): AgentKey | null {
  if (!nodeId) return null;
  if (nodeId === "agy_planner" || nodeId === "agy_planner_model") {
    return "agyPlanner";
  }
  if (nodeId === "codex_worker" || nodeId === "codex_worker_model") {
    return "codexWorker";
  }
  if (nodeId === "agy_reviewer" || nodeId === "agy_reviewer_model") {
    return "agyReviewer";
  }
  return null;
}

export function countCustomAgentOverrides(configs: AgentConfigsDraft): number {
  let count = 0;
  for (const key of ["agyPlanner", "codexWorker", "agyReviewer"] as const) {
    if (configs[key].model.trim() || configs[key].effort) {
      count++;
    }
  }
  return count;
}

const AGY_EMBEDDED_EFFORT_RE = /^(.+)-(none|low|medium|high|xhigh|max)$/i;

export function parseAgyModelTier(
  modelId: string
): { family: string; tier: EffortLevel } | null {
  const match = AGY_EMBEDDED_EFFORT_RE.exec(modelId.trim());
  if (!match) return null;
  return {
    family: match[1]!,
    tier: match[2]!.toLowerCase() as EffortLevel,
  };
}

export function isAgyOrchestratorModel(modelId: string): boolean {
  return /^gemini-pro-orchestrator/i.test(modelId.trim());
}

export function sanitizeAgySetting(
  setting: AgentSettingDraft
): AgentSettingDraft {
  const model = setting.model.trim();
  if (!model) return setting;
  if (isAgyOrchestratorModel(model)) {
    return { model, effort: "" };
  }
  const parsed = parseAgyModelTier(model);
  if (parsed && setting.effort && setting.effort !== parsed.tier) {
    return { model, effort: parsed.tier };
  }
  return setting;
}

export function compactModelLabel(
  model: string | null | undefined,
  fallback: string
): string {
  const value = model?.trim();
  if (!value) return fallback;
  return value.length > 22 ? `${value.slice(0, 20)}...` : value;
}

interface SingleAgentConfigEditorProps {
  agentKey: AgentKey;
  value: AgentSettingDraft;
  catalog: ModelCatalog | null;
  refreshing?: boolean;
  onChange: (patch: Partial<AgentSettingDraft>) => void;
  onRefreshModels?: () => void;
  compact?: boolean;
}

export function SingleAgentConfigEditor({
  agentKey,
  value,
  catalog,
  refreshing,
  onChange,
  onRefreshModels,
  compact = false,
}: SingleAgentConfigEditorProps) {
  const meta = AGENT_DISPLAY_META[agentKey];
  const section =
    meta.provider === "agy" ? catalog?.agy ?? null : catalog?.codex ?? null;
  const models = section?.models ?? [];
  const allEfforts = section?.efforts ?? DEFAULT_EFFORT_OPTIONS;
  const isKnownModel =
    value.model === "" || models.some((m) => m.id === value.model);

  const isAgy = meta.provider === "agy";
  const isOrchestrator = isAgy && isAgyOrchestratorModel(value.model);
  const agyTier = isAgy ? parseAgyModelTier(value.model) : null;

  const siblingByEffort = new Map<EffortLevel, string>();
  if (isAgy && agyTier) {
    for (const m of models) {
      const parsed = parseAgyModelTier(m.id);
      if (parsed && parsed.family.toLowerCase() === agyTier.family.toLowerCase()) {
        siblingByEffort.set(parsed.tier, m.id);
      }
    }
  }

  const efforts: EffortLevel[] =
    isAgy && siblingByEffort.size > 0
      ? allEfforts.filter((level) => siblingByEffort.has(level))
      : allEfforts;

  const [customMode, setCustomMode] = useState(!isKnownModel);

  useEffect(() => {
    if (value.model !== "" && !models.some((m) => m.id === value.model)) {
      setCustomMode(true);
    } else if (value.model === "") {
      setCustomMode(false);
    }
  }, [value.model, models]);

  const effectiveEffortValue: EffortLevel | "" = isOrchestrator
    ? ""
    : isAgy && agyTier && value.effort && value.effort !== agyTier.tier
      ? agyTier.tier
      : value.effort;

  const defaultModelHint = section?.defaultModel
    ? `Default (${section.defaultModel})`
    : "CLI / .env default";

  const defaultEffortHint = isOrchestrator
    ? "Not supported"
    : agyTier
      ? `Model tier (${agyTier.tier})`
      : section?.defaultEffort
        ? `Default (${section.defaultEffort})`
        : "Default";

  const hasOverride = Boolean(value.model.trim() || value.effort);

  const renderIcon = () => {
    if (agentKey === "agyPlanner") {
      return <Sparkles size={14} strokeWidth={1.7} color="#DC7D56" />;
    }
    if (agentKey === "codexWorker") {
      return <Bot size={14} strokeWidth={1.7} color="#9C8AD6" />;
    }
    return <GitBranch size={14} strokeWidth={1.7} color="#59B57C" />;
  };

  return (
    <div
      className={`agent-cfg-card ${compact ? "compact" : ""}`}
      data-testid={`agent-config-${agentKey}`}
    >
      <div className="agent-cfg-head">
        <div className="agent-cfg-title-row">
          {renderIcon()}
          <div>
            <div className="agent-cfg-title">{meta.title}</div>
            {!compact ? (
              <div className="agent-cfg-sub">{meta.subtitle}</div>
            ) : null}
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          {hasOverride ? (
            <button
              type="button"
              className="logs-action"
              title={`Reset ${meta.title} to default`}
              onClick={() => {
                setCustomMode(false);
                onChange({ model: "", effort: "" });
              }}
            >
              <RotateCcw size={11} strokeWidth={1.7} />
              <span>Reset</span>
            </button>
          ) : null}
          {compact && onRefreshModels ? (
            <button
              type="button"
              className="logs-action"
              title="Refresh model list from local CLI"
              disabled={refreshing}
              onClick={onRefreshModels}
            >
              {refreshing ? (
                <Loader2 size={11} strokeWidth={1.7} className="spin-slow" />
              ) : (
                <RefreshCw size={11} strokeWidth={1.7} />
              )}
            </button>
          ) : null}
        </div>
      </div>

      <div className="agent-cfg-grid">
        <div className="field-group">
          <label className="field-label" htmlFor={`model-select-${agentKey}`}>
            Model
          </label>
          <select
            id={`model-select-${agentKey}`}
            aria-label={`${meta.title} model`}
            className="field-select"
            value={customMode ? "__custom__" : value.model}
            onChange={(e) => {
              const next = e.target.value;
              if (next === "__custom__") {
                setCustomMode(true);
              } else {
                setCustomMode(false);
                if (isAgy) {
                  if (isAgyOrchestratorModel(next)) {
                    onChange({ model: next, effort: "" });
                  } else {
                    const parsed = parseAgyModelTier(next);
                    if (parsed) {
                      onChange({ model: next, effort: parsed.tier });
                    } else {
                      onChange({ model: next });
                    }
                  }
                } else {
                  onChange({ model: next });
                }
              }
            }}
          >
            <option value="">{defaultModelHint}</option>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label === m.id ? m.id : `${m.label} (${m.id})`}
              </option>
            ))}
            <option value="__custom__">Custom model ID...</option>
          </select>
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor={`effort-select-${agentKey}`}>
            Effort
          </label>
          <select
            id={`effort-select-${agentKey}`}
            aria-label={`${meta.title} effort`}
            className="field-select"
            disabled={isOrchestrator}
            value={effectiveEffortValue}
            onChange={(e) => {
              const nextEffort = e.target.value as EffortLevel | "";
              if (isAgy && nextEffort && siblingByEffort.has(nextEffort)) {
                onChange({
                  model: siblingByEffort.get(nextEffort)!,
                  effort: nextEffort,
                });
              } else {
                onChange({ effort: nextEffort });
              }
            }}
          >
            <option value="">{defaultEffortHint}</option>
            {efforts.map((level) => (
              <option key={level} value={level}>
                {level}
              </option>
            ))}
          </select>
        </div>
      </div>

      {customMode ? (
        <div className="field-group">
          <label className="field-label" htmlFor={`custom-model-${agentKey}`}>
            Custom model ID
          </label>
          <input
            id={`custom-model-${agentKey}`}
            type="text"
            className="field-input"
            style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}
            placeholder={
              meta.provider === "agy" ? "gemini-4-neon-xhigh" : "gpt-6.3-astra"
            }
            value={value.model}
            onChange={(e) => onChange({ model: e.target.value })}
          />
        </div>
      ) : null}
    </div>
  );
}

interface AgentConfigModalProps {
  open: boolean;
  configs: AgentConfigsDraft;
  catalog: ModelCatalog | null;
  refreshing: boolean;
  onChangeAgent: (key: AgentKey, patch: Partial<AgentSettingDraft>) => void;
  onResetAll: () => void;
  onRefreshModels: () => void;
  onClose: () => void;
}

export function AgentConfigModal({
  open,
  configs,
  catalog,
  refreshing,
  onChangeAgent,
  onResetAll,
  onRefreshModels,
  onClose,
}: AgentConfigModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Agent models and reasoning effort"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card modal-agents" data-testid="agent-config-modal">
        <div className="modal-header">
          <div className="modal-title-group">
            <Cpu size={16} strokeWidth={1.6} color="#DC7D56" />
            <span className="modal-title">Agent models &amp; reasoning effort</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className="btn"
              style={{ height: 26, padding: "0 10px", fontSize: 12 }}
              disabled={refreshing}
              onClick={onRefreshModels}
            >
              {refreshing ? (
                <Loader2 size={12} strokeWidth={1.7} className="spin-slow" />
              ) : (
                <RefreshCw size={12} strokeWidth={1.7} />
              )}
              <span>Refresh CLI models</span>
            </button>
            <button
              type="button"
              className="btn btn-ghost-icon"
              aria-label="Close agent settings"
              onClick={onClose}
            >
              <X size={15} strokeWidth={1.6} />
            </button>
          </div>
        </div>

        <div className="modal-body" style={{ gap: 12 }}>
          <div className="agent-catalog-meta">
            <span>
              AGY catalog:{" "}
              <strong>
                {catalog?.agy.source === "cli"
                  ? `${catalog.agy.models.length} live models from agy CLI`
                  : "fallback presets"}
              </strong>
            </span>
            <span>·</span>
            <span>
              Codex config:{" "}
              <strong>
                {catalog?.codex.defaultModel ?? "CLI default"}
                {catalog?.codex.defaultEffort
                  ? ` (${catalog.codex.defaultEffort})`
                  : ""}
              </strong>
            </span>
          </div>

          <SingleAgentConfigEditor
            agentKey="agyPlanner"
            value={configs.agyPlanner}
            catalog={catalog}
            onChange={(patch) => onChangeAgent("agyPlanner", patch)}
          />
          <SingleAgentConfigEditor
            agentKey="codexWorker"
            value={configs.codexWorker}
            catalog={catalog}
            onChange={(patch) => onChangeAgent("codexWorker", patch)}
          />
          <SingleAgentConfigEditor
            agentKey="agyReviewer"
            value={configs.agyReviewer}
            catalog={catalog}
            onChange={(patch) => onChangeAgent("agyReviewer", patch)}
          />
        </div>

        <div className="modal-footer">
          <button type="button" className="btn" onClick={onResetAll}>
            <RotateCcw size={13} strokeWidth={1.7} />
            <span>Reset all to defaults</span>
          </button>
          <button type="button" className="btn btn-coral" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
