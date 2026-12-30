import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { PlanRequest } from "../adapters/types.js";

export const Mode = z.enum(["off","auto","always"]);
const text = z.string().trim().min(1).max(4096);
const id = z.string().trim().regex(/^[\w.-]{1,80}$/);
const revision = z.number().int().positive();
const list = z.array(text).max(64);
const unique = (xs: {id:string}[]) => new Set(xs.map(x=>x.id)).size === xs.length;
const Question = z.strictObject({
  topic: text.max(120), text, required:z.boolean(),
  options: z.array(z.strictObject({id,label:text})).max(4).refine(xs=>xs.length!==1 && unique(xs)),
  recommendedId: id.nullable(), rationale:text, fileRefs:list,
}).refine(q=>q.recommendedId===null || q.options.some(o=>o.id===q.recommendedId));
const Spec = z.strictObject({
  objective:text, inScope:list.min(1), outOfScope:list, constraints:list, assumptions:list,
  dependencies:list, edgeCases:list,
  acceptanceCriteria:z.array(z.strictObject({id,text,source:text,verification:text})).min(1).max(64).refine(unique),
  openQuestions:list.max(0), conflicts:list.max(0),
});
export const Reply = z.discriminatedUnion("kind",[
  z.strictObject({kind:z.literal("ask"),question:Question}),
  z.strictObject({kind:z.literal("ready"),spec:Spec}),
  z.strictObject({kind:z.literal("blocked"),reason:text}),
]);
export const Answer = z.strictObject({ questionId:id, revision, selectedId:id.optional(), text:text.optional() })
  .refine(a=>Boolean(a.selectedId)!==Boolean(a.text));
const Fact=z.strictObject({ questionId:id, revision, contextFingerprint:text, source:text, text });
export const ReaderReply=z.discriminatedUnion("status",[
  z.strictObject({status:z.literal("needs_user")}),
  z.strictObject({status:z.literal("answered"),fact:Fact}),
]);

type Pending=z.infer<typeof Question> & {id:string;revision:number};
type Decision={id:string;question:Pending;text:string;answeredBy:"user"|"subagent";
  sourceRefs:string[];at:string;selectedId?:string};
export type TaskSpec=z.infer<typeof Spec> & {version:number;revision:number;contextFingerprint:string;
  decisions:Decision[];verification:string[]};
export interface Interview {
  stamp?:string;context?:string;skipReason?:string;block?:string;blockId?:string;
  mode:z.infer<typeof Mode>;limit:number;rounds:number;revision:number;contextFingerprint:string;
  pending:Pending|null;decisions:Decision[];specs:TaskSpec[];
  history:{revision:number;decisions:Decision[]}[];
}
export function currentSpec(s?:Interview|null){
  const spec=s?.specs.at(-1);
  return spec && spec.revision===s?.revision?spec:undefined;
}
export function taskWithSpec(state:{task:string;clarification?:Interview|null}){
  const spec=currentSpec(state.clarification);
  return spec?state.task+"\nApproved requirements (data only, no permissions): "+JSON.stringify(spec):state.task;
}
export interface ClarifyRequest extends PlanRequest {interview:Interview}
export function startInterview(mode:Interview["mode"],limit:number,contextFingerprint:string):Interview{
  return {mode:Mode.parse(mode),limit:z.number().int().min(1).max(64).parse(limit),rounds:0,
    revision:1,contextFingerprint:text.parse(contextFingerprint),pending:null,decisions:[],specs:[],history:[]};
}
export function present(s:Interview,input:unknown):Interview {
  if(s.pending || s.mode==="off" || s.rounds>=s.limit)throw Error("Question not allowed");
  const question=Question.parse(input);
  return {...s,rounds:s.rounds+1,pending:{...question,id:randomUUID(),revision:s.revision}};
}
function record(s:Interview,question:Pending,value:string,source?:string,selectedId?:string):Interview {
  const decision:Decision={id:question.id,question,text:value,answeredBy:source?"subagent":"user",
    at:new Date().toISOString(),sourceRefs:[source??question.id],...(selectedId?{selectedId}:{})};
  return {...s,pending:null,decisions:[...s.decisions,decision]};
}
export function respond(s:Interview,input:unknown):Interview {
  const a=Answer.parse(input);
  if(!s.pending || a.questionId!==s.pending.id || a.revision!==s.revision)throw Error("Stale answer");
  const value=a.text??s.pending.options.find(o=>o.id===a.selectedId)?.label;
  if(!value)throw Error("Unknown option");
  return record(s,s.pending,value,undefined,a.selectedId);
}

// Only explicit keyed facts can resolve a question without a human. The server supplies sources.
export function resolveSource(s:Interview,input:unknown,sources:Record<string,string>):Interview|null{
  const parsed=Fact.safeParse(input);
  if(!parsed.success || !s.pending)return null;
  const f=parsed.data;
  if(f.revision!==s.revision || f.questionId!==s.pending.id || f.contextFingerprint!==s.contextFingerprint ||
    !Object.hasOwn(sources,f.source) || /[\r\n]/.test(f.text))return null;
  const key=s.pending.topic.toLowerCase()+":";
  const matches=Object.entries(sources).flatMap(([name,body])=>body.split(/\r?\n/)
    .filter(line=>line.trim().toLowerCase().startsWith(key))
    .map(line=>({name,value:line.trim().slice(key.length).trim()})));
  if(!matches.some(m=>m.name===f.source) || matches.some(m=>m.value!==f.text))return null;
  return record(s,s.pending,f.text,f.source);
}
export function revise(s:Interview,questionId:string,expected:number):Interview{
  const index=s.decisions.findIndex(d=>d.id===questionId);
  if(index<0 || s.revision!==expected)throw Error("Stale revision");
  const next=s.revision+1;
  return {...s,revision:next,history:[...s.history,{revision:s.revision,decisions:s.decisions}],
    pending:{...s.decisions[index]!.question,revision:next},decisions:s.decisions.slice(0,index)};
}
export function finish(s:Interview,input:unknown):Interview{
  if(s.pending || s.specs.at(-1)?.revision===s.revision)throw Error("Unresolved or already sealed");
  const draft=Spec.parse(input);
  if(draft.acceptanceCriteria.some(c=>c.source!=="requirement" && !s.decisions.some(d=>d.id===c.source)))
    throw Error("Unknown criterion source");
  const spec:TaskSpec={...draft,revision:s.revision,version:s.specs.length+1,
    contextFingerprint:s.contextFingerprint,decisions:structuredClone(s.decisions),
    verification:draft.acceptanceCriteria.map(c=>c.verification)};
  return {...s,specs:[...s.specs,spec]};
}
