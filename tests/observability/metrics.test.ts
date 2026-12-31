import {expect,it} from "vitest";
import {Meter,report,usageFromOutput,type Metrics} from "../../src/observability/metrics.js";

it("8A deduplicates replay and retries, tracks coverage without silently adding zero cost",async()=>{
 let t=10;
 const data:Metrics={events:[]};
 const meter=new Meter(data,{task:{calls:2}},()=>[data],()=>{},()=>t);
 await meter.measure("agy_planner",0,async()=>{t+=5;meter.usage({tokens:27,costUsd:0.14,model:"test",priceVersion:"v1"})});
 await meter.measure("codex_worker",1,async()=>{t+=8});
 const replay=structuredClone(data);
 expect(report([data,replay])).toMatchObject({calls:2,agentMs:13,costUsd:null,tokens:null,costSamples:1,tokenSamples:1,knownCostUsd:0.14});
 expect(meter.blocked()).toMatch(/task.*calls/i);
 expect(new Meter(replay,{epic:{calls:2}},()=>[data,replay]).blocked()).toMatch(/epic.*calls/i);
 expect(usageFromOutput(JSON.stringify({type:"turn.completed",usage:{input_tokens:7,output_tokens:4}}))?.tokens).toBe(11);
 expect(usageFromOutput('{"usage":{"total_tokens":999},"summary":"from worker"}')).toBeUndefined();
});
it("8A enforces independent time, price and token ceilings before the next call",async()=>{
 const data:Metrics={events:[]};
 let t=0;
 const meter=new Meter(data,{},()=>[data],()=>{},()=>t);
 await meter.measure("agy_reviewer",2,async()=>{t+=32;meter.usage({tokens:80,model:"test",priceVersion:"v1",costUsd:0.7})});
 for(const limit of [{ms:30},{usd:0.7},{tokens:75}]){
   expect(new Meter(data,{task:limit}).blocked()).toMatch(/task/i);
 }
 expect(report([data])).toMatchObject({tokens:80,costUsd:0.7,costSamples:1});
});

it("counts a schema retry as a separate attempt and stops at the Epic cap",async()=>{
 const a:Metrics={events:[]},b:Metrics={events:[]};
 const meter=new Meter(a,{epic:{calls:2}},()=>[a,b]);
 const run=meter.runner(async()=>({exitCode:0,timedOut:false,aborted:false,durationMs:5,stderr:"",stdout:JSON.stringify({event:"result", result:{model:"fixture",usage:{total_tokens:12,cost_usd:0.001,price_version:"2026-v1"}}})}));
 await meter.measure("agy_planner",0,async()=>{
   const opts={command:"fixture",args:[],stdin:"request",cwd:".",timeoutMs:5};
   await run(opts);await run(opts);
 });
 expect(a.events.map(e=>e.attempt)).toEqual([1,2]);
 expect(report([a,b])).toMatchObject({calls:2,tokens:24,costUsd:0.002,failures:1});
 expect(new Meter(b,{epic:{calls:2}},()=>[a,b]).blocked()).toMatch(/epic calls/i);
});

it("5F reserves the last Epic call before another child can send",async()=>{
 const group:Metrics[]=[{events:[]},{events:[]}];
 const meters=group.map(data=>new Meter(data,{epic:{calls:1}},()=>group));
 let sent=0;
 const attempts=await Promise.allSettled(meters.map(m=>m.measure("clarification",0,async()=>++sent)));
 expect(sent).toBe(1);
 expect(attempts.map(r=>r.status)).toEqual(["fulfilled","rejected"]);
 expect(report(group)).toMatchObject({calls:1,costUsd:null});
});

it("extracts token usage from Claude CLI result envelope while keeping unknown costUsd undefined", () => {
  const usage = usageFromOutput(
    JSON.stringify({
      type: "result",
      usage: { input_tokens: 100, output_tokens: 50 },
    }),
  );
  expect(usage).toMatchObject({ tokens: 150 });
  expect(usage?.costUsd).toBeUndefined();
});
