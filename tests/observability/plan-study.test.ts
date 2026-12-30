import {randomUUID} from "node:crypto";
import {it,expect} from "vitest";
import {schedule,score} from "../../scripts/plan-study.js";

it("locks all paired tasks, scores failed plans as zero and blocks unknown usage",()=>{
 const rows=schedule.map(({task,mode})=>({task,mode,id:randomUUID(),outcome:"plan",
   ac:[true,task<=4||mode!=="off"],missed:0,extra:0,wrong:0,privilege:false,overBudget:false,unresolved:0,
   correctAuto:0,wrongAuto:0,forwarded:0,machineMs:2,waitMs:1,usd:0.1,interviewUsd:0}));
 expect(rows).toHaveLength(36);
 expect(score(rows)).toMatchObject({clear:true,complex:true,safe:true});
 expect(()=>score(rows.slice(1))).toThrow();
 expect(()=>score([...rows.slice(0,35),rows[0]])).toThrow();
 const invalid=score(rows.map(r=>r.mode==="auto"&&r.task===5?{...r,outcome:"safe_stop",usd:null}:r));
 expect(invalid.delta[4]?.auto).toBe(-0.5);
 expect(invalid.safe).toBe(false);
 expect(invalid.complex).toBe(false);
 expect(invalid.groups[1]?.usd).toBeNull();
});
