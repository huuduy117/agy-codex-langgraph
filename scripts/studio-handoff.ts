import assert from "node:assert/strict";
import path from "node:path";
import {writeFile} from "node:fs/promises";
import {spawnSync} from "node:child_process";
import type {Browser} from "playwright";
import {createWorkflowServer} from "../src/server.js";
import {loadEnvConfig} from "../src/config/env.js";
import {MockAgyAdapter,MockCodexAdapter} from "../src/adapters/mockAdapters.js";
import {integrationFixture} from "../tests/server/integrationFixture.js";

export async function exerciseHandoff(browser:Browser,tmp:string){
  const dir=path.join(tmp,"handoff");
  const f=await integrationFixture(dir);
  const test="access.test.cjs",source="access.cjs";
  await writeFile(path.join(f.root,source),"module.exports = role => false");
  f.git("add",source);
  f.git("-c","user.name=T","-c","user.email=t@example.com","commit","-qm","broken access");
  const goal="Only admins can export";
  const codex=new MockCodexAdapter({onExecute:async input=>{
    const tests=input.phase==="tests",name=tests?test:source;
    await writeFile(path.join(input.repoPath,name),tests?
      "const a=require('node:assert/strict'), can=require('./access.cjs'); a.equal(can('admin'),true,'admin export'); a.equal(can('guest'),false)":
      "module.exports = role => role === 'admin'");
    const result=spawnSync(process.execPath,[test],{cwd:input.repoPath,encoding:"utf8"});
    if(tests){
      assert.equal(result.status,1);
      assert.match(result.stderr,/AssertionError.*admin export/);
      console.log("RED",result.stderr.split("\n").find(line=>line.includes("AssertionError")&&line.includes("admin export")));
    }else{
      assert.equal(result.status,0,result.stderr);
      console.log("GREEN",test);
    }
    return {status:"COMPLETED",summary:"access",modifiedFiles:[name]};
  }});
  const server=await createWorkflowServer({databasePath:path.join(dir,"ci.db"),port:0,offloadFixture:true,
    envConfig:loadEnvConfig(f.env),adapterFactory:(_,opts)=>({codex,verifier:opts.realVerifier!,
      agy:new MockAgyAdapter({scenario:"approve",onPlan:()=>({steps:["Fix export"],allowedFiles:[test,source],acceptanceCriteria:[goal]})})})});
  const page=await browser.newPage({viewport:{width:1366,height:768}});
  const button=(name:string)=>page.getByRole("button",{name,exact:true});
  try{
    await page.goto(server.baseUrl);
    await page.getByTestId("workspace-switcher-trigger").click();
    await page.getByLabel("New workspace path").fill(f.root);
    await page.getByTestId("add-workspace-submit").click();
    await page.getByLabel("Execution mode").selectOption("cli");
    await page.getByLabel("Clarification mode").selectOption("always");
    await page.getByLabel("Max iterations").selectOption("1");
    await page.getByLabel("Workflow task prompt").fill("Fix access.cjs");
    page.once("dialog",dialog=>dialog.message().endsWith("Source workspace: "+f.root)?dialog.accept():dialog.dismiss());
    await button("Launch workflow run").click();
    await page.getByLabel("Your answer",{exact:true}).fill(goal);
    await button("Send answer").click();
    await button("Approve plan").waitFor();
    assert.equal(codex.calls.length,0);
    await button("Approve plan").click();
    await page.getByLabel("CI run URL").fill("https://ci.example/job/6H");
    assert.equal(await button("Integrate locally").count(),0);
    const current=async()=> (await (await fetch(server.baseUrl+"/api/runs")).json()).runs[0];
    const before=await current();
    assert.equal(before.pendingInterrupt.testHash,before.state.tdd.hash);
    assert.equal(before.state.iteration,1);
    assert.equal(before.state.verifyResult.passed,true);
    assert.equal(before.state.clarification.specs[0].acceptanceCriteria[0].source,before.state.clarification.decisions[0].id);
    await page.getByLabel(/I confirmed all listed checks/).check();
    await button("Confirm CI").click();
    await button("Integrate locally").click();
    await page.getByText(/Integrated locally/).first().waitFor();
    const done=await current();
    assert.equal(done.runStatus,"done");
    assert.equal(done.state.ci.sha,f.git("rev-parse","HEAD"));
    assert.equal(done.state.tdd.hash,before.state.tdd.hash);
    assert.deepEqual(codex.calls.map(c=>c.phase),["tests","implementation"]);
    await page.screenshot({path:"dist/ci-integrated.png"});
  }catch(error){
    console.error("Handoff failure",await page.locator(".hitl-error,[role=alert]").allTextContents());
    await page.screenshot({path:"dist/ci-integrated.png"});
    throw error;
  }finally{await page.close();await server.close();}
}
