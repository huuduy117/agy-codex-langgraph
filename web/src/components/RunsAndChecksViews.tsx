import {useEffect,useState} from "react";
import {fetchUsage,reportPath,type Usage} from "../api";
import {Specification} from "./InterviewCard";
import { CheckCircle2, FileWarning, ShieldCheck, XCircle } from "lucide-react";
import type { Evidence, RunSnapshot } from "../types";
import { formatTimeoutShort } from "./AgentConfigControls";

export function EvidenceList({data}:{data:Evidence}){
  return <div className="field-group" data-testid="quality-evidence">
    <strong>Acceptance criteria</strong>
    {data.criteria.map(item=><div key={item.id}><b>{item.id}</b> · {item.text}
      <div>{item.checks.join(", ")} {item.manual && (data.note ? "· confirmed" : "· needs manual confirmation")}</div>
    </div>)}
    {data.checks.map(item=><div key={item.name} className={item.status==="failed"?"hitl-error":""}>
      {item.name} · {item.status} · {item.durationMs} ms · {item.detail}
    </div>)}
    {data.note && <p>{data.note}</p>}
    {data.block && <div role="alert" className="hitl-error">{data.block}</div>}
  </div>;
}

function RunUsage({run}:{run:RunSnapshot}){
 const [data,setData]=useState<{usage:Usage;epic?:Usage}>();
 const [error,setError]=useState("");
 useEffect(()=>{
   let active=true;
   void fetchUsage(run.threadId).then(result=>{if(active){setError("");setData(result)}}).catch(err=>{if(active)setError(String(err))});
   return ()=>{active=false};
 },[run]);
 const display=(u:Usage)=><div className="field-group tabular">
   <div>{u.calls} calls · tokens {u.tokens??"unavailable"} ({u.tokenSamples}/{u.calls}) · USD {u.costUsd??"unavailable"} ({u.costSamples}/{u.calls})</div>
   <div>Queue {u.queueMs} ms · Waiting {u.waitMs} ms · Agents {u.agentMs} ms · Verify {u.verifyMs} ms · Integration {u.integrationMs} ms</div>
 </div>;
 return <section className="stage-card" data-testid="usage"><div className="stage-card-header">
   <strong>Usage · {run.dryRun?"Simulation":"Local"}</strong><a className="thread-link" href={reportPath(run.threadId)} download={"report-"+run.threadId+".json"}>Export JSON</a>
 </div>{error||data&&display(data.usage)}{data?.epic&&<><strong>Epic total</strong>{display(data.epic)}</>}</section>;
}
interface RunsViewProps {
  older?:()=>Promise<void>;
  remove?:()=>Promise<void>;
  runs: RunSnapshot[];
  activeRun: RunSnapshot | null;
  onSelectRun: (threadId: string) => void;
}

export function RunsView({ runs, activeRun, onSelectRun,older,remove }: RunsViewProps) {
  const history = activeRun?.state.history ?? [];

  return (
    <div className="stage-scroll-view">
      <div className="stage-card">
        <div className="stage-card-header">
          <span className="stage-card-title">Session runs</span>
          <span className="tag-pill tabular">{runs.length} thread(s)</span>
        </div>

        {runs.length === 0 ? (
          <div style={{ color: "var(--text-muted)" }}>
            No workflow runs yet. Choose New task to begin.
          </div>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>Thread</th>
                <th>Workspace</th>
                <th>Task</th>
                <th>Mode</th>
                <th>Iteration</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((item) => {
                const selected = item.threadId === activeRun?.threadId;
                const wsLabel =
                  item.repoPath.split(/[\\/]/).filter(Boolean).pop() ??
                  item.repoPath;
                return (
                  <tr
                    key={item.threadId}
                    onClick={() => onSelectRun(item.threadId)}
                    style={{
                      cursor: "pointer",
                      background: selected ? "var(--accent-dim)" : undefined,
                    }}
                  >
                    <td className="tabular" style={{ fontFamily: "var(--font-mono)" }}>
                      <button className="thread-link" type="button">{item.threadId.slice(0, 8)}</button>
                    </td>
                    <td
                      style={{ fontFamily: "var(--font-mono)", fontSize: 11.5 }}
                      title={item.repoPath}
                    >
                      {wsLabel}
                    </td>
                    <td style={{ color: "var(--text-primary)" }}>{item.task}</td>
                    <td>
                      <span className="tag-pill">
                        {item.dryRun ? `dry-run:${item.dryRunScenario}` : "real-cli"}
                      </span>
                    </td>
                    <td className="tabular">
                      {item.state.iteration ?? 0}/{item.state.maxIterations ?? item.maxIterations}
                    </td>
                    <td>
                      <span className={`status-chip ${item.runStatus}`}>
                        {item.runStatus}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {older&&<button className="btn" onClick={older}>Load older runs</button>}
      {activeRun&&<RunUsage key={activeRun.threadId} run={activeRun}/>}
      {remove&&<button className="btn danger" onClick={remove}>Delete saved history</button>}
      {activeRun?.agentConfigs ? (
        <div className="stage-card">
          <div className="stage-card-header">
            <span className="stage-card-title">Run configuration snapshot</span>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              {activeRun.codexSandbox ? (
                <span className="tag-pill" style={{ fontFamily: "var(--font-mono)" }}>
                  {activeRun.codexSandbox}
                </span>
              ) : null}
              {activeRun.agentTimeoutMs ? (
                <span className="tag-pill tabular">
                  timeout {formatTimeoutShort(activeRun.agentTimeoutMs)}
                </span>
              ) : null}
              <span
                className="tag-pill"
                style={{ fontFamily: "var(--font-mono)" }}
                title={activeRun.repoPath}
              >
                {activeRun.repoPath}
              </span>
            </div>
          </div>
          <div className="run-cfg-grid">
            <div className="run-cfg-item">
              <span className="field-label">AGY Planner</span>
              <span className="run-cfg-val">
                {activeRun.agentConfigs.agyPlanner.model ?? "CLI default"} ·{" "}
                {activeRun.agentConfigs.agyPlanner.effort ?? "default"}
              </span>
            </div>
            <div className="run-cfg-item">
              <span className="field-label">Codex Worker</span>
              <span className="run-cfg-val">
                {activeRun.agentConfigs.codexWorker.model ?? "CLI default"} ·{" "}
                {activeRun.agentConfigs.codexWorker.effort ?? "default"}
              </span>
            </div>
            <div className="run-cfg-item">
              <span className="field-label">AGY Reviewer</span>
              <span className="run-cfg-val">
                {activeRun.agentConfigs.agyReviewer.model ?? "CLI default"} ·{" "}
                {activeRun.agentConfigs.agyReviewer.effort ?? "default"}
              </span>
            </div>
          </div>
        </div>
      ) : null}

      <div className="stage-card">
        <div className="stage-card-header">
          <span className="stage-card-title">Super-step execution timeline</span>
          <span className="tag-pill tabular">{history.length} step(s)</span>
        </div>

        {history.length === 0 ? (
          <div style={{ color: "var(--text-muted)" }}>
            Select or launch a run to view step-by-step reducer history.
          </div>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>Node</th>
                <th>Iter</th>
                <th>Status</th>
                <th>Decision</th>
                <th>Duration</th>
                <th>Summary</th>
              </tr>
            </thead>
            <tbody>
              {history.map((step, idx) => (
                <tr key={`${step.node}-${step.timestamp}-${idx}`}>
                  <td style={{ fontFamily: "var(--font-mono)", color: "var(--text-primary)" }}>
                    {step.node}
                  </td>
                  <td className="tabular">{step.iteration}</td>
                  <td>{step.status}</td>
                  <td style={{ color: "var(--accent)" }}>
                    {step.decision ?? "—"}
                  </td>
                  <td className="tabular">{step.durationMs}ms</td>
                  <td>{step.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

interface ChecksViewProps {
  run: RunSnapshot | null;
}

export function ChecksView({ run }: ChecksViewProps) {
  const plan = run?.state.plan ?? null;
  const verify = run?.state.verifyResult ?? null;
  const coverage=run?.state.coverage;
  const diff = run?.state.diff ?? "";
  const outOfScope = verify?.outOfScopeFiles ?? [];

  return (
    <div className="stage-scroll-view">
      <div className="stage-card">
        <div className="stage-card-header">
          <span className="stage-card-title">Deterministic verifier &amp; allowedFiles guardrail</span>
          {verify ? (
            <span className={`status-chip ${verify.passed ? "done" : "failed"}`}>
              {verify.passed ? (
                <CheckCircle2 size={13} strokeWidth={1.8} />
              ) : (
                <XCircle size={13} strokeWidth={1.8} />
              )}
              {verify.passed ? "Passed (exit 0)" : `Failed (exit ${verify.exitCode})`}
            </span>
          ) : (
            <span className="status-chip">Not executed yet</span>
          )}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div>
            <div className="field-label" style={{ marginBottom: 6 }}>
              Allowed files scope (exact relative paths, no globs)
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {plan && plan.allowedFiles.length > 0 ? (
                plan.allowedFiles.map((file) => (
                  <span
                    key={file}
                    className="tag-pill"
                    style={{ fontFamily: "var(--font-mono)" }}
                  >
                    <ShieldCheck size={12} strokeWidth={1.7} style={{ marginRight: 5, color: "#59B57C" }} />
                    {file}
                  </span>
                ))
              ) : (
                <span style={{ color: "var(--text-muted)" }}>No plan generated yet.</span>
              )}
            </div>
          </div>

          {outOfScope.length > 0 ? (
            <div className="hitl-error" style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <FileWarning size={15} strokeWidth={1.7} />
              <span>
                Guardrail violation — modified outside allowedFiles:{" "}
                <strong style={{ fontFamily: "var(--font-mono)" }}>
                  {outOfScope.join(", ")}
                </strong>
              </span>
            </div>
          ) : null}

          {verify ? (
            <div style={{ color: "var(--text-secondary)", fontSize: 12.5 }}>
              {verify.summary}
            </div>
          ) : null}

          {verify?.evidence && <EvidenceList data={verify.evidence}/>}
          {verify && verify.rawErrorTail ? (
            <div>
              <div className="field-label" style={{ marginBottom: 6 }}>
                Verify rawErrorTail (capped 8,000 chars)
              </div>
              <pre className="code-block">{verify.rawErrorTail}</pre>
            </div>
          ) : null}
        </div>
      </div>

      {run&&<Specification run={run}/>}
      {run&&<RunUsage key={run.threadId} run={run}/>}
      {coverage && <div className="stage-card" data-testid="review-coverage">
        <div className="stage-card-header"><strong>Review coverage</strong>
          <span>{coverage.parts.filter(p=>p.result?.partId===p.id).length}/{coverage.parts.length} parts · {coverage.files.length} files</span>
        </div>
        {coverage.manual.map(file=><p key={file}>{file} · {verify?.evidence?.note?"Manually reviewed":"Manual review required"}</p>)}
        {coverage.parts.map(part=><details key={part.id} className="inspect-section">
          <summary>{part.file} · {part.kind} · offset {part.offset} · {part.result?.decision??"Pending"}</summary>
          {part.result?.issues.map((issue,i)=><div className="hitl-error" key={i}>{issue}</div>)}
          {part.result?.instructions && <p>{part.result.instructions}</p>}
          <pre className="diff-viewer">{part.text}</pre>
        </details>)}
      </div>}
      <div className="stage-card">
        <div className="stage-card-header">
          <span className="stage-card-title">Scoped git diff (changedFiles only)</span>
          <span className="tag-pill tabular">{diff.length.toLocaleString()} chars</span>
        </div>

        {diff.trim().length === 0 ? (
          <div style={{ color: "var(--text-muted)" }}>
            No diff captured yet for this run.
          </div>
        ) : (
          <pre className="diff-viewer">
            {diff.split(/\r?\n/).map((line, idx) => {
              let cls = "diff-line";
              if (line.startsWith("+") && !line.startsWith("+++")) {
                cls += " add";
              } else if (line.startsWith("-") && !line.startsWith("---")) {
                cls += " del";
              } else if (line.startsWith("@@")) {
                cls += " hunk";
              } else if (line.startsWith("diff --git") || line.startsWith("---") || line.startsWith("+++")) {
                cls += " meta";
              }
              return (
                <span key={idx} className={cls}>
                  {line}
                </span>
              );
            })}
          </pre>
        )}
      </div>
    </div>
  );
}
