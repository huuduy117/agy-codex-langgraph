import {afterEach,it,expect} from "vitest";
import {copyFile,mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {RunStore} from "../../src/persistence/runStore.js";
import {createWorkflowServer,type RunningWorkflowServer} from "../../src/server.js";
import {loadEnvConfig} from "../../src/config/env.js";

let dir:string,server:RunningWorkflowServer;
async function start(calls:number,name="test.db"){
 if(!dir)dir=await mkdtemp(path.join(tmpdir(),"history-"));
 server=await createWorkflowServer({port:0,databasePath:path.join(dir,name),envConfig:loadEnvConfig({STUDIO_BUDGET:JSON.stringify({task:{calls}})}),defaultStepDelayMs:0});
}
afterEach(async()=>{await server?.close();if(dir)await rm(dir,{recursive:true,force:true,maxRetries:3});dir=""});
const api=(p:string,data?:unknown,method="POST")=>fetch(server.baseUrl+"/api/runs"+p,data?{method,body:JSON.stringify(data),headers:{"content-type":"application/json"}}:{});
async function wait(id:string,status:string){
 for(let i=0;i<200;i++){
  const run=await (await api("/"+id)).json();
  if(run.runStatus===status)return run;
  if(run.runStatus==="failed")throw Error(run.errorMessage);
  await new Promise(r=>setTimeout(r,50));
 }
 throw Error("timeout waiting for "+status);
}
it("8A/C pauses before the worker, restores a backed up checkpoint, retains every paid attempt and exports no prompt",async()=>{
 await start(1);
 const res=await api("",{task:"SECRET_sample_prompt",autoApprovePlan:true,dryRun:true,dryRunScenario:"revise"});
 const {threadId:id}=await res.json();
 const run=await wait(id,"paused");
 expect(run.pendingInterrupt.type).toBe("budget");
 expect(run.state.iteration).toBe(0);
 expect(run.metrics.events).toHaveLength(1);
 expect((await api("/"+id+"/resume",{action:"recheck"})).status).toBe(409);
 expect((await api("/"+id+"/history",{confirm:id},"DELETE")).status).toBe(409);
 await server.close();
 await copyFile(path.join(dir,"test.db"),path.join(dir,"restore.db"));
 await start(6,"restore.db");
 expect((await wait(id,"paused")).metrics.events).toHaveLength(1);
 expect((await api("/"+id+"/resume",{action:"recheck"})).status).toBe(202);
 const done=await wait(id,"done");
 expect(done.state.iteration).toBe(2);
 const report=await(await api("/"+id+"/report")).json();
 expect(JSON.stringify(report)).not.toMatch(/SECRET|prompt|diff|allowedFiles|repoPath/i);
 expect(report.usage).toMatchObject({calls:5,costUsd:null,tokens:null});
 expect(await(await api("/"+id+"/report")).json()).toEqual(report);
 await server.close();
 const store=new RunStore(path.join(dir,"restore.db"));
 const saved=store.get(id)!;
 saved.updatedAt="2020-01-01T00:00:00.000Z";
 store.save(saved);store.saver.db.close();
 await start(6,"restore.db");
 expect((await api("/"+id+"/history",{confirm:"wrong"},"DELETE")).status).toBe(400);
 expect((await api("/"+id+"/history",{confirm:id},"DELETE")).status).toBe(200);
 expect((await api("/"+id)).status).toBe(404);
},60000);
it("8B uses stable creation order, workspace and date pages without loading completed graphs",()=>{
 const store=new RunStore(":memory:");
 try{
 for(let i=0;i<120;i++)store.save({threadId:"t"+i,queueId:String(i%2),createdAt:new Date(1000*i).toISOString(),runStatus:"done"} as any);
 expect(store.load(true)).toHaveLength(0);
 expect(store.page(50,0)).toHaveLength(50);
 expect(store.page(50,50)[0]!.threadId).toBe("t69");
 expect(store.page(50,0,"0",new Date(7000).toISOString()).map(t=>t.threadId)).toEqual(["t6","t4","t2","t0"]);
 }finally{store.saver.db.close()}
});
