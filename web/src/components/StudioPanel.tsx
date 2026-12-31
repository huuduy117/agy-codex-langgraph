import { EvidenceList } from "./RunsAndChecksViews";
import type { Evidence } from "../types";
import { createPortal } from "react-dom";
import {
  ArrowRight,
  Maximize2,
  Minimize2,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Cpu,
  FolderGit2,
  FolderOpen,
  XCircle,
  Loader2,
  RotateCw,
  Sparkles,
} from "lucide-react";
import { useId, useState } from "react";
import {CiCard,InterviewCard,Specification,type Draft} from "./InterviewCard";
import { removeTaskTree, ApiRequestError, inspectRecovery, confirmRecovery, type RecoveryPreview } from "../api";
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
  composer: HTMLDivElement;
  onStopRun: () => Promise<void>;
  onNewTask: () => void;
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
  onParkRun?: () => Promise<void>;
  details: boolean;
  onToggleDetails: () => void;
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

function TaskTreeInfo({run}:{run:RunSnapshot}){
 const tree=run.worktree!;
 const [message,setMessage]=useState("");
 async function remove(){
   if(!window.confirm("Remove this clean worktree only? The branch will be retained. "+tree.dir))return;
   try{await removeTaskTree(run.threadId);setMessage("");}catch(e){setMessage(String(e))}
 }
 return <details className="inspect-section" data-testid="task-tree">
   <summary>Worktree · {tree.branch} {tree.removed?"(removed)":""}</summary>
   <p>{tree.cwd}</p>
   <p>From {tree.target} · {tree.base.slice(0,12)} · {tree.bytes===undefined?"Preparing":tree.bytes.toLocaleString()+" bytes at checkout"}</p>
   {!tree.removed && ["done","stopped","failed"].includes(run.runStatus) && <button className="btn" onClick={remove}>Remove clean worktree</button>}
   {message && <div role="alert">{message}</div>}
 </details>
}

function FinalCard({run,submit}:{run:RunSnapshot;submit:StudioPanelProps["onResumeRun"]}){
  const c=run.state.integration!;
  const [note,setNote]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  async function send(action:string){
    setBusy(true);
    try{await submit({action,version:c.version,note});}
    catch(err){setError(String(err));}
    finally{setBusy(false);}
  }
  return <div className="hitl-card" data-testid="final-card">
    <strong>Final approval · {c.target}</strong>
    <div className="decision-body">
      <p>Local fast-forward · {c.base.slice(0,10)} → {c.sha.slice(0,10)}</p>
      {c.block && <div className="hitl-error" role="alert">{c.block}</div>}
      {c.diff && <pre className="code-block">{c.diff}</pre>}
      {c.checks?.evidence && <EvidenceList data={c.checks.evidence}/>}
      <p>{(c.review??run.state.review)?.instructions}</p>
      <details><summary>Candidate details</summary><p>{c.base} → {c.sha}</p><p>{c.dir}</p></details>
      <textarea aria-label="Requested changes" placeholder="Describe any changes to request" className="field-textarea" value={note} maxLength={4000} onChange={e=>setNote(e.target.value)}/>
    </div>
    {error&&<div className="hitl-error" role="alert">{error}</div>}
    <div className="hitl-actions">
      <button className="btn btn-coral" disabled={busy||!!c.block||!!error} onClick={()=>void send("integrate")}>Integrate locally</button>
      <button className="btn" disabled={busy} onClick={()=>void send("recheck")}>Recheck</button>
      <button className="btn" disabled={busy||!note.trim()} onClick={()=>void send("revise")}>Request changes</button>
      <button className="btn danger" disabled={busy} onClick={()=>void send("reject")}>Reject</button>
    </div>
  </div>
}

function QualityCard({data,submit}:{data:Evidence;submit:(payload:Record<string,unknown>)=>Promise<void>}){
 const [note,setNote]=useState("");
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 async function send(action:string){
   setBusy(true);
   try{await submit({action,version:data.version,note});}
   catch(e){setError(String(e));} finally{setBusy(false);}
 }
 return <div className="hitl-card">
   <strong>{data.block?"Verification blocked":"Manual acceptance"}</strong>
   <div className="decision-body"><EvidenceList data={data}/></div>
   {!data.block && <textarea aria-label="Manual evidence" className="field-textarea" value={note} maxLength={4000} placeholder="Describe the checks you performed" onChange={e=>setNote(e.target.value)}/>}
   {error && <div role="alert">{error}</div>}
   <div className="hitl-actions">
     {!data.block && <button className="btn btn-coral" disabled={busy||!note.trim()} onClick={()=>void send("confirm")}>Confirm checks</button>}
     <button className="btn" disabled={busy} onClick={()=>void send("recheck")}>Run checks again</button>
     <button className="btn" disabled={busy} onClick={()=>void send("abort")}>Abort</button>
   </div>
 </div>
}

function PlanApprovalCard({
  payload, details, onToggleDetails,
  onSubmit,
}: {
  details: boolean;
  onToggleDetails: () => void;
  payload: PlanApprovalInterrupt;
  onSubmit: (resume: Record<string, unknown>) => Promise<void>;
}) {
  const fieldId = useId();
  const [editing, setEditing] = useState(false);
  const [filesText, setFilesText] = useState(payload.plan.allowedFiles.join("\n"));
  const [stepsText, setStepsText] = useState(payload.plan.steps.join("\n"));
  const [criteriaText, setCriteriaText] = useState(
    payload.plan.acceptanceCriteria.join("\n")
  );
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

  const splitLines = (raw: string) =>
    raw
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

  return (
    <div className="hitl-card" data-testid="hitl-plan-card">
      <div className="hitl-header">
        <span className="hitl-title">
          <CircleAlert size={15} strokeWidth={1.7} color="var(--accent)" />
          Plan approval
        </span>
        <button className="btn" onClick={onToggleDetails}>{details ? "Show less" : "View plan"}</button>
      </div>

      <span>{payload.plan.steps.length} steps · {payload.plan.allowedFiles.length} allowed files</span>
      {payload.impact?.requiresReview && <div role="alert" className="hitl-error">Review incomplete impact analysis before approving.</div>}
      {(details || editing) && <div className="decision-body">
      {payload.impact && <div className="field-group" data-testid="plan-impact">
        <span className="field-label">Impact analysis · reference only</span>
        {payload.impact.warnings.map(w => <span key={w} className="hitl-error">{w}</span>)}
        {payload.impact.files.map(file => <div key={file.path}><code>{file.path}</code> · {file.reason}</div>)}
      </div>}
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
            <label className="field-label" htmlFor={fieldId + "-edit-allowed-files"}>
              Allowed files (one relative path per line, no * or ?)
            </label>
            <textarea
              id={fieldId + "-edit-allowed-files"}
              className="field-textarea"
              value={filesText}
              onChange={(e) => setFilesText(e.target.value)}
            />
          </div>
          <div className="field-group">
            <label className="field-label" htmlFor={fieldId + "-edit-steps"}>
              Steps (one per line)
            </label>
            <textarea
              id={fieldId + "-edit-steps"}
              className="field-textarea"
              value={stepsText}
              onChange={(e) => setStepsText(e.target.value)}
            />
          </div>
          <div className="field-group">
            <label className="field-label" htmlFor={fieldId + "-edit-criteria"}>
              Acceptance criteria (one per line)
            </label>
            <textarea
              id={fieldId + "-edit-criteria"}
              className="field-textarea"
              value={criteriaText}
              onChange={(e) => setCriteriaText(e.target.value)}
            />
          </div>
        </>
      )}
      </div>}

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
              onClick={() => { setEditing(true); if (!details) onToggleDetails(); }}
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

const defaultGuidance = { instructions: "", extraIterations: 1, addFiles: "" };

function EscalationCard({
  payload, details, onToggleDetails, composer, draft, update,
  onSubmit,
}: {
  details: boolean;
  onToggleDetails: () => void;
  composer: HTMLDivElement;
  draft: typeof defaultGuidance;
  update: (patch: Partial<typeof defaultGuidance>) => void;
  payload: HumanEscalationInterrupt;
  onSubmit: (resume: Record<string, unknown>) => Promise<void>;
}) {
  const fieldId = useId();
  const { instructions, extraIterations, addFiles } = draft;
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
    if (!instructions.trim()) { setError("Enter guidance before continuing."); return; }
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
          <CircleAlert size={15} strokeWidth={1.7} color="var(--accent)" />
          {payload.review?.decision === "BLOCKED" ? "Review blocked" : "Iteration limit reached"}
        </span>
        <span className="tag-pill tabular">{payload.iteration}/{payload.maxIterations}</span>
      </div>
      <div className="decision-summary">{payload.review?.issues[0] || payload.reason}</div>
      {details && <div className="decision-body">
        <strong>{payload.reason}</strong>
        <label className="field-label" htmlFor={fieldId + "-review-guidance"}>Guidance</label>
        <textarea id={fieldId + "-review-guidance"} className="field-textarea" value={instructions} onChange={e => update({instructions:e.target.value})}/>
        <ul>{payload.review?.issues.map((issue, i) => <li key={i}>{issue}</li>)}</ul>
        <p>{payload.review?.instructions}</p>
        <strong>Verification</strong>
        <pre className="code-block">{payload.verifyResult?.summary}{"\n"}{payload.verifyResult?.rawErrorTail}</pre>
      </div>}
      {error && <div className="hitl-error" role="alert">{error}</div>}
      <div className="hitl-actions">
      {payload.review?.decision === "REVISE" && payload.iteration >= payload.maxIterations && (
        <button
          type="button"
          className="btn btn-coral"
          disabled={busy}
          onClick={() =>
            void send({
              action: "continue",
              instructions: "Fix the remaining issues using the latest review feedback.",
              extraIterations: 1,
            })
          }
        >
          <RotateCw size={14} />
          Retry +1 iter
        </button>
      )}

        <button className="btn" onClick={onToggleDetails}>{details ? "Show less" : "View review"}</button>
        <button type="button" className="btn danger" disabled={busy} onClick={() => void send({ action: "abort", reason: "Aborted via UI" })}>Abort</button>
      </div>
      {createPortal(<form className="composer-dock guidance" onSubmit={e => { e.preventDefault(); void handleContinue(); }}>
      <div className="field-group">
        <label className="field-label" htmlFor={fieldId + "-escalation-instructions"}>
          Guidance for next Codex iteration
        </label>
        <textarea
          id={fieldId + "-escalation-instructions"}
          className="field-textarea"
          placeholder="Explain how Codex should resolve the blocking issue"
          value={instructions}
          onChange={(e) => update({instructions:e.target.value})}
        />
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "110px 1fr", gap: 8 }}>
        <div className="field-group">
          <label className="field-label" htmlFor={fieldId + "-escalation-extra-iter"}>
            Extra iterations
          </label>
          <input
            id={fieldId + "-escalation-extra-iter"}
            type="number"
            min={1}
            max={5}
            className="field-input tabular"
            value={extraIterations}
            onChange={(e) =>
              update({extraIterations:Math.max(1, Number(e.target.value) || 1)})
            }
          />
        </div>
        <div className="field-group">
          <label className="field-label" htmlFor={fieldId + "-escalation-add-files"}>
            Append allowedFiles (optional)
          </label>
          <input
            id={fieldId + "-escalation-add-files"}
            type="text"
            className="field-input"
            placeholder="src/helper.ts, tests/helper.test.ts"
            value={addFiles}
            onChange={(e) => update({addFiles:e.target.value})}
          />
        </div>
      </div>

      <button type="submit" className="btn btn-coral" disabled={busy}>Continue</button>
      </form>, composer)}
    </div>
  );
}

function RecoveryCard({ run, onStopRun, details, onToggleDetails }: Pick<StudioPanelProps, "onStopRun" | "details" | "onToggleDetails"> & {run: RunSnapshot}) {
  const [preview, setPreview] = useState<RecoveryPreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function review(confirm: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (confirm && preview) {
        await confirmRecovery(run.threadId, preview.token,preview.uncertainAttempt);
        if (details) onToggleDetails();
      } else {
        if (!details) onToggleDetails();
        setPreview(await inspectRecovery(run.threadId));
      }
    } catch (err) {
      setPreview(undefined);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  return <div className="hitl-card">
    <strong>Workflow interrupted · {run.activeNode ?? "Checkpoint unavailable"}</strong>
    <span>Resume can repeat changes from the interrupted step.</span>
    {details && preview && <div className="decision-body">
      <strong>{preview.files.length} changed files since the first workspace check</strong>
      {preview.files.map(file => <span key={file}>{file} {preview.untracked.includes(file) && "(untracked)"}</span>)}
      {preview.iterationFiles.length > 0 && <span>Changed this iteration: {preview.iterationFiles.join(", ")}</span>}
      <span>Diff against Git HEAD. Pre-existing edits may be included. Files outside the plan are omitted.</span>
      <pre className="code-block">{preview.diff || "No diff available"}</pre>
    </div>}
    {preview?.uncertainAttempt && <div role="alert" className="hitl-error">Request {preview.uncertainAttempt} has no recorded outcome. Resuming confirms a retry and may incur another charge.</div>}
    {preview?.blocks.map(block => <div key={block} className="hitl-error">{block}</div>)}
    {error && <div role="alert" className="hitl-error">{error}</div>}
    <div className="hitl-actions">
      <button className="btn" disabled={busy} onClick={() => void review(false)}>{preview ? "Refresh changes" : "View changes"}</button>
      {preview && details && <button className="btn btn-coral" disabled={busy || !!preview.blocks.length} onClick={() => void review(true)}>Resume from checkpoint</button>}
      <button className="btn danger" onClick={onStopRun} disabled={busy}>Abort</button>
    </div>
  </div>;
}

export function StudioPanel({
  composer, onStopRun, onNewTask,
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
  onParkRun,
  details,
  onToggleDetails,
  onCollapse,
}: StudioPanelProps) {
  const [guidance, setGuidance] = useState<Record<string, typeof defaultGuidance>>({});
  const [answers,setAnswers]=useState<Record<string,Draft>>({});
  const question=run?.pendingInterrupt?.type==="clarification"?run.pendingInterrupt:null;
  const key=run?.threadId+":"+question?.revision+":"+question?.questionId;
  const guidanceKey = run?.threadId + ":" + run?.state.iteration;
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
    if (launching) return;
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
      const coverage=run.state.coverage;
      if(!coverage)return run.state.review ?? null;
      const reviewed=coverage.parts.filter(p=>p.result?.partId===p.id).length;
      return {review:run.state.review, coverage:reviewed+"/"+coverage.parts.length,
        manualFiles:coverage.manual, issues:coverage.parts.filter(p=>p.result?.decision!=="APPROVE").map(({file,offset,result})=>({file,offset,result}))};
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
          <Sparkles size={15} strokeWidth={1.8} color="var(--accent)" />
          <span className="studio-brand-title">Execution</span>

        </div>

        <div className="studio-header-right">
          <button className="btn btn-ghost-icon" aria-label={details ? "Shrink details" : "Expand details"} aria-expanded={details} onClick={onToggleDetails}>
            {details ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}
          </button>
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
              Activity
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

      {question&&<InterviewCard key={key} value={question} draft={answers[key]??{text:""}}
        update={next=>setAnswers(prev=>({...prev,[key]:next}))} submit={onResumeRun} details={details} toggle={onToggleDetails}/>}
      {run?.pendingInterrupt?.type==="ci"&&<CiCard key={run.pendingInterrupt.version} value={run.pendingInterrupt} submit={onResumeRun}/>}
      {run?.runStatus === "interrupted" && <RecoveryCard key={"recovery-" + run.threadId} run={run}
        details={details} onToggleDetails={onToggleDetails} onStopRun={onStopRun}/>}
      {run?.pendingInterrupt?.type==="budget"&&<div className="hitl-card">
        <strong>Budget reached · {run.pendingInterrupt.node}</strong>
        <div role="alert">{run.pendingInterrupt.reason}</div>
        <p>Review the operator budget and restart Studio before resuming.</p>
        <div className="hitl-actions">
          <button className="btn" onClick={()=>void onResumeRun({action:"recheck"}).catch(error=>window.alert(String(error)))}>Recheck budget</button>
          <button className="btn danger" onClick={onStopRun}>Stop run</button>
        </div>
      </div>}
      {run?.pendingInterrupt?.type==="rules"&&<div className="hitl-card">
        <strong>Project rules blocked</strong>
        <div className="decision-body hitl-error" role="alert">{run.pendingInterrupt.reason}</div>
        <div className="hitl-actions">
          <button className="btn btn-coral" onClick={()=>void onResumeRun({action:"reload"})}>Reload rules</button>
          <button className="btn" onClick={()=>void onResumeRun({action:"abort"})}>Abort</button>
        </div>
      </div>}
      {run?.queueHold&&<div className="hitl-card">Saved at checkpoint · waiting for Resume queue</div>}
      {run?.runStatus === "paused" && Boolean(run.worktree) && run.pendingInterrupt && (
        run.parked ? (
          <div className="hitl-card" data-testid="parked-banner">
            Parked · independent isolated tasks may proceed
          </div>
        ) : onParkRun ? (
          <div className="hitl-actions" style={{ padding: "0 12px 8px" }}>
            <button
              type="button"
              className="btn"
              onClick={() => void onParkRun().catch((error) => window.alert(String(error)))}
            >
              Park &amp; run next
            </button>
          </div>
        ) : null
      )}
      {run?.runStatus === "paused" && run.pendingInterrupt?.type === "final" && run.state.integration &&
        <FinalCard key={run.threadId+run.pendingInterrupt.version} run={run} submit={onResumeRun}/>}
      {run?.runStatus === "paused" && run.pendingInterrupt?.type === "quality" &&
        <QualityCard key={run.threadId+run.pendingInterrupt.version} data={run.pendingInterrupt.evidence} submit={onResumeRun}/>}
      {run?.runStatus === "paused" && run.pendingInterrupt?.type === "plan_approval" &&
        <PlanApprovalCard key={"plan-" + run.threadId} payload={run.pendingInterrupt} onSubmit={onResumeRun} details={details} onToggleDetails={onToggleDetails}/>}
      {run?.runStatus === "paused" && run.pendingInterrupt?.type === "human_escalation" &&
        <EscalationCard key={guidanceKey}
          draft={guidance[guidanceKey] ?? defaultGuidance}
          update={patch => setGuidance(prev => ({...prev, [guidanceKey]: {...(prev[guidanceKey] ?? defaultGuidance), ...patch}}))} payload={run.pendingInterrupt} onSubmit={onResumeRun} details={details} onToggleDetails={onToggleDetails} composer={composer}/>}
      <div className="studio-thread" key={run?.threadId}>
        {studioTab === "run" ? (
          <>
            {run ? (
              <>
                {run.runStatus === "queued" && <div className="inspect-section">Queued · Waiting for this workspace</div>}
                <Specification run={run}/>
                {Object.entries(answers).filter(([id,draft])=>id.startsWith(run.threadId+":")&&id!==key&&draft.text)
                  .map(([id,draft])=><details key={id}><summary>Previous unsent draft</summary><p>{draft.text}</p></details>)}
                {run.state.rules&&<details className="inspect-section" data-testid="rule-sources">
                  <summary>Project rules · {run.state.rules.sources.length} · {run.state.rules.version.slice(0,8)}</summary>
                  {run.state.rules.branch}
                  {run.state.rules.sources.map(doc=><details key={doc.path}><summary>{doc.path} · {doc.scope} · {doc.blob.slice(0,8)}</summary><pre className="code-block">{doc.text}</pre></details>)}
                  {run.state.rules.inactive.map(file=><div key={file}>{file} · inactive</div>)}
                </details>}
                {run.state.review && activeWorkspace.path===run.repoPath && <details className="inspect-section"><summary>Propose a project lesson</summary>
                  <p>Write a documentation proposal for review. No logs or prompts are copied.</p>
                  <form onSubmit={e=>{e.preventDefault();const data=new FormData(e.currentTarget);const level=String(data.get("level")??"project_rule");const note=String(data.get("lesson")??"");onNewTask();onChangeDraft({task:`Propose documentation for review [${level}]: ${note}`,dryRun:true,autoApprovePlan:false});}}>
                    <select className="field-select" name="level" aria-label="Remediation level" defaultValue={run.state.review.remediationLevel ?? "project_rule"}>
                      <option value="codebase">codebase</option>
                      <option value="static_check">static_check</option>
                      <option value="project_rule">project_rule</option>
                      <option value="skill">skill</option>
                      <option value="human_note">human_note</option>
                    </select>
                    <textarea className="field-textarea" name="lesson" required maxLength={3000} aria-label="Documentation proposal"/>
                    <button className="btn">Create draft</button>
                  </form>
                </details>}
                {run.worktree && <TaskTreeInfo key={run.threadId} run={run}/>}
                <div className="prompt-bubble">
                  {run.task.length > 175 ? <details>
                    <summary>{run.task.slice(0, 135)}…</summary>
                    <p>{run.task}</p>
                  </details> : run.task}
                  <div className="prompt-meta tabular">
                    <span>{run.dryRun ? `dry-run (${run.dryRunScenario})` : "real CLI"}</span>
                    <span>·</span>
                    <span>max {run.state.maxIterations ?? run.maxIterations} iter</span>
                    <span>·</span>
                    <span>{run.autoApprovePlan && !run.state.rules ? "auto-approve" : "HITL plan gate"}</span>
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
                          {step.decision === "PAUSED_AT_INTERRUPT" ? <CircleAlert size={14} color="var(--warning)"/> : step.status === "FAILED" ? <XCircle size={14} color="#ff9e99"/> : <CheckCircle2
                            size={14}
                            strokeWidth={1.6}
                            className="trace-item-icon done"
                          />}
                          <span>
                            <strong style={{ color: "var(--text-primary)", fontWeight: 500 }}>
                              {step.node.replaceAll("_", " ")}
                            </strong>{" "}
                            {step.summary.length > 145
                              ? <details><summary>{step.summary.slice(0, 95)}…</summary>{step.summary}</details>
                              : <span className="step-summary">{step.summary}</span>}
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
                    <p>{run.state.integration?.integrated?"Integrated locally · "+run.state.integration.integrated:run.dryRun?"Simulation":"Local worktree"}</p>
                    {run.state.coverage && <p>Review coverage · {run.state.coverage.parts.filter(p=>p.result?.partId===p.id).length}/{run.state.coverage.parts.length} parts · {run.state.coverage.manual.length} manual</p>}
                    {run.state.review?.instructions ? (
                      <div style={{ color: "var(--text-secondary)", fontSize: 12 }}>
                        {run.state.review.instructions}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </>
            ) : (
              <section className="empty-state">
                <Sparkles size={24} color="var(--accent)" />
                <h2>Ready for a task</h2>
                <p>Describe a change below the canvas. Start with a dry run to preview the workflow without editing files.</p>
                <ol>
                  <li><strong>Plan</strong>Review steps and approve the file list.</li>
                  <li><strong>Implement</strong>Codex works within the approved scope.</li>
                  <li><strong>Verify & review</strong>Check changes and decide what to do next.</li>
                </ol>
              </section>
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

            {inspectAgentKey && !run ? (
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

      {createPortal(!run ? <div className="composer-dock">
        <div className="composer-options">
          <select className="mini-pill-select" aria-label="Clarification mode" value={draftConfig.clarificationMode??"off"}
            onChange={e=>onChangeDraft({clarificationMode:e.target.value as "off"|"auto"|"always"})}>
            <option value="off">Clarify · Off</option><option value="auto">Clarify · Auto</option><option value="always">Clarify · Always</option>
          </select>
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
            <FolderGit2 size={12} strokeWidth={1.7} color="var(--accent)" />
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
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
          />
          <button
            type="button"
            className="composer-submit"
            disabled={launching}
            title="Launch workflow run"
            aria-label="Launch workflow run"
            onClick={() => void handleSubmit()}
          >
            <ArrowUp size={16} strokeWidth={2.2} />
          </button>
        </div>

      </div> : run.pendingInterrupt?.type === "human_escalation" && run.runStatus === "paused" ? null : (
        <div className="run-strip">
          <span className={`status-chip ${run.runStatus}`}>{run.runStatus}</span>
          <span>{run.activeNode?.replaceAll("_", " ") ?? run.task}</span>
          <span className="tabular">{run.state.iteration ?? 0}/{run.state.maxIterations ?? run.maxIterations}</span>
          {run.runStatus === "queued" ? <button className="btn" onClick={onStopRun}>Cancel queued task</button>
            : run.runStatus === "running" ? <button className="btn danger" onClick={onStopRun}>Stop run</button>
            : run.runStatus === "paused" ? <button className="btn" onClick={() => { if (!details) onToggleDetails(); }}>{question?"Answer question":run.pendingInterrupt?.type==="ci"?"Review CI":run.pendingInterrupt?.type==="final"?"Review candidate":"Review plan"}</button>
            : <button className="btn" onClick={onNewTask}>Next task</button>}
        </div>
      ), composer)}
    </aside>
  );
}
