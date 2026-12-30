import {it,expect} from "vitest";
import {execFileSync} from "node:child_process";
import {writeFile} from "node:fs/promises";
import path from "node:path";
import {withTempRunDir} from "../../src/adapters/tempFiles.js";
import {DeterministicVerifier} from "../../src/verify/verifier.js";
import {runSubprocess} from "../../src/adapters/subprocess.js";
import {assertTestsFrozen, recordTests, CiChoice, testPlan, checkCiProof} from "../../src/nodes/offload.js";
import {runTargeted} from "../../src/verify/targeted.js";
import {createWorkflowGraph} from "../../src/graph/workflowGraph.js";
import {MockAgyAdapter,MockCodexAdapter} from "../../src/adapters/mockAdapters.js";
import {Command} from "@langchain/langgraph";

const plan={steps:["implement"],allowedFiles:["x.ts","x.test.ts"],acceptanceCriteria:["works"]};
function fixture(fn:(root:string,git:(...args:string[])=>string,verifier:DeterministicVerifier)=>Promise<void>){
  return withTempRunDir("offload",async root=>{
    const git=(...args:string[])=>execFileSync("git",args,{cwd:root,encoding:"utf8"}).trim();
    git("init","-q");git("config","user.name","Example");git("config","user.email","t@example.com");
    git("commit","--allow-empty","-qm","base");
    const verifier=new DeterministicVerifier({offload:true,verifyCommands:["npm test"],verifyTimeoutMs:1000,
      gates:{checks:[{name:"bad",command:"npm run lint"}],manual:[]},maxDiffChars:12000,maxErrorTailChars:1000},
      async req=>{expect(req.command).toBe("git");return runSubprocess(req);});
    await fn(root,git,verifier);
  });
}
it("3G rejects stale hashes and fake RED evidence",()=>{
  const proof={testHash:"abc",base:"base",red:"assertion",green:true};
  for(const red of ["infrastructure","already_green","missing",""]){
    expect(()=>checkCiProof({...proof,red},"base","abc")).toThrow();
  }
  expect(()=>checkCiProof(proof,"base","new")).toThrow();
  expect(()=>checkCiProof(proof,"base","abc")).not.toThrow();
  expect(CiChoice.safeParse({action:"failed",log:"failed"}).success).toBe(false);
});
it("3H prevents early production edits and protects test content",()=>fixture(async(root,_git,v)=>{
  const baseline=await v.captureBaseline(root);
  const tests=testPlan(plan).files;
  await writeFile(path.join(root,"x.ts"),"oops");
  await expect(recordTests(root,baseline,tests)).rejects.toThrow();
  const before=await v.captureBaseline(root);
  await writeFile(path.join(root,"x.test.ts"),"assert(1)");
  const evidence=await recordTests(root,before,tests);
  await writeFile(path.join(root,"x.test.ts"),"skip()");
  await expect(assertTestsFrozen(root,evidence)).rejects.toThrow();
}));
it("3H/3I one iteration reaches CI, never runs repo commands and needs attested CI on matching content",()=>fixture(async(root,git,v)=>{
  const agy=new MockAgyAdapter({onPlan:()=>plan,scenario:"approve"});
  const codex=new MockCodexAdapter({onExecute:async input=>{
    const f=input.phase==="tests"?"x.test.ts":"x.ts";
    await writeFile(path.join(root,f),f);
    return {status:"COMPLETED",modifiedFiles:[f],summary:"changed"};
  }});
  const graph=createWorkflowGraph({agy,codex,verifier:v,offload:true,repoContextCollector:async()=>""});
  const config={configurable:{thread_id:"ci"},recursionLimit:100};
  const waiting=await graph.invoke({task:"x",repoPath:root,autoApprovePlan:true,maxIterations:1},config);
  expect(codex.calls.map(c=>[c.phase,c.iteration])).toEqual([["tests",1],["implementation",1]]);
  expect(waiting.ci?.status).toBe("awaiting_ci");
  expect(waiting.status).not.toBe("DONE");
  const base=git("rev-parse","HEAD");
  const sha=git("commit-tree",waiting.ci!.tree,"-p",base,"-m","candidate");
  const out=await graph.invoke(new Command({resume:{action:"passed",sha,url:"https://ci.example/runs/42",
    version:waiting.ci!.version,confirmed:true,proof:{base,red:"assertion",green:true,testHash:waiting.tdd!.hash}}}),config);
  expect(out.status).toBe("DONE");
  expect(out.ci?.sha).toBe(sha);
}));
it("3J caps output, stops on an unclear failure and allows one explained retry",async()=>{
  const request={file:"x.test.ts",reason:"complex state machine",affected:["x.test.ts"],repoPath:process.cwd()};
  const run=async()=>({stdout:"log\n".repeat(120),stderr:"failure",exitCode:1,aborted:false,timedOut:false,durationMs:1});
  const first=await runTargeted(request,undefined,run);
  expect(first.tail.split("\n").length).toBeLessThanOrEqual(30);
  await expect(runTargeted(request,first,run)).rejects.toThrow();
  const second=await runTargeted({...request,fix:"corrected assertion"},first,run);
  await expect(runTargeted({...request,fix:"again"},second,run)).rejects.toThrow();
  await expect(runTargeted({...request,file:"."},undefined,run)).rejects.toThrow();
});
it("3G observes the intended assertion on the base and GREEN with an unchanged test",()=>fixture(async(root,git,v)=>{
  await writeFile(path.join(root,"export.cjs"),"module.exports = false");
  git("add","export.cjs");git("commit","-qm","base behavior");
  const baseline=await v.captureBaseline(root);
  const file="access.test.cjs";
  await writeFile(path.join(root,file),"require('node:assert/strict').equal(require('./export.cjs'), true, 'admin access')");
  const receipt=await recordTests(root,baseline,[file]);
  const execute=()=>runSubprocess({command:process.execPath,cwd:root,args:[file],timeoutMs:5000});
  const red=await execute();
  expect(red.exitCode).toBe(1);
  expect(red.stderr).toMatch(/AssertionError.*admin access/);
  await writeFile(path.join(root,"export.cjs"),"module.exports = true");
  await assertTestsFrozen(root,receipt);
  expect((await execute()).exitCode).toBe(0);
}));

it("5A restores a completed model result before its node checkpoint without another send",()=>fixture(async(root,_git,v)=>{
  const {RunStore}=await import("../../src/persistence/runStore.js");
  const {Meter}=await import("../../src/observability/metrics.js");
  const db=path.join(root,"resume.db");
  const agy=new MockAgyAdapter({onPlan:()=>plan});
  const config={configurable:{thread_id:"recover"},durability:"sync" as const};
  for(const initial of [true,false]){
    const store=new RunStore(db);
    try{
      const meter=new Meter({events:[]},{},undefined,undefined,undefined,{},store.results("recover"));
      const graph=createWorkflowGraph({...meter.adapters({agy,codex:new MockCodexAdapter(),verifier:v}),
        checkpointer:store.saver,repoContextCollector:async()=>"",logger:{log(event){
          if(initial&&event.node==="agy_planner")throw Error("lost before checkpoint");
        }}});
      if(initial)await expect(graph.invoke({task:"x",repoPath:root},config)).rejects.toThrow("lost before checkpoint");
      else expect((await graph.invoke(null,config)).plan).toEqual(plan);
    }finally{store.saver.db.close();}
  }
  expect(agy.planCalls.length).toBe(1);
}));
it("5H/I SQLite keeps test hashes, CI identity and targeted retry count",()=>fixture(async(root,git,v)=>{
 const {RunStore}=await import("../../src/persistence/runStore.js");
 const {validateCi}=await import("../../src/nodes/offload.js");
 const db=path.join(root,".git","ci.sqlite");
 const file="x.test.ts";
 const codex=new MockCodexAdapter({onExecute:async input=>{
   const name=input.phase==="tests"?file:"x.ts";
   await writeFile(path.join(root,name),name);
   return {status:"COMPLETED",modifiedFiles:[name],summary:"edited"};
 }});
 const config={configurable:{thread_id:"ci"},durability:"sync" as const};
 const build=(store:InstanceType<typeof RunStore>)=>createWorkflowGraph({agy:new MockAgyAdapter({scenario:"approve",onPlan:()=>plan}),
   codex,verifier:v,offload:true,checkpointer:store.saver,repoContextCollector:async()=>""});
 let store=new RunStore(db);
 try{
   const result=await build(store).invoke({task:"x",repoPath:root,autoApprovePlan:true,maxIterations:1},config);
   expect(result.ci?.status).toBe("awaiting_ci");
   const req={file,reason:"complex logic",affected:[file],repoPath:root};
   const fail=async()=>({stdout:"",stderr:"AssertionError",exitCode:1,aborted:false,timedOut:false,durationMs:1});
   const first=await runTargeted(req,undefined,fail);
   const targeted=await runTargeted({...req,fix:"specific correction"},first,fail);
   store.save({threadId:"ci",targeted} as import("../../src/server.js").RunSnapshot);
   store.saver.db.close();
   store=new RunStore(db);
   await expect(runTargeted({...req,fix:"third"},store.get("ci")!.targeted,fail)).rejects.toThrow();
   const s=(await build(store).getState(config)).values as import("../../src/state/workflowState.js").WorkflowState;
   expect(s.ci).toEqual(result.ci);
   const wrong=git("commit-tree",git("rev-parse","HEAD^{tree}"),"-p","HEAD","-m","wrong");
   await expect(validateCi(s,{version:s.ci!.version,sha:wrong,url:"https://ci.example/42",confirmed:true,action:"passed"})).rejects.toThrow(/Wrong CI/);
   await writeFile(path.join(root,file),"changed");
   await expect(assertTestsFrozen(root,s.tdd!)).rejects.toThrow();
   expect(codex.calls).toHaveLength(2);
 }finally{store.saver.db.close();}
}));

it("6I requires a concrete CI failure before a focused retry, then new green evidence",()=>fixture(async(root,git,v)=>{
 const codex=new MockCodexAdapter({onExecute:async input=>{
   const name=input.phase==="tests"?"x.test.ts":"x.ts";
   await writeFile(path.join(root,name),name+input.iteration);
   return {status:"COMPLETED",modifiedFiles:[name],summary:"changed"};
 }});
 const graph=createWorkflowGraph({agy:new MockAgyAdapter({scenario:"approve",onPlan:()=>plan}),
   codex,verifier:v,offload:true,repoContextCollector:async()=>""});
 const config={configurable:{thread_id:"6I"},recursionLimit:100};
 const first=await graph.invoke({task:"x",repoPath:root,autoApprovePlan:true,maxIterations:1},config);
 const base=git("rev-parse","HEAD");
 const sha=git("commit-tree",first.ci!.tree,"-p",base,"-m","first");
 const failed={action:"failed",version:first.ci!.version,sha,url:"https://ci.example/job/1",confirmed:true};
 expect(CiChoice.safeParse(failed).success).toBe(false);
 const log="AssertionError: expected export to be true";
 const resume=(choice:object)=>graph.invoke(new Command({resume:choice}),config);
 const stop=await resume({...failed,log});
 expect(stop.ci?.status).toBe("failed");
 expect(codex.calls).toHaveLength(2);
 const retry=await resume({action:"continue",instructions:"Fix reported assertion",extraIterations:1});
 expect(codex.calls.at(-1)?.reviewFeedback?.instructions).toContain(log);
 expect(retry.ci?.status).toBe("awaiting_ci");
 expect(retry.ci?.version).not.toBe(first.ci!.version);
 const fresh=git("commit-tree",retry.ci!.tree,"-p",base,"-m","second");
 expect(fresh).not.toBe(sha);
 const done=await resume({action:"passed",sha:fresh,version:retry.ci!.version,url:"https://ci.example/job/2",confirmed:true,
   proof:{base,testHash:first.tdd!.hash,green:true,red:"assertion"}});
 expect(done.status).toBe("DONE");
 expect(done.ci?.sha).toBe(fresh);
}));
