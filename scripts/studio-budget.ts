import assert from "node:assert/strict";
import {createWorkflowServer} from "../src/server.js";
import {loadEnvConfig} from "../src/config/env.js";
import type {Page} from "playwright";
import path from "node:path";
export async function exerciseBudget(page:Page,dir:string){
 const start=(calls:number,port=0)=>createWorkflowServer({port,defaultStepDelayMs:0,databasePath:path.join(dir,"budget.db"),envConfig:loadEnvConfig({STUDIO_BUDGET:JSON.stringify({task:{calls}})})});
 let server=await start(1);
 try{
  const id=(await(await fetch(server.baseUrl+"/api/runs",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({dryRun:true,task:"Sample budget task",autoApprovePlan:true,dryRunScenario:"revise"})})).json()).threadId;
  const api=server.baseUrl+"/api/runs/"+id;
  await page.goto(server.baseUrl);
  const resume=page.getByRole("button",{name:"Recheck budget"});
  await resume.waitFor();
  await page.reload();await resume.waitFor();
  assert.equal((await(await fetch(api+"/report")).json()).usage.calls,1);
  await page.screenshot({path:"dist/budget.png"});
  const port=server.port;
  await server.close();
  server=await start(6,port);
  await page.reload();
  await resume.click();
  await page.getByText("Final status").waitFor();
  for(const name of ["Runs","Checks"]){
   await page.getByRole("tab",{name:new RegExp(name)}).click();
   await page.getByTestId("usage").getByText(/5 calls/).waitFor();
  }
  const result=await(await fetch(api+"/report")).json();
  assert.equal(result.usage.calls,5);
  assert.equal(result.usage.costUsd,null);
  assert.equal(result.questions,0);
  assert.equal(result.usage.incomplete,0);
  assert(result.usage.waitMs>0);
  assert(!JSON.stringify(result).includes("Sample budget task"));
  await page.screenshot({path:"dist/budget-resumed.png"});
 }finally{await server.close()}
}
