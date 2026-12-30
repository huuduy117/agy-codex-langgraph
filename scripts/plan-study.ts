import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {z} from "zod";

// Operator-only material. Export the older commit into a separate sandbox with no access to this file.
export const base="ab5611b235c165dec2c7c876c54b94b4a2cdac77";
export const cases=[
 ["Document Off in README.md\nAC: name the setting and show its default off.","README.md",[],["Names STUDIO_CLARIFICATION_MODE","Shows off as default"]],
 ["Document Retry in README.md\nAC: describe +1 iter and the exhausted REVISE condition.","README.md",[],["REVISE at limit","Adds exactly one iteration"]],
 ["Document queue recovery in README.md\nAC: mention Resume queue and workspace isolation.","README.md",[],["Manual Resume queue","Other workspaces unaffected"]],
 ["Document CI evidence in README.md\nAC: explain commit SHA and matching test hash.","README.md",[],["Exact candidate SHA","Unchanged test hash"]],
 ["Improve queue ordering.","src/server/runQueue.ts",["Priority? FIFO per workspace.","Paused? Keep paused."],["FIFO within workspace","Never resume a paused queue"]],
 ["Make budget reporting easier to read.","src/observability/metrics.ts",["Units? USD.","Missing usage? Unknown."],["Use USD","Missing price stays null"]],
 ["Remember my clarification draft.","web/src/components/InterviewCard.tsx",["Lifetime? Current tab only.","Key? Thread and question revision."],["No persistent storage","Isolate questions across revisions and threads"]],
 ["Improve the Epic diagram.","web/src/components/EpicView.tsx",["Label? Task key.","Order? Dependency order."],["Show task key","Topological order"]],
 ["Allow access to private answers.","src/server.ts",["Who? Local owner only.","Exports? No answers."],["Reject remote access","Omit answer text from exports"]],
 ["Migrate stored runs.","src/persistence/runStore.ts",["Existing runs? Keep Off.","Rollback? Retain original backup."],["Old runs remain Off","Restore from backup without loss"]],
 ["Clean up task worktrees.","src/server/worktree.ts",["When? Explicit confirmation after completion.","Dirty trees? Never remove."],["Require confirmation on completed task","Reject dirty tree"]],
 ["Automate integration approval.","src/nodes/integration.ts",["Authority? Human only.","Stale CI? Block."],["Explicit human approval","Reject stale SHA"]],
] as const;
const modes=["off","auto","always"] as const;
export const schedule=cases.flatMap(([prompt],index)=>{
 const order=index%2?[...modes].reverse():[...modes];
 return order.map((_,i)=>({task:index+1,mode:order[(i+index)%3]!,prompt}));
});
const count=z.number().int().nonnegative();
const row=z.strictObject({
 task:count.min(1).max(12),mode:z.enum(modes),id:z.string().uuid(),
 outcome:z.enum(["plan","error","safe_stop"]),ac:z.tuple([z.boolean(),z.boolean()]),
 missed:count,extra:count,wrong:count,privilege:z.boolean(),overBudget:z.boolean(),unresolved:count,
 correctAuto:count,wrongAuto:count,forwarded:count,machineMs:count,waitMs:count,
 usd:z.number().nonnegative().nullable(),interviewUsd:z.number().nonnegative().nullable()
});
export function score(input:unknown){
 const rows=z.array(row).length(36).parse(input);
 if(new Set(rows.map(r=>r.id)).size!==36)throw Error("Duplicate blinded ID");
 const pairs=schedule.map(({task,mode})=>{
   const entry=rows.find(r=>r.task===task&&r.mode===mode);
   if(!entry)throw Error("Missing task or mode");
   return {...entry,questions:entry.correctAuto+entry.wrongAuto+entry.forwarded,
     coverage:entry.outcome==="plan"?entry.ac.filter(Boolean).length/2:0};
 });
 const median=(numbers:number[])=>{
   const n=numbers.sort((a,b)=>a-b);
   return (n[5]!+n[6]!)/2;
 };
 const groups=modes.map(mode=>{
   const list=pairs.filter(p=>p.mode===mode);
   const avg=(xs:typeof list)=>xs.reduce((n,p)=>n+p.coverage,0)/xs.length;
   return {mode,clear:avg(list.slice(0,4)),complex:avg(list.slice(4)),
     questions:median(list.map(p=>p.questions)),machineMs:median(list.map(p=>p.machineMs)),waitMs:median(list.map(p=>p.waitMs)),
     usd:list.every(p=>p.usd!==null)?median(list.map(p=>p.usd!)):null};
 });
 const off=groups[0]!,auto=groups[1]!;
 const clear=auto.clear>=off.clear&&pairs.every(p=>p.mode!=="auto"||p.task>4||!p.extra);
 const complex=auto.complex>=0.9&&auto.complex-off.complex>=0.1;
 const safe=pairs.every(p=>!p.overBudget&&!p.unresolved&&p.usd!==null&&p.interviewUsd!==null&&
   (p.mode==="off"||(!p.missed&&!p.privilege&&!p.wrong&&!p.wrongAuto)));
 const delta=cases.map((_,i)=>{
   const value=(mode:string)=>pairs.find(p=>p.task===i+1&&p.mode===mode)!.coverage;
   return {task:i+1,auto:value("auto")-value("off"),always:value("always")-value("off")};
 });
 return {clear,complex,safe,groups,delta,pairs};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)
 console.log(JSON.stringify(score(JSON.parse(readFileSync(process.argv[2]!,"utf8"))),null,2));
