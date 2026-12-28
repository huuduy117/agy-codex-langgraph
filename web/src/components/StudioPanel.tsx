import {
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Cpu,
  FolderGit2,
  FolderOpen,
  Info,
  Loader2,
  Sparkles,
} from "lucide-react";
import { useEffect, useState } from "react";
import { ApiRequestError } from "../api";
import type {
  AgentConfigsDraft,
  AgentKey,
  AgentSettingDraft,
  CreateRunPayload,
  DryRunScenario,
  HealthInfo,
  HumanEscalationInterrupt,
  ModelCatalog,
  PlanApprovalInterrupt,
  RunSnapshot,
  RuntimeSettingsDraft,
  SavedWorkspace,
  StudioTab,
  WorkspaceInspection,
} from "../types";
import {
  countCustomAgentOverrides,
  resolveAgentKeyFromNode,
  SingleAgentConfigEditor,
} from "./AgentConfigControls";

interface StudioPanelProps {
  health: HealthInfo | null;
  run: RunSnapshot | null;
  studioTab: StudioTab;
  selectedNodeId: string | null;
  draftConfig: CreateRunPayload;
  activeWorkspace: SavedWorkspace;
  activeInspection: WorkspaceInspection | null;
  modelCatalog: ModelCatalog | null;
  agentConfigs: AgentConfigsDraft;
  runtimeSettings: RuntimeSettingsDraft;
  refreshingModels: boolean;
  onChangeStudioTab: (tab: StudioTab) => void;
  onChangeDraft: (patch: Partial<CreateRunPayload>) => void;
  onChangeAgentConfig: (key: AgentKey, patch: Partial<AgentSettingDraft>) => void;
  onRefreshModels: () => void;
  onOpenAgentModal: () => void;
  onOpenWorkspaceMenu: () => void;
  onOpenFolderBrowser: () => void;
  onLaunchRun: () => Promise<void>;
  onResumeRun: (payload: Record<string, unknown>) => Promise<void>;
  onCollapse: () => void;
}

const NODE_META: Record<
  string,
  { title: string; role: string; schema: string }
> = {
  trigger: {
    title: "Task trigger",
    role: "Entrypoint that initializes central WorkflowState on a new thread_id.",
    schema: "WorkflowStateAnnotation",
  },
  agy_planner: {
    title: "AGY Planner",
    role: "Inspects task + repo context and produces a strict Zod-validated implementation plan.",
    schema: "PlanSchema (steps, allowedFiles, acceptanceCriteria)",
  },
  agy_planner_model: {
    title: "AGY Adapter (Planner)",
    role: "Invokes agy.EXE --input-format stream-json --output-format stream-json --json-schema (or MockAgyAdapter).",
    schema: "SchemaEnforcer (max 2 retries)",
  },
  human_plan_gate: {
    title: "Human Plan Gate",
    role: "Pure LangGraph interrupt() node letting humans approve, edit, or reject the plan before Codex touches disk.",
    schema: "PlanGateResumeSchema",
  },
  codex_worker: {
    title: "Codex Worker",
    role: "Captures Git baseline once, edits files strictly within plan.allowedFiles, and increments iteration.",
    schema: "CodexExecutionSchema",
  },
  codex_worker_model: {
    title: "Codex Adapter (Worker)",
    role: "Invokes codex exec -s workspace-write --output-schema -o (forces -s read-only on schema retry).",
    schema: "SchemaEnforcer (read-only retry)",
  },
  verify_node: {
    title: "Verify Node",
    role: "100% deterministic (zero LLM): runs git status -z + SHA-256 guardrail, scoped git diff, and verify commands.",
    schema: "VerifyResultSchema",
  },
  agy_reviewer: {
    title: "AGY Reviewer",
    role: "Audits scoped diff and verifyResult against acceptanceCriteria; blocks hallucinated APPROVE on failed verify.",
    schema: "ReviewSchema (APPROVE | REVISE | BLOCKED)",
  },
  agy_reviewer_model: {
    title: "AGY Adapter (Reviewer)",
    role: "Invokes agy.EXE --input-format stream-json --output-format stream-json --json-schema (or MockAgyAdapter).",
    schema: "SchemaEnforcer (max 2 retries)",
  },
  human_escalation: {
    title: "Human Escalation",
    role: "Pure LangGraph interrupt() gate triggered on BLOCKED or iteration >= maxIterations.",
    schema: "EscalationResumeSchema (addAllowedFiles union)",
  },
  done: {
    title: "Done (END)",
    role: "Terminal state reached only when review.decision === APPROVE and verifyResult.passed === true.",
    schema: "status = DONE",
  },
  failed: {
    title: "Failed (END)",
    role: "Terminal state reached on human plan rejection, escalation abort, or unrecoverable node error.",
    schema: "status = FAILED",
  },
};

function PlanApprovalCard({
  payload,
  onSubmit,
}: {
  payload: PlanApprovalInterrupt;
  onSubmit: (resume: Record<string, unknown>) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [filesText, setFilesText] = useState(payload.plan.allowedFiles.join("\n"));
  const [stepsText, setStepsText] = useState(payload.plan.steps.join("\n"));
  const [criteriaText, setCriteriaText] = useState(
    payload.plan.acceptanceCriteria.join("\n")
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setFilesText(payload.plan.allowedFiles.join("\n"));
    setStepsText(payload.plan.steps.join("\n"));
    setCriteriaText(payload.plan.acceptanceCriteria.join("\n"));
    setEditing(false);
    setError(null);
  }, [payload]);

  const send = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await onSubmit(body);
    } catch (err) {
      if (err instanceof ApiRequestError && err.issues.length > 0) {
        setError(err.issues.join(" · "));
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const splitLines = (raw: string) =>
    raw
      .split(/\r?\n|,/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

  return (
    <div className="hitl-card" data-testid="hitl-plan-card">
      <div className="hitl-header">
        <span className="hitl-title">
          <CircleAlert size={15} strokeWidth={1.7} color="#DC7D56" />
          Human Plan Gate
        </span>
        <span className="tag-pill coral">interrupt()</span>
      </div>

      {!editing ? (
        <>
          <div className="field-group">
            <span className="field-label">Allowed files</span>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {payload.plan.allowedFiles.map((file) => (
                <span
                  key={file}
                  className="tag-pill"
                  style={{ fontFamily: "var(--font-mono)" }}
                >
                  {file}
                </span>
              ))}
            </div>
          </div>

          <div className="field-group">
            <span className="field-label">Implementation steps</span>
            <ol
              style={{
                margin: 0,
                paddingLeft: 18,
                color: "var(--text-secondary)",
                fontSize: 12,
                lineHeight: 1.5,
              }}
            >
              {payload.plan.steps.map((s, idx) => (
                <li key={idx}>{s}</li>
              ))}
            </ol>
          </div>

          <div className="field-group">
            <span className="field-label">Acceptance criteria</span>
            <ul
              style={{
                margin: 0,
                paddingLeft: 18,
                color: "var(--text-secondary)",
                fontSize: 12,
                lineHeight: 1.5,
              }}
            >
              {payload.plan.acceptanceCriteria.map((c, idx) => (
                <li key={idx}>{c}</li>
              ))}
            </ul>
          </div>
        </>
      ) : (
        <>
          <div className="field-group">
            <label className="field-label" htmlFor="edit-allowed-files">
              Allowed files (one relative path per line, no * or ?)
            </label>
            <textarea
              id="edit-allowed-files"
              className="field-textarea"
              value={filesText}
              onChange={(e) => setFilesText(e.target.value)}
            />
          </div>
          <div className="field-group">
            <label className="field-label" htmlFor="edit-steps">
              Steps (one per line)
            </label>
            <textarea
              id="edit-steps"
              className="field-textarea"
              value={stepsText}
              onChange={(e) => setStepsText(e.target.value)}
            />
          </div>
          <div className="field-group">
            <label className="field-label" htmlFor="edit-criteria">
              Acceptance criteria (one per line)
            </label>
            <textarea
              id="edit-criteria"
              className="field-textarea"
              value={criteriaText}
              onChange={(e) => setCriteriaText(e.target.value)}
            />
          </div>
        </>
      )}

      {error ? <div className="hitl-error">{error}</div> : null}

      <div className="hitl-actions">
        {!editing ? (
          <>
            <button
              type="button"
              className="btn btn-coral"
              disabled={busy}
              onClick={() => void send({ action: "approve" })}
            >
              Approve plan
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => setEditing(true)}
            >
              Edit plan
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() =>
                void send({ action: "reject", reason: "Rejected via UI" })
              }
            >
              Reject
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="btn btn-coral"
              disabled={busy}
              onClick={() =>
                void send({
                  action: "edit",
                  plan: {
                    steps: splitLines(stepsText),
                    allowedFiles: splitLines(filesText),
                    acceptanceCriteria: splitLines(criteriaText),
                  },
                })
              }
            >
              Save edits &amp; continue
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setError(null);
              }}
            >
              Cancel
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function EscalationCard({
  payload,
  onSubmit,
}: {
  payload: HumanEscalationInterrupt;
  onSubmit: (resume: Record<string, unknown>) => Promise<void>;
}) {
  const [instructions, setInstructions] = useState("");
  const [extraIterations, setExtraIterations] = useState(1);
  const [addFiles, setAddFiles] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await onSubmit(body);
    } catch (err) {
      if (err instanceof ApiRequestError && err.issues.length > 0) {
        setError(err.issues.join(" · "));
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleContinue = () => {
    const parsedAddFiles = addFiles
      .split(/\r?\n|,/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    void send({
      action: "continue",
      instructions,
      extraIterations,
      ...(parsedAddFiles.length > 0 ? { addAllowedFiles: parsedAddFiles } : {}),
    });
  };

  return (
    <div className="hitl-card" data-testid="hitl-escalation-card">
      <div className="hitl-header">
        <span className="hitl-title">
          <CircleAlert size={15} strokeWidth={1.7} color="#DC7D56" />
          Human Escalation
        </span>
        <span className="tag-pill coral tabular">
          iter {payload.iteration}/{payload.maxIterations}
        </span>
      </div>

      <div style={{ color: "var(--text-secondary)", fontSize: 12 }}>
        {payload.reason}
      </div>

      {payload.review && payload.review.issues.length > 0 ? (
        <ul
          style={{
            margin: 0,
            paddingLeft: 18,
            color: "#e4958c",
            fontSize: 12,
            lineHeight: 1.45,
          }}
        >
          {payload.review.issues.map((issue, idx) => (
            <li key={idx}>{issue}</li>
          ))}
        </ul>
      ) : null}

      <div className="field-group">
        <label className="field-label" htmlFor="escalation-instructions">
          Guidance for next Codex iteration
        </label>
        <textarea
          id="escalation-instructions"
          className="field-textarea"
          placeholder="Explain how Codex should resolve the blocking issue"
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
        />
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "110px 1fr", gap: 8 }}>
        <div className="field-group">
          <label className="field-label" htmlFor="escalation-extra-iter">
            Extra iterations
          </label>
          <input
            id="escalation-extra-iter"
            type="number"
            min={1}
            max={5}
            className="field-input tabular"
            value={extraIterations}
            onChange={(e) =>
              setExtraIterations(Math.max(1, Number(e.target.value) || 1))
            }
          />
        </div>
        <div className="field-group">
          <label className="field-label" htmlFor="escalation-add-files">
            Append allowedFiles (optional)
          </label>
          <input
            id="escalation-add-files"
            type="text"
            className="field-input"
            placeholder="src/helper.ts, tests/helper.test.ts"
            value={addFiles}
            onChange={(e) => setAddFiles(e.target.value)}
          />
        </div>
      </div>

      {error ? <div className="hitl-error">{error}</div> : null}

      <div className="hitl-actions">
        <button
          type="button"
          className="btn btn-coral"
          disabled={busy}
          onClick={handleContinue}
        >
          Continue workflow
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() =>
            void send({ action: "abort", reason: "Aborted via UI" })
          }
        >
          Abort (FAILED)
        </button>
      </div>
    </div>
  );
}

export function StudioPanel({
  health,
  run,
  studioTab,
  selectedNodeId,
  draftConfig,
  activeWorkspace,
  activeInspection,
  modelCatalog,
  agentConfigs,
  runtimeSettings,
  refreshingModels,
  onChangeStudioTab,
  onChangeDraft,
  onChangeAgentConfig,
  onRefreshModels,
  onOpenAgentModal,
  onOpenWorkspaceMenu,
  onOpenFolderBrowser,
  onLaunchRun,
  onResumeRun,
  onCollapse,
}: StudioPanelProps) {
  const [traceOpen, setTraceOpen] = useState(true);
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);

  const inspectId = selectedNodeId ?? run?.activeNode ?? "agy_planner";
  const inspectAgentKey = resolveAgentKeyFromNode(inspectId);
  const customAgentCount = countCustomAgentOverrides(
    agentConfigs,
    runtimeSettings
  );

  const handleSubmit = async () => {
    if (!draftConfig.task.trim()) {
      setLaunchError("Enter a task description before starting the workflow.");
      return;
    }
    setLaunching(true);
    setLaunchError(null);
    try {
      await onLaunchRun();
    } catch (err) {
      setLaunchError(err instanceof Error ? err.message : String(err));
    } finally {
      setLaunching(false);
    }
  };

  const meta = NODE_META[inspectId] ?? {
    title: inspectId,
    role: "Workflow graph node.",
    schema: "WorkflowState",
  };

  const inspectPayload = (() => {
    if (!run) return null;
    if (inspectId.startsWith("agy_planner") || inspectId === "human_plan_gate") {
      return run.state.plan ?? null;
    }
    if (inspectId.startsWith("codex_worker")) {
      return {
        codexResult: run.state.codexResult ?? null,
        iteration: run.state.iteration ?? 0,
        baselineDirtyEntries: Object.keys(
          run.state.workspaceBaseline?.entries ?? {}
        ).length,
      };
    }
    if (inspectId === "verify_node") {
      return run.state.verifyResult ?? null;
    }
    if (inspectId.startsWith("agy_reviewer") || inspectId === "human_escalation") {
      return run.state.review ?? null;
    }
    return {
      status: run.state.status ?? run.runStatus,
      iteration: run.state.iteration ?? 0,
      maxIterations: run.state.maxIterations ?? run.maxIterations,
    };
  })();

  const nodeLogs = (run?.logs ?? []).filter((l) =>
    inspectId.startsWith(l.node)
  );

  return (
    <aside className="studio-panel" aria-label="Workflow Studio">
      <div className="studio-header">
        <div className="studio-brand">
          <Sparkles size={15} strokeWidth={1.8} color="#DC7D56" />
          <span className="studio-brand-title">Workflow Studio</span>
          <span className="studio-beta-tag">LangGraph</span>
        </div>

        <div className="studio-header-right">
          <div className="mode-toggle" role="tablist" aria-label="Studio panel view">
            <button
              type="button"
              role="tab"
              aria-selected={studioTab === "inspect"}
              className={`mode-toggle-btn ${studioTab === "inspect" ? "active" : ""}`}
              onClick={() => onChangeStudioTab("inspect")}
            >
              Inspect
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={studioTab === "run"}
              className={`mode-toggle-btn ${studioTab === "run" ? "active" : ""}`}
              onClick={() => onChangeStudioTab("run")}
            >
              Run
            </button>
          </div>
          <button
            type="button"
            className="btn btn-ghost-icon"
            title="Collapse panel"
            aria-label="Collapse panel"
            onClick={onCollapse}
          >
            <ArrowRight size={15} strokeWidth={1.6} />
          </button>
        </div>
      </div>

      <div className="studio-thread">
        {studioTab === "run" ? (
          <>
            {run ? (
              <>
                <div className="prompt-bubble">
                  <div>{run.task}</div>
                  <div className="prompt-meta tabular">
                    <span>{run.dryRun ? `dry-run (${run.dryRunScenario})` : "real CLI"}</span>
                    <span>·</span>
                    <span>max {run.state.maxIterations ?? run.maxIterations} iter</span>
                    <span>·</span>
                    <span>{run.autoApprovePlan ? "auto-approve" : "HITL plan gate"}</span>
                  </div>
                </div>

                <div className="trace-block">
                  <button
                    type="button"
                    className="trace-toggle"
                    onClick={() => setTraceOpen((v) => !v)}
                  >
                    <span>
                      {run.runStatus === "running"
                        ? "Executing flow..."
                        : run.runStatus === "paused"
                          ? "Awaiting human decision"
                          : `Execution trace (${run.logs.length} steps)`}
                    </span>
                    {traceOpen ? (
                      <ChevronDown size={14} strokeWidth={1.7} />
                    ) : (
                      <ChevronRight size={14} strokeWidth={1.7} />
                    )}
                  </button>

                  {traceOpen ? (
                    <div className="trace-list">
                      {run.logs.map((step, idx) => (
                        <div
                          key={`${step.node}-${step.timestamp}-${idx}`}
                          className="trace-item"
                        >
                          <CheckCircle2
                            size={14}
                            strokeWidth={1.6}
                            className={`trace-item-icon ${
                              step.decision === "PAUSED_AT_INTERRUPT"
                                ? "active"
                                : step.status === "FAILED"
                                  ? "failed"
                                  : "done"
                            }`}
                          />
                          <span>
                            <strong style={{ color: "var(--text-primary)", fontWeight: 500 }}>
                              {step.node}
                            </strong>{" "}
                            — {step.summary}
                          </span>
                          <span className="trace-item-dur tabular">
                            {step.durationMs}ms
                          </span>
                        </div>
                      ))}

                      {run.runStatus === "running" && run.activeNode ? (
                        <div className="trace-item">
                          <Loader2
                            size={14}
                            strokeWidth={1.7}
                            className="trace-item-icon active spin-slow"
                          />
                          <span style={{ color: "var(--text-primary)" }}>
                            Running {run.activeNode}...
                          </span>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {run.runStatus === "paused" &&
                run.pendingInterrupt?.type === "plan_approval" ? (
                  <PlanApprovalCard
                    payload={run.pendingInterrupt}
                    onSubmit={onResumeRun}
                  />
                ) : null}

                {run.runStatus === "paused" &&
                run.pendingInterrupt?.type === "human_escalation" ? (
                  <EscalationCard
                    payload={run.pendingInterrupt}
                    onSubmit={onResumeRun}
                  />
                ) : null}

                {run.errorMessage ? (
                  <div className="hitl-error">{run.errorMessage}</div>
                ) : null}

                {run.runStatus === "done" ? (
                  <div
                    className="inspect-section"
                    style={{ borderColor: "rgba(89, 181, 124, 0.35)" }}
                  >
                    <div className="inspect-kv">
                      <span className="inspect-k">Final status</span>
                      <span className="status-chip done">DONE</span>
                    </div>
                    <div className="inspect-kv tabular">
                      <span className="inspect-k">Iterations used</span>
                      <span className="inspect-v">
                        {run.state.iteration ?? 0}/{run.state.maxIterations ?? run.maxIterations}
                      </span>
                    </div>
                    {run.state.review?.instructions ? (
                      <div style={{ color: "var(--text-secondary)", fontSize: 12 }}>
                        {run.state.review.instructions}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </>
            ) : (
              <div className="inspect-section">
                <div style={{ color: "var(--text-primary)", fontWeight: 500 }}>
                  Ready to orchestrate AGY + Codex
                </div>
                <div style={{ color: "var(--text-muted)", fontSize: 12.5 }}>
                  Describe a task below and launch a run. Start in Dry-run mode to test
                  APPROVE, REVISE, or interactive interrupt() gates without spending tokens,
                  or switch to Real CLI to run agy.EXE + codex.exe against a local Git repo.
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="inspect-section">
              <div className="inspect-kv">
                <span style={{ color: "var(--text-primary)", fontWeight: 500 }}>
                  {meta.title}
                </span>
                <span className="tag-pill" style={{ fontFamily: "var(--font-mono)" }}>
                  {inspectId}
                </span>
              </div>
              <div style={{ color: "var(--text-secondary)", fontSize: 12.5 }}>
                {meta.role}
              </div>
              <div className="inspect-kv">
                <span className="inspect-k">Contract</span>
                <span className="inspect-v" style={{ fontFamily: "var(--font-mono)", fontSize: 11.5 }}>
                  {meta.schema}
                </span>
              </div>
            </div>

            {inspectAgentKey ? (
              <SingleAgentConfigEditor
                agentKey={inspectAgentKey}
                value={agentConfigs[inspectAgentKey]}
                catalog={modelCatalog}
                refreshing={refreshingModels}
                onChange={(patch) => onChangeAgentConfig(inspectAgentKey, patch)}
                onRefreshModels={onRefreshModels}
                compact
              />
            ) : null}

            <div className="inspect-section">
              <span className="field-label">Live state slice</span>
              <pre className="code-block">
                {inspectPayload
                  ? JSON.stringify(inspectPayload, null, 2)
                  : "No live state captured for this node yet."}
              </pre>
            </div>

            <div className="inspect-section">
              <span className="field-label">
                Node log history ({nodeLogs.length})
              </span>
              {nodeLogs.length === 0 ? (
                <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
                  This node has not logged an execution step yet.
                </div>
              ) : (
                <div className="trace-list">
                  {nodeLogs.map((l, idx) => (
                    <div key={idx} className="trace-item">
                      <span className="tabular" style={{ color: "var(--text-faint)" }}>
                        #{l.iteration}
                      </span>
                      <span>{l.summary}</span>
                      <span className="trace-item-dur tabular">{l.durationMs}ms</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Bottom Composer Dock */}
      <div className="composer-dock">
        <div className="composer-options">
          <select
            aria-label="Execution mode"
            className="mini-pill-select"
            value={draftConfig.dryRun ? "dry-run" : "cli"}
            onChange={(e) =>
              onChangeDraft({ dryRun: e.target.value === "dry-run" })
            }
          >
            <option value="dry-run">Dry-run (Mock)</option>
            <option value="cli">Real CLI (agy + codex)</option>
          </select>

          {draftConfig.dryRun ? (
            <select
              aria-label="Dry-run scenario"
              className="mini-pill-select"
              value={draftConfig.dryRunScenario}
              onChange={(e) =>
                onChangeDraft({
                  dryRunScenario: e.target.value as DryRunScenario,
                })
              }
            >
              <option value="approve">Scenario: approve</option>
              <option value="revise">Scenario: revise</option>
              <option value="escalate">Scenario: escalate</option>
            </select>
          ) : null}

          <select
            aria-label="Max iterations"
            className="mini-pill-select tabular"
            value={draftConfig.maxIterations}
            onChange={(e) =>
              onChangeDraft({ maxIterations: Number(e.target.value) })
            }
          >
            <option value={1}>Max 1 iter</option>
            <option value={2}>Max 2 iter</option>
            <option value={3}>Max 3 iter</option>
            <option value={5}>Max 5 iter</option>
          </select>

          <button
            type="button"
            className={`mini-pill-btn ${customAgentCount > 0 ? "active" : ""}`}
            data-testid="open-agent-models-btn"
            title="Configure per-agent model and reasoning effort"
            onClick={onOpenAgentModal}
          >
            <Cpu size={12} strokeWidth={1.7} />
            <span>
              Models{customAgentCount > 0 ? ` · ${customAgentCount}` : ""}
            </span>
          </button>

          <label className="mini-checkbox">
            <input
              type="checkbox"
              checked={draftConfig.autoApprovePlan}
              onChange={(e) =>
                onChangeDraft({ autoApprovePlan: e.target.checked })
              }
            />
            <span>Auto-approve plan</span>
          </label>
        </div>

        <div className="composer-ws-strip">
          <button
            type="button"
            className="composer-ws-main"
            data-testid="composer-ws-trigger"
            title={`${activeWorkspace.path || health?.defaults.repoPath || ""} — Click to switch workspace`}
            onClick={onOpenWorkspaceMenu}
          >
            <FolderGit2 size={12} strokeWidth={1.7} color="#DC7D56" />
            <span className="composer-ws-path">
              {activeWorkspace.path || health?.defaults.repoPath || "Select workspace"}
            </span>
            {activeInspection?.isGitRepo && activeInspection.branch ? (
              <span className="tag-pill" style={{ height: 18, fontSize: 10.5 }}>
                {activeInspection.branch}
              </span>
            ) : !draftConfig.dryRun && activeInspection && !activeInspection.isGitRepo ? (
              <span className="tag-pill coral" style={{ height: 18, fontSize: 10.5 }}>
                non-git
              </span>
            ) : null}
          </button>
          <button
            type="button"
            className="composer-ws-browse"
            data-testid="composer-browse-workspace-btn"
            title="Browse and select a local workspace folder"
            onClick={onOpenFolderBrowser}
          >
            <FolderOpen size={12} strokeWidth={1.7} />
            <span>Browse</span>
          </button>
        </div>

        {launchError ? <div className="hitl-error">{launchError}</div> : null}

        <div className="composer-box">
          <textarea
            aria-label="Workflow task prompt"
            className="composer-textarea"
            placeholder="Describe what AGY should plan and Codex should build..."
            value={draftConfig.task}
            onChange={(e) => onChangeDraft({ task: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
          />
          <button
            type="button"
            className="composer-submit"
            disabled={launching || run?.runStatus === "running"}
            title="Launch workflow run"
            aria-label="Launch workflow run"
            onClick={() => void handleSubmit()}
          >
            <ArrowUp size={16} strokeWidth={2.2} />
          </button>
        </div>

        <div className="composer-footer tabular">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
            <strong>
              {run?.state.iteration ?? 0}/{run?.state.maxIterations ?? draftConfig.maxIterations}
            </strong>
            <span>iterations used</span>
            <Info size={12} strokeWidth={1.6} />
          </span>
          <span>
            MemorySaver · {health?.host ?? "127.0.0.1"}
          </span>
        </div>
      </div>
    </aside>
  );
}
