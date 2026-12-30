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
      adapters.agy=new MockAgyAdapter({scenario:"approve",onClarify:async req=>{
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
    assert(await button("Send answer").isDisabled());
    assert.equal(await page.locator(".interview-card img").count(),0);
    assert(await button("Send answer").evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));
    await answer.fill("Draft one");
    await button("New task").click();
    await page.locator(".task-row").filter({hasText:"Ask for three decisions"}).first().click();
    assert.equal(await answer.inputValue(),"Draft one");
    const other=await ctx.newPage();
    await other.goto(server.baseUrl);
    await other.getByLabel("Your answer",{exact:true}).waitFor();
    await page.screenshot({path:"dist/question.png"});
    await button("Send answer").click();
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
    await button("New task").click();
    await launch("Update readme.md\nAcceptance: title matches","auto");
    await button("Approve plan").waitFor();
    await button("Approve plan").click();
    await page.getByText("Final status").waitFor();
  }finally{await ctx.close();await server.close();}
}
