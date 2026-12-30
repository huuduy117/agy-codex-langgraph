import {useEffect,useRef,useState} from "react";
import type {CiInterrupt,InterviewInterrupt,RunSnapshot} from "../types";

type Submit=(payload:Record<string,unknown>)=>Promise<void>;
export type Draft={text:string;selectedId?:string};
export function InterviewCard({value,draft,update,submit,details,toggle}:{
  value:InterviewInterrupt;draft:Draft;update:(next:Draft)=>void;submit:Submit;details:boolean;toggle:()=>void
}){
  const [edit,setEdit]=useState<number|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const input=useRef<HTMLTextAreaElement>(null);
  const lock=useRef(false);
  const {questionId,revision,pending:q,decisions}=value;
  useEffect(()=>{input.current?.focus({preventScroll:true});},[]);
  const send=async(action:"answer"|"abort"|"revise")=>{
    if(lock.current)return;
    lock.current=true;setBusy(true);setError("");
    const answer=draft.selectedId?{selectedId:draft.selectedId}:{text:draft.text.trim()};
    try{
      await submit({action,questionId,revision,...(action==="answer"?answer:
        action==="revise"&&edit!==null?{editId:decisions[edit]?.id}:{})});
      if(action==="answer")update({text:""});
    }catch(err){setError(String(err));lock.current=false;setBusy(false);}
  };
  const empty=!draft.selectedId&&!draft.text.trim();
  return <section className="hitl-card interview-card" aria-label="Clarification">
    <header><b aria-live="polite">Question {value.rounds}/{value.limit} · v{revision}</b>
      <button className="btn" onClick={toggle}>{details?"Shrink interview":"Expand interview"}</button></header>
    <div className="decision-body">
      {value.block&&<div role="alert">{value.block}</div>}
      {q&&<>
        <strong>{q.text}</strong>
        <div className="interview-muted">{q.rationale}</div>
        {q.fileRefs.length>0&&<div>References · {q.fileRefs.join(", ")}</div>}
        {q.options.map(o=><button key={o.id} className="answer-choice" disabled={busy}
          aria-pressed={draft.selectedId===o.id} onClick={()=>update({text:"",selectedId:o.id})}>
          {o.label}{o.id===q.recommendedId&&<small>Recommended</small>}</button>)}
      </>}
      {decisions.map((d,i)=><div key={d.id} className="interview-decision">
        <button disabled={busy} className="btn" onClick={()=>setEdit(i)}>Edit answer {i+1}</button>
        <p>{d.question.topic} · {d.text}</p><small>{d.answeredBy} · {d.sourceRefs.join(", ")}</small>
      </div>)}
    </div>
    {q&&edit===null&&<textarea ref={input} disabled={busy} maxLength={4096} value={draft.text} className="field-textarea"
      placeholder="Your answer · Ctrl + Enter to send" aria-label="Your answer"
      onChange={e=>update({text:e.target.value})}
      onKeyDown={e=>{if(e.key==="Enter"&&(e.ctrlKey||e.metaKey)&&!e.nativeEvent.isComposing&&!empty){
        e.preventDefault();void send("answer");
      }}}/>}
    {error&&<div role="alert" className="hitl-error">{error}</div>}
    {edit!==null&&<div role="alert">Reopen answer {edit+1}? Later answers and the current question will be invalidated.</div>}
    <footer>
      <button className="btn danger" disabled={busy} onClick={()=>void send("abort")}>Abort interview</button>
      {edit!==null?<><button className="btn" onClick={()=>setEdit(null)}>Cancel</button>
        <button className="btn btn-coral" disabled={busy} onClick={()=>void send("revise")}>Confirm revision</button></>:
        q&&<button className="btn btn-coral" disabled={busy||empty} onClick={()=>void send("answer")}>Send answer</button>}
    </footer>
  </section>;
}

export function Specification({run}:{run:RunSnapshot}){
  const s=run.state.clarification;
  const spec=s?.specs.find(item=>item.revision===s.revision);
  const ci=run.state.ci;
  if(!s&&!ci)return null;
  return <section className="inspect-section spec-review">
    <strong>{spec?"Specification v"+spec.version:"Clarification"} · {run.dryRun?"Simulation":"AGY"} · {s?.mode??"off"}</strong>
    {s?.skipReason&&<p>{s.skipReason}</p>}
    {spec&&<p>{spec.objective}</p>}
    {s?.decisions.map(d=><details key={d.id}><summary>{d.question.topic} · {d.answeredBy}</summary>
      <p>{d.question.text}</p><b>{d.text}</b><p>{d.sourceRefs.join(", ")}</p></details>)}
    {s?.history.map(h=><details key={h.revision}><summary>Superseded v{h.revision}</summary>
      {h.decisions.map(d=><p key={d.id}>{d.question.topic} · {d.text}</p>)}</details>)}
    {spec?.acceptanceCriteria.map(ac=>{
      const index=run.state.plan?.acceptanceCriteria.indexOf(ac.text)??-1;
      return <details key={ac.id}><summary>{ac.id} · {ac.text}</summary>
        <p>{index<0?"Missing from plan":"Plan criterion "+(index+1)} · {ac.verification}</p>
        <p>Source · {s?.decisions.find(d=>d.id===ac.source)?.question.topic??ac.source}</p></details>;
    })}
    {ci&&<p>CI · {ci.status} {ci.sha.slice(0,10)} {ci.log}</p>}
    {run.state.tdd&&<p>Test first · {run.state.tdd.files.join(", ")} · {ci?.status==="passed"?"RED / GREEN manually confirmed":"RED / GREEN evidence pending"}</p>}
  </section>;
}

export function CiCard({value,submit}:{value:CiInterrupt;submit:Submit}){
  const [sha,setSha]=useState(value.sha);
  const [epicUrl,setEpicUrl]=useState("");
  const [url,setUrl]=useState("");
  const [failed,setFailed]=useState(false);
  const [log,setLog]=useState("");
  const [confirmed,setConfirmed]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const valid=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)&&/^https:\/\/[^@\s]+$/.test(url)&&confirmed&&
    (failed||!value.epic||(/^https:\/\/[^@\s]+$/.test(epicUrl)&&epicUrl!==url))&&
    (!failed||/(?:AssertionError|expected .+ (?:to|but)|\bat .+:\d+|[\w./-]+:\d+|error TS\d+)/i.test(log));
  const send=async(abort=false)=>{
    if(busy)return;
    setBusy(true);
    const {version,base,testHash}=value;
    try{await submit(abort?{action:"abort",version}:{version,confirmed,sha,url,
      ...(failed?{action:"failed",log}:{action:"passed",...(value.epic?{epicUrl}:{}),...(testHash?{proof:{base,testHash,red:"assertion",green:true}}:{})})});}
    catch(e){setError(String(e));setBusy(false);}
  };
  return <section className="hitl-card interview-card" aria-label="CI handoff">
    <b>Awaiting CI · Manual confirmation</b>
    <div className="decision-body">
      <p>{value.summary}</p>
      <div>{value.files.join(", ")}</div>
      <pre className="code-block">{value.sha?"git push origin "+value.sha+":refs/heads/review/"+value.version:
        "git commit-tree "+value.tree+" -p "+value.base+' -m "Reviewed change"\ngit push origin <commit>:refs/heads/review/'+value.version}</pre>
      <small>Use the reviewed tree. Leave workspace HEAD unchanged.</small>
      <input className="field-input" aria-label="CI commit SHA" placeholder="Commit SHA" value={sha} readOnly={!!value.sha}
        onChange={e=>{setSha(e.target.value.trim());setConfirmed(false);}}/>
      <input className="field-input" aria-label="CI run URL" placeholder="https://…" value={url}
        onChange={e=>{setUrl(e.target.value.trim());setConfirmed(false);}}/>
      <label><input type="checkbox" checked={failed} onChange={e=>{setFailed(e.target.checked);setConfirmed(false);}}/> CI failed</label>
      {failed?<textarea aria-label="CI error" className="field-textarea" value={log} maxLength={4000}
        onChange={e=>{setLog(e.target.value);setConfirmed(false);}} placeholder="Failing assertion, stack trace or file:line"/>:
        <>{value.epic&&<input className="field-input" aria-label="Epic CI job URL" placeholder="Separate Epic CI job URL for this SHA" value={epicUrl}
          onChange={e=>{setEpicUrl(e.target.value.trim());setConfirmed(false);}}/>}
        <div>{value.checks.join(" · ")}</div>
        {value.testHash&&<small>RED assertion on {value.base} · GREEN with unchanged tests {value.testHash}</small>}</>}
      <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>
        {failed?" I checked the error for this SHA":" I confirmed all listed checks for this SHA"}</label>
    </div>
    {error&&<div role="alert">{error}</div>}
    <footer><button className="btn danger" disabled={busy} onClick={()=>void send(true)}>Abort</button>
      <button className="btn btn-coral" disabled={busy||!valid} onClick={()=>void send()}>{failed?"Report failure":"Confirm CI"}</button></footer>
  </section>;
}
