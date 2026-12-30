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
