import {getConfig} from "@langchain/langgraph";
import {createHash,randomUUID} from "node:crypto";
import {interrupt} from "@langchain/langgraph";
import {z} from "zod";
import type {AdapterBundle,SubprocessRunnerFn} from "../adapters/types.js";

const limits=z.object({calls:z.number().int().positive().optional(),ms:z.number().int().positive().optional(),tokens:z.number().int().positive().optional(),usd:z.number().finite().positive().optional()}).strict();
export const BudgetSchema=z.object({task:limits.optional(),epic:limits.optional()}).strict();
type Budget=z.infer<typeof BudgetSchema>;
export interface BudgetInterrupt {type:"budget";reason:string;node:string}
type Usage={model?:string;tokens?:number;costUsd?:number;priceVersion?:string};
type Node="agy_planner"|"codex_worker"|"agy_reviewer"|"verify_node"|"integration"|"clarification"|"requirements";
type Attempt=Usage & {id:string;node:Node;iteration:number;attempt:number;start:number;retryConfirmed?:boolean;durationMs?:number;ok?:boolean};
export interface Metrics {
 events:Attempt[];queueMs?:number;waitingSince?:number;waitMs?:number;
}
function nonnegative(value:unknown):value is number{return typeof value==="number"&&Number.isFinite(value)&&value>=0}
function safeLabel(value:unknown){return typeof value==="string"&&/^[\w./:-]{1,100}$/.test(value)?value:undefined}
export function usageFromOutput(stdout:string):Usage|undefined{
 // Only transport envelopes carry billing metadata. Never read model-authored response fields.
 const turns:Usage[]=[];
 for(const line of stdout.split(/\r?\n/)){
  let record;
  try{record=JSON.parse(line)}catch{continue}
  const event=record?.event==="result"?record.result:record?.type==="turn.completed"?record:null;
  const u=event?.usage;
  if(!u)continue;
  const tokens=nonnegative(u.total_tokens)?u.total_tokens:nonnegative(u.input_tokens)&&nonnegative(u.output_tokens)?u.input_tokens+u.output_tokens:undefined;
  const model=safeLabel(event.model??u.model),priceVersion=safeLabel(u.price_version);
  turns.push({tokens,model,priceVersion,costUsd:model&&priceVersion&&nonnegative(u.cost_usd)?u.cost_usd:undefined});
 }
 if(!turns.length)return;
 const last=turns.at(-1)!;
 return {...last,tokens:turns.every(t=>Number.isSafeInteger(t.tokens))?turns.reduce((n,t)=>n+t.tokens!,0):undefined,
 costUsd:turns.every(t=>t.costUsd!==undefined&&t.model===last.model&&t.priceVersion===last.priceVersion)?turns.reduce((n,t)=>n+t.costUsd!,0):undefined};
}
export function uncertain(data?:Metrics){
 return data?.events.find(e=>e.durationMs===undefined&&!e.retryConfirmed&&e.node!=="verify_node"&&e.node!=="integration")?.id;
}
export function report(records:Metrics[]){
 const events=[...new Map(records.flatMap(r=>r.events.map(e=>[e.id,e] as const))).values()];
 const agents=events.filter(e=>e.node!=="verify_node"&&e.node!=="integration");
 const calls=agents.length,costSamples=agents.filter(e=>e.costUsd!==undefined).length,tokenSamples=agents.filter(e=>e.tokens!==undefined).length;
 const knownCostUsd=agents.reduce((sum,e)=>sum+(e.costUsd??0),0);
 const duration=(list:Attempt[])=>list.reduce((n,e)=>n+(e.durationMs??0),0);
 return {calls,costSamples,tokenSamples,knownCostUsd:costSamples?knownCostUsd:null,
  costUsd:calls&&calls===costSamples?knownCostUsd:null,
  tokens:calls&&calls===tokenSamples?agents.reduce((sum,e)=>sum+e.tokens!,0):null,
  agentMs:duration(agents),verifyMs:duration(events.filter(e=>e.node==="verify_node")),integrationMs:duration(events.filter(e=>e.node==="integration")),
  queueMs:records.reduce((sum,r)=>sum+(r.queueMs??0),0),waitMs:records.reduce((sum,r)=>sum+(r.waitMs??0),0),
  incomplete:events.filter(e=>e.durationMs===undefined).length,
  failures:events.filter(e=>e.ok===false).length};
}
export class Meter{
 private current?:Attempt;
 private sent=false;
 constructor(readonly data:Metrics,private readonly budget:Budget={},private readonly group=()=>[data],private readonly save=()=>{},private readonly clock=Date.now,private readonly models:Partial<Record<Node,string|null>>={},private readonly results?:ReturnType<import("../persistence/runStore.js").RunStore["results"]>){}
 blocked(){
  for(const scope of ["task","epic"] as const){
   const cap=this.budget[scope];if(!cap)continue;
   const stats=report(scope==="task"?[this.data]:this.group());
   if(cap.calls&&stats.calls>=cap.calls)return scope+" calls limit reached";
   if(cap.ms&&stats.agentMs+stats.verifyMs+stats.integrationMs>=cap.ms)return scope+" ms limit reached";
   if(cap.tokens&&stats.calls&&(stats.tokens===null||stats.tokens>=cap.tokens))return scope+" tokens unavailable or exhausted";
   if(cap.usd&&stats.calls&&(stats.costUsd===null||stats.costUsd>=cap.usd))return scope+" USD unavailable or exhausted";
  }
 }
 private begin(node:Node,iteration:number){
  if(node!=="verify_node"&&node!=="integration"){
   const reason=this.blocked();
   if(reason){
    const payload:BudgetInterrupt={type:"budget",reason,node};
    interrupt(payload);
    throw Error("Budget still exhausted");
   }
  }
  this.current={id:randomUUID(),node,iteration,attempt:this.data.events.filter(e=>e.node===node&&e.iteration===iteration).length+1,start:this.clock(),model:safeLabel(this.models[node])};
  this.data.events.push(this.current);
  this.save();
  this.sent=false;
 }
 usage(u:Usage){
   const e=this.current;
   if(!e)return;
   e.model=safeLabel(u.model)??e.model;
   if(nonnegative(u.tokens)&&Number.isSafeInteger(u.tokens))e.tokens=u.tokens;
   if(nonnegative(u.costUsd)&&e.model&&safeLabel(u.priceVersion)){e.costUsd=u.costUsd;e.priceVersion=u.priceVersion;}
 }
 private end(ok:boolean,key?:string,value?:unknown){
  const e=this.current;if(!e)return;
  e.durationMs=Math.max(0,this.clock()-e.start);e.ok=ok;this.current=undefined;
  if(key)this.results!.put(key,e.id,value,this.save);
  else this.save();
 }
 async measure<T>(node:Node,iteration:number,fn:()=>Promise<T>,request?:unknown):Promise<T>{
  // Namespace includes the durable LangGraph task ID. Equal prompts in later steps are distinct calls.
  const ns=this.results&&request?getConfig()?.configurable?.checkpoint_ns:undefined;
  const key=ns?createHash("sha256").update(JSON.stringify([ns,node,iteration,request])).digest("hex"):undefined;
  if(key){
   const cached=this.results!.get(key);
   if(cached!==undefined)return cached;
  }
  this.begin(node,iteration);
  try{const value=await fn();this.end(true,key,value);return value;}
  catch(error){this.end(false);throw error}
 }
 runner(run:SubprocessRunnerFn):SubprocessRunnerFn{
  return async request=>{
   const event=this.current;
   if(!event||request.stdin===undefined||event.node==="verify_node")return run(request);
   if(this.sent){
    this.end(false);
    this.begin(event.node,event.iteration);
   }
   this.sent=true;
   const result=await run(request);
   const usage=usageFromOutput(result.stdout);
   if(usage)this.usage(usage);
   return result;
  }
 }
 adapters(a:AdapterBundle):AdapterBundle{
  const reviewer=a.agyReviewer??a.agy;
  const agy:AdapterBundle["agy"]={name:a.agy.name,plan:(i,s)=>this.measure("agy_planner",0,()=>a.agy.plan(i,s),i),
   clarify:a.agy.clarify?(i,s)=>this.measure("clarification",0,()=>a.agy.clarify!(i,s),i):undefined,
   readRequirement:a.agy.readRequirement?(i,s)=>this.measure("requirements",0,()=>a.agy.readRequirement!(i,s),i):undefined,
   review:(i,s)=>this.measure("agy_reviewer",i.iteration,()=>reviewer.review(i,s),i)};
  return {agy,agyReviewer:agy,codex:{name:a.codex.name,execute:(i,s)=>this.measure("codex_worker",i.iteration,()=>a.codex.execute(i,s),i)},
   verifier:{captureBaseline:p=>a.verifier.captureBaseline(p),verify:(i,s)=>this.measure("verify_node",i.iteration,()=>a.verifier.verify(i,s))}};
 }
}
