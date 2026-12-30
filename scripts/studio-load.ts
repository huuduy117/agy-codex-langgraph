import assert from "node:assert/strict";
import {mkdir,copyFile,stat,writeFile} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {RunStore} from "../src/persistence/runStore.js";
import {loadEnvConfig} from "../src/config/env.js";
import {createWorkflowServer,type RunSnapshot} from "../src/server.js";
import {workspaceKey} from "../src/server/runQueue.js";

export async function startLoad(dir:string) {
 const db=path.join(dir,"load.sqlite");
 const saved=new RunStore(db);
 const workspaces=await Promise.all(Array.from({length:10},async (_,i)=>{
  const repoPath=path.join(dir,"workspace"+i);await mkdir(repoPath);
  return {repoPath,queueId:await workspaceKey(repoPath,true)};
 }));
 const local={model:null,effort:null};
 const seed=(i:number):RunSnapshot=>{
  const date=new Date(1700000000000+i*1000).toISOString(), queued=i>=10000;
  return {threadId:"load-"+i,...workspaces[i%10]!,createdAt:date,updatedAt:date,
   task:"Internal sample task "+i,queuePaused:i<10,runStatus:queued?"queued":i<10?"failed":"done",dryRun:true,dryRunScenario:"approve",stepDelayMs:0,autoApprovePlan:false,maxIterations:3,
   agentConfigs:{agyPlanner:local,agyReviewer:local,codexWorker:local},codexSandbox:"read-only",agentTimeoutMs:30000,verifyCommands:[],visitedNodes:[],visitedEdges:[],activeNode:null,logs:[],pendingInterrupt:null,errorMessage:null,
   state:queued?{iteration:0}:{iteration:1,diff:"unpublished-fixture ".repeat(100)}};
 };
 saved.saver.db.transaction(()=>{for(let i=0;i<10100;i++)saved.save(seed(i))})();
 saved.saver.db.close();
 const start=(databasePath=db)=>createWorkflowServer({databasePath,port:0,envConfig:loadEnvConfig({}),defaultStepDelayMs:0});
 const startup:number[]=[],reads:number[]=[];
 let server:Awaited<ReturnType<typeof start>>|undefined;
 const active=async()=>{
  const data=await(await fetch(server!.baseUrl+"/api/runs?active=1")).json();
  return data.runs as RunSnapshot[];
 };
 const read=async(i:number)=>{
   const begin=performance.now();
   const response=await fetch(server!.baseUrl+"/api/runs?limit=50&offset="+(i*79%9900));
   const rows=(await response.json()).runs;
   assert.equal(rows.length,50);
   assert.equal(new Set(rows.map((r:RunSnapshot)=>r.threadId)).size,50);
   return performance.now()-begin;
 };
 try{
  for(let i=0;i<3;i++){
    const begin=performance.now();
    server=await start();
    assert((await fetch(server.baseUrl+"/api/health")).ok);
    startup.push(performance.now()-begin);
    const rows=await active();
    assert.equal(rows.filter(r=>r.runStatus==="queued").length,100);
    assert.equal(rows.filter(r=>r.queuePaused).length,10);
    if(i<2)await server.close();
  }
  for(let i=0;i<100;i++)reads.push(await read(i));
  const p95=[...reads].sort((a,b)=>a-b)[94]!;
  assert(startup.every(n=>n<5000),"Startup "+startup);
  assert(p95<500,"p95 "+p95);
  await Promise.all(workspaces.map(async workspace=>{
    const response=await fetch(server!.baseUrl+"/api/queues/"+workspace.queueId+"/resume",{method:"POST"});
    assert.equal(response.status,200);
  }));
  let rows=await active();
  for(let i=0;i<200&&rows.filter(r=>r.runStatus==="paused").length!==10;i++){
    await new Promise(resolve=>setTimeout(resolve,50));rows=await active();
  }
  const verify=(runs:RunSnapshot[])=>{
    assert.equal(runs.length,100);
    assert.equal(new Set(runs.map(r=>r.threadId)).size,100);
    for(const ws of workspaces){
      const local=runs.filter(r=>r.queueId===ws.queueId);
      assert.equal(local.filter(r=>r.runStatus==="queued").length,9);
      const paused=local.filter(r=>r.runStatus==="paused");
      assert.equal(paused.length,1);
      assert.equal(paused[0]!.pendingInterrupt?.type,"plan_approval");
      assert.equal(paused[0]!.metrics?.events.length,1);
    }
  };
  verify(rows);
  await server!.close();
  const backup=path.join(dir,"restored.sqlite");
  await copyFile(db,backup);
  const restored=new RunStore(backup);
  assert.equal(restored.saver.db.prepare("SELECT count(*) FROM studio_runs").pluck().get(),10100);
  restored.saver.db.close();
  server=await start(backup);
  verify(await active());
  const summary={system:os.platform()+" "+os.release(),node:process.version,cpu:os.cpus()[0]?.model,ram:os.totalmem(),history:10000,queued:100,workspaces:10,restoredRows:10100,paused:10,startupMs:startup,reads:reads.length,p95Ms:p95,dbBytes:(await stat(backup)).size};
  console.log("Load smoke",summary);
  let pages=0,stop=false;
  const background=(async()=>{
   while(!stop){
    await read(pages++);
    await new Promise(resolve=>setTimeout(resolve,200));
   }
  })().then(()=>null,error=>error);
  return async()=>{
   stop=true;
   const error=await background;
   try{
    if(error)throw error;
    verify(await active());
    const result={...summary,backgroundReads:pages,peakRssBytes:process.resourceUsage().maxRSS*1024};
    await mkdir("dist/acceptance/phase8",{recursive:true});
    await writeFile("dist/acceptance/phase8/load.json",JSON.stringify(result,null,2));
    console.log("Load verification",result);
   }finally{await server!.close();}
  };
 }catch(error){await server?.close();throw error}
}
