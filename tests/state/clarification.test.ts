import { describe, expect, it } from "vitest";
import { MemorySaver, StateGraph, START, END } from "@langchain/langgraph";
import { WorkflowStateAnnotation } from "../../src/state/workflowState.js";
import { AgyCliAdapter } from "../../src/adapters/agyCliAdapter.js";
import { Meter } from "../../src/observability/metrics.js";
import { createAdapters } from "../../src/adapters/factory.js";
import { loadEnvConfig } from "../../src/config/env.js";
import {
  Reply, Answer, startInterview, present, respond, revise, resolveSource,
  finish, type Interview, type ClarifyRequest,
} from "../../src/state/clarification.js";

const question = { topic: "Audience", text: "Who can export?", required: true,
  options: [{id:"a",label:"Admins"},{id:"b",label:"Everyone"}], recommendedId:"a",
  rationale:"Missing policy",fileRefs:[] };
const ready = {kind:"ready",spec:{objective:"Export",inScope:["Export"],outOfScope:[],
  constraints:[],assumptions:[],dependencies:[],edgeCases:["No access"],
  acceptanceCriteria:[{id:"a1",text:"Admins may export",source:"requirement",verification:"Test admin export"}],
  openQuestions:[],conflicts:[]}};
const start = () => startInterview("always",8,"ctx");
function answer(s:Interview, text="Admins") {
  return respond(s, {questionId:s.pending!.id, revision:s.revision, text});
}
const request: ClarifyRequest = {repoPath:process.cwd(),task:"Export",repoContext:"",interview:start()};
describe("clarification contract", () => {
  it("2A persists validated output through a graph checkpoint",async()=>{
    const s=present(start(),question);
    const graph=new StateGraph(WorkflowStateAnnotation).addNode("pass",()=>({}))
      .addEdge(START,"pass").addEdge("pass",END).compile({checkpointer:new MemorySaver()});
    const config={configurable:{thread_id:"clarify"}};
    await graph.invoke({clarification:s},config);
    expect((await graph.getState(config)).values.clarification).toEqual(s);
    for(const result of [ready,{kind:"ask",question},{kind:"blocked",reason:"missing"}])
      expect(Reply.parse(JSON.parse(JSON.stringify(result)))).toEqual(result);
    expect(finish(answer(s),ready.spec).specs[0]?.version).toBe(1);
  });
  it("2B rejects invalid options, stale, oversized or forged input and incomplete specs",()=>{
    expect(()=>present(start(),{...question,options:[question.options[0],question.options[0]]})).toThrow();
    const s=present(start(),question);
    const base={revision:s.revision,questionId:s.pending!.id};
    for(const extra of [{text:" "},{text:"x".repeat(4097)},{selectedId:"x"},
      {text:"abc",answeredBy:"user"},{text:"abc",revision:12},{selectedId:"b",text:"a"}])
      expect(()=>respond(s,{...base,...extra})).toThrow();
    expect(()=>finish(s,ready.spec)).toThrow();
    for(const bad of [{openQuestions:["missing"]},{conflicts:["x"]},{acceptanceCriteria:[]},
      {acceptanceCriteria:[{...ready.spec.acceptanceCriteria[0],source:"injected"}]}])
      expect(()=>finish(start(),{...ready.spec,...bad})).toThrow();
    expect(Answer.safeParse({...base,text:"free form"}).success).toBe(true);
    expect(respond(s,{...base,selectedId:"b"}).decisions[0]?.text).toBe("Everyone");
  });
  it("2C preserves old versions but discards dependent decisions on revision",()=>{
    let s=start();
    for(const text of ["A","B","C"])s=answer(present(s,{...question,text}));
    const before=finish(s,ready.spec);
    const changed=revise(before,before.decisions[0]!.question.id,before.revision);
    expect(before.decisions).toHaveLength(3);
    expect(changed.decisions).toHaveLength(0);
    expect(changed.history[0]?.decisions).toHaveLength(3);
    expect(changed.rounds).toBe(3);
    expect(finish(answer(changed,"New"),ready.spec).specs[1]?.version).toBe(2);
    expect(before.specs[0]?.decisions[0]?.text).toBe("Admins");
  });
  it("2D/2F defaults old runs to off and does not infer CI pass",async()=>{
    const graph=new StateGraph(WorkflowStateAnnotation).addNode("pass",()=>({}))
      .addEdge(START,"pass").addEdge("pass",END).compile();
    const old=await graph.invoke({task:"old"});
    expect(old.clarification).toBeNull();
    expect(old.ci).toBeNull();
    expect(createAdapters(loadEnvConfig({}),{dryRun:true}).agy.clarify).toBeTypeOf("function");
  });
  it("2E requires exact current evidence and never accepts an asserted identity",()=>{
    const s=present(start(),question);
    const fact={revision:s.revision,questionId:s.pending!.id,contextFingerprint:"ctx",
      source:"requirement",text:"Admins"};
    const sources={requirement:"Audience: Admins",other:"Audience: Everyone"};
    for(const bad of [{source:"fake"},{source:"other",text:"Everyone"},{revision:45},
      {contextFingerprint:"stale"},{answeredBy:"user"},{text:"Everyone"}])
      expect(resolveSource(s,{...fact,...bad},sources)).toBeNull();
    expect(resolveSource(s,fact,sources)).toBeNull();
    const next=resolveSource(s,fact,{requirement:sources.requirement});
    expect(next?.decisions[0]?.answeredBy).toBe("subagent");
  });
  it("meters schema repair and keeps the slash command fixed",async()=>{
    const metrics={events:[]};
    const meter=new Meter(metrics);
    const runner=meter.runner(async opts=>{
      expect(opts.args).not.toContain("--disable-slash-commands");
      expect(JSON.parse(opts.stdin!).message.content).toMatch(/^\/grill-me /);
      return {exitCode:0,timedOut:false,aborted:false,durationMs:1,stderr:"",
        stdout:JSON.stringify({event:"result",result:{status:"SUCCESS",structured_output:
          metrics.events.length===1?{}:{kind:"ask",question}}})};
    });
    const bundle=createAdapters(loadEnvConfig({}),{dryRun:true});
    bundle.agy=new AgyCliAdapter({bin:"agy",timeoutMs:1000},runner);
    expect((await meter.adapters(bundle).agy.clarify!(request)).kind).toBe("ask");
    expect(metrics.events).toHaveLength(2);
  });
});
