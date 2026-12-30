import assert from "node:assert/strict";
import type {Browser} from "playwright";
import {createWorkflowServer} from "../src/server.js";
import {createAdapters} from "../src/adapters/factory.js";
import {MockAgyAdapter} from "../src/adapters/mockAdapters.js";

export async function exerciseClarification(browser:Browser){
  const server=await createWorkflowServer({port:0,databasePath:":memory:",defaultStepDelayMs:0,
    adapterFactory:(cfg,opts)=>{
      const adapters=createAdapters(cfg,{...opts,dryRun:true});
      const base=new MockAgyAdapter();
      adapters.agy=new MockAgyAdapter({scenario:"approve",onReadRequirement:({task,interview})=>
        task==="Choice0: explicit" && interview.pending?.topic==="Choice0"?
          {status:"answered",fact:{questionId:interview.pending.id,revision:interview.revision,
            contextFingerprint:interview.contextFingerprint,source:"requirement",text:"explicit"}}:
          {status:"needs_user"},onClarify:async req=>{
        if(req.task==="missing")throw Error("no skill");
        const n=req.interview.decisions.length;
        if(n===3)return base.clarify(req);
        return {kind:"ask",question:{topic:"Choice"+n,text:"Decision "+(n+1)+" <img src=x> "+ "Long prompt ".repeat(28),
          required:true,options:n===0?[{id:"a",label:"Alpha"},{id:"b",label:"Beta"}]:[],
          recommendedId:n===0?"a":null,rationale:"Choose required behavior",fileRefs:["requirements.md"]}};
      }});
      return adapters;
    }});
  const ctx=await browser.newContext({viewport:{width:1366,height:768},reducedMotion:"reduce"});
  const page=await ctx.newPage();
  page.setDefaultTimeout(15000);
  const button=(name:string)=>page.getByRole("button",{name,exact:true});
  const answer=page.getByLabel("Your answer",{exact:true});
  const launch=async(task:string,mode="always")=>{
    await page.getByLabel("Workflow task prompt").fill(task);
    await page.getByLabel("Clarification mode").selectOption(mode);
    await button("Launch workflow run").click();
  };
  try{
    await page.goto(server.baseUrl);
    await launch("Ask for three decisions");
    await answer.waitFor();
    await button("Expand interview").click();
    await page.locator(".react-flow__node[data-id=agy_planner]").waitFor();
    await button("Shrink interview").click();
    assert(await button("Send answer").isDisabled());
    assert.equal(await page.locator(".interview-card img").count(),0);
    assert(await button("Send answer").evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));
    await answer.fill("Draft one");
    await button("New task").click();
    await page.locator(".task-row").filter({hasText:"Ask for three decisions"}).first().click();
    assert.equal(await answer.inputValue(),"Draft one");
    await page.route("**/resume",route=>route.fulfill({status:409,json:{error:"Stale question"}}),{times:1});
    await button("Send answer").click();
    await page.getByText(/Stale question/).first().waitFor();
    assert.equal(await answer.inputValue(),"Draft one");
    const other=await ctx.newPage();
    await other.goto(server.baseUrl);
    await other.getByLabel("Your answer",{exact:true}).waitFor();
    await page.screenshot({path:"dist/question.png"});
    await button("Send answer").dblclick();
    await other.getByText("Decision 2",{exact:false}).first().waitFor();
    await other.close();
    await answer.fill("second");
    await button("Send answer").click();
    await page.getByText("Decision 3",{exact:false}).first().waitFor();
    await button("Edit answer 1").click();
    await button("Confirm revision").click();
    await page.getByText("Question 3/8",{exact:false}).first().waitFor();
    await page.setViewportSize({width:1920,height:1080});
    for(const [i,value] of ["changed","confirmed","final"].entries()){
      await page.locator(".interview-card strong").filter({hasText:"Decision "+(i+1)}).first().waitFor();
      await answer.fill(value);
      await answer.press("Control+Enter");
    }
    await button("Approve plan").waitFor();
    await page.getByText(/Specification v1/).first().waitFor();
    await page.screenshot({path:"dist/specification.png"});
    await button("Approve plan").click();
    await page.getByText("Final status").waitFor();
    await button("New task").click();
    await launch("missing");
    await page.getByText(/AGY clarification failed/).first().waitFor();
    await button("Abort interview").click();
    await button("Next task").waitFor();
    await button("Resume queue").click();
    await button("Resume queue").waitFor({state:"hidden"});
    await button("New task").click();
    await launch("Update readme.md\nAcceptance: title matches","auto");
    await button("Approve plan").waitFor();
    await button("Approve plan").click();
    await page.getByText("Final status").waitFor();
    await button("New task").click();
    await page.route("**/api/runs",route=>{
      if(route.request().method()!=="POST")return route.continue();
      return route.continue({postData:JSON.stringify({...route.request().postDataJSON(),clarificationMaxRounds:1})});
    });
    await launch("Choice0: explicit");
    await page.getByText("Question limit reached",{exact:true}).waitFor();
    await page.locator(".interview-decision").filter({hasText:"subagent"}).waitFor();
    await button("Abort interview").click();
    await button("Next task").waitFor();
    // Render a synthetic manual handoff without publishing commits or contacting a provider.
    const {runs}=await (await page.request.get(server.baseUrl+"/api/runs")).json();
    const run=runs.find((r:{task:string})=>r.task==="Ask for three decisions");
    const ci={type:"ci",status:"awaiting_ci",version:"v1",tree:"a".repeat(40),base:"b".repeat(40),
      sha:"c".repeat(40),testHash:"d".repeat(64),files:["x.ts","x.test.ts"],summary:"Change behavior",checks:["lint","tests"]};
    const sample={...run,runStatus:"paused",activeNode:"await_ci",updatedAt:"2099-01-01T00:00:00.000Z",
      state:{...run.state,ci,tdd:{files:["x.test.ts"],hash:ci.testHash}},pendingInterrupt:ci};
    const handoff=await ctx.newPage();
    handoff.setDefaultTimeout(12000);
    await handoff.route("**/api/runs",route=>route.fulfill({json:{runs:[sample]}}));
    await handoff.goto(server.baseUrl);
    await handoff.getByLabel("CI run URL").fill("https://ci.example/job/42");
    await handoff.getByLabel("CI failed").check();
    await handoff.getByLabel(/I checked the error/).check();
    const report=handoff.getByRole("button",{name:"Report failure"});
    assert(await report.isDisabled());
    await handoff.getByLabel("CI error").fill("x.ts:15 expected true");
    await handoff.getByLabel(/I checked the error/).check();
    assert(await report.isEnabled());
    await handoff.screenshot({path:"dist/handoff.png"});
  }finally{await ctx.close();await server.close();}
}
