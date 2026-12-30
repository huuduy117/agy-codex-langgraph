import {Command} from "@langchain/langgraph";
import {it,expect} from "vitest";
import {MockAgyAdapter,MockCodexAdapter,MockVerifier} from "../../src/adapters/mockAdapters.js";
import {createWorkflowGraph} from "../../src/graph/workflowGraph.js";
import {parseCliArgs} from "../../src/cli.js";
import {loadEnvConfig} from "../../src/config/env.js";
import {createLogger} from "../../src/observability/logger.js";

const config={configurable:{thread_id:"question"},recursionLimit:100};
const input={task:"Add export",repoPath:process.cwd(),maxIterations:1,autoApprovePlan:true};
function fixture(mode:"always"|"off"|"auto",agy=new MockAgyAdapter({scenario:"approve"}),limit=8){
  const codex=new MockCodexAdapter();
  const graph=createWorkflowGraph({agy,codex,verifier:new MockVerifier({scenario:"approve"}),
    interview:{mode,limit},logger:createLogger("json",()=>{}),repoContextCollector:async()=>""});
  return {graph,agy,codex};
}
it("3A off bypasses interviews, auto skips clear low-risk work and CLI validates limits",async()=>{
  for(const mode of ["off","auto"] as const){
    const {graph}=fixture(mode);
    const out=await graph.invoke({...input,task:"Update README.md title\nAcceptance: Exact title Export"},config);
    expect(out.status).toBe("DONE");
    expect(out.clarification?.rounds??0).toBe(0);
  }
  expect(loadEnvConfig({}).clarificationMode).toBe("off");
  expect(()=>parseCliArgs(["--clarification-max-rounds","0"])).toThrow();
  expect(parseCliArgs(["--clarification","always"]).clarificationMode).toBe("always");
});
it("3B/3C asks before planning without spending iter, transfers approved AC to worker",async()=>{
  const {graph,codex,agy}=fixture("auto");
  const s=await graph.invoke(input,config);
  expect(s.clarification?.pending?.text).toBeTruthy();
  expect(s.iteration).toBe(0);
  expect(agy.planCalls).toHaveLength(0);
  const out=await graph.invoke(new Command({resume:{action:"answer",questionId:s.clarification!.pending!.id,revision:1,text:"Admin only"}}),config);
  expect(out.status).toBe("DONE");
  expect(out.iteration).toBe(1);
  expect(codex.calls[0]?.plan.acceptanceCriteria).toContain("Admin only");
  expect(agy.planCalls[0]?.task).toContain("Admin only");
});
it("3D blocks a duplicate or exhausted question until abort even with auto approval",async()=>{
  const agy=new MockAgyAdapter({onClarify:()=>({kind:"ask",question:{topic:"A",text:"Which?",required:true,
    rationale:"Decide",options:[],recommendedId:null,fileRefs:[]}})});
  const {graph,codex}=fixture("always",agy,1);
  const s=await graph.invoke(input,config);
  const blocked=await graph.invoke(new Command({resume:{action:"answer",revision:1,
    questionId:s.clarification!.pending!.id,text:"ok"}}),config);
  expect(blocked.clarification?.block).toBeTruthy();
  const end=await graph.invoke(new Command({resume:{action:"abort",revision:1,questionId:blocked.clarification!.blockId}}),config);
  expect(end.status).toBe("FAILED");
  expect(codex.calls).toHaveLength(0);
});
it("3F reuses the same decision context for three sourced facts then pauses for the missing one",async()=>{
  const topics=["A","B","C","D"];
  const agy=new MockAgyAdapter({onClarify:({interview:s})=>{
    const topic=topics[s.decisions.length];
    return {kind:"ask",question:{topic,text:topic+"?",required:true,rationale:"Missing",options:[],recommendedId:null,fileRefs:[]}};
  },onReadRequirement:({interview:s})=>({status:"answered",fact:{questionId:s.pending!.id,
    revision:s.revision,contextFingerprint:s.contextFingerprint,source:"requirement",text:"yes"}})});
  const {graph}=fixture("always",agy);
  const result=await graph.invoke({...input,task:"A: yes\nB: yes\nC: yes"},config);
  expect(result.clarification?.decisions.map(d=>d.answeredBy)).toEqual(["subagent","subagent","subagent"]);
  expect(result.clarification?.pending?.topic).toBe("D");
});
it("3B revises a previous decision without leaking superseded answers into planning",async()=>{
  const base=new MockAgyAdapter();
  const agy=new MockAgyAdapter({scenario:"approve",onClarify:async req=>{
    const index=req.interview.decisions.length;
    if(index===3)return base.clarify(req);
    return {kind:"ask",question:{topic:"Q"+index,text:"Question "+index,required:true,
      options:[],recommendedId:null,rationale:"Explicit choice",fileRefs:[]}};
  }});
  const {graph}=fixture("always",agy);
  let state=await graph.invoke(input,config);
  async function submit(fields:Record<string,string>){
    const s=state.clarification!;
    state=await graph.invoke(new Command({resume:{...fields,questionId:s.pending!.id,revision:s.revision}}),config);
  }
  await submit({action:"answer",text:"old-one"});
  await submit({action:"answer",text:"old-two"});
  await submit({action:"revise",editId:state.clarification!.decisions[0]!.id});
  for(const text of ["new-one","new-two","new-three"])await submit({action:"answer",text});
  expect(state.status).toBe("DONE");
  expect(agy.planCalls[0]?.task).not.toMatch(/old-one|old-two/);
  expect(state.clarification!.specs[0]?.revision).toBe(2);
});
