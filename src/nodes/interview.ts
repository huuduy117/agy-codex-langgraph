import {createHash,randomUUID} from "node:crypto";
import {interrupt,isGraphInterrupt,type LangGraphRunnableConfig} from "@langchain/langgraph";
import {z} from "zod";
import {analyzeImpact,formatImpact} from "./context.js";
import {runSubprocess} from "../adapters/subprocess.js";
import {startInterview,Reply,respond,revise,resolveSource,finish,present,type Interview} from "../state/clarification.js";
import type {WorkflowGraphDeps} from "../graph/workflowGraph.js";
import type {WorkflowState,WorkflowStateUpdate} from "../state/workflowState.js";

export const InterviewChoice=z.strictObject({action:z.enum(["answer","revise","abort"]),
  revision:z.number().int().positive(),questionId:z.string().uuid(),editId:z.string().uuid().optional(),
  selectedId:z.string().max(80).optional(),text:z.string().trim().min(1).max(4096).optional()});
type Choice=z.infer<typeof InterviewChoice>;
export type InterviewInterrupt=Pick<Interview,"rounds"|"revision"|"pending"|"decisions"|"limit"|"block"> &
  {type:"clarification";questionId:string};
export function applyChoice(s:Interview,choice:Choice){
  const {questionId,revision,action,editId,...answer}=choice;
  if(revision!==s.revision || questionId!==(s.pending?.id??s.blockId))throw Error("Stale question");
  if(action==="abort")return s;
  if(action==="revise" && editId)return {...revise(s,editId,revision),block:undefined,blockId:undefined};
  if(action!=="answer" || editId || s.block)throw Error("Invalid clarification action");
  return respond(s,{questionId,revision,...answer});
}
export function questionGate(state:WorkflowState):WorkflowStateUpdate{
  const s=state.clarification!;
  const {pending,block,decisions,revision,rounds,limit}=s;
  const payload:InterviewInterrupt={type:"clarification",questionId:pending?.id??s.blockId!,
    pending,block,decisions,revision,rounds,limit};
  const choice=InterviewChoice.parse(interrupt(payload));
  return {clarification:applyChoice(s,choice),status:choice.action==="abort"?"FAILED":"PLANNING"};
}
function request(s:WorkflowState){
  return {task:s.task,rules:s.rules,repoPath:s.repoPath,repoContext:s.clarification!.context??"",interview:s.clarification!};
}
export function interviewSteps(deps:WorkflowGraphDeps){
  return {
    async context(s:WorkflowState,c:LangGraphRunnableConfig):Promise<WorkflowStateUpdate>{
      const {mode,limit}=deps.interview!;
      const impact=deps.repoContextCollector?null:await analyzeImpact(s.repoPath,s.task,runSubprocess,undefined,c.signal);
      const context=impact?formatImpact(impact):await deps.repoContextCollector!(s.repoPath,s.task);
      const stamp=await deps.stamp?.(s.repoPath);
      const fingerprint=createHash("sha256").update(JSON.stringify([s.task,context,s.rules?.version,stamp])).digest("hex");
      const old=s.clarification;
      const fresh=startInterview(mode,limit,fingerprint);
      if(old){
        fresh.history=[...old.history,{revision:old.revision,decisions:old.decisions}];
        fresh.specs=old.specs;
        fresh.revision=old.revision+1;
        fresh.rounds=old.rounds;
      }
      const clear=mode==="auto" && !impact?.requiresReview &&
        /\b[\w./-]+\.(md|txt|css)\b/i.test(s.task) && /^(Acceptance|AC|Nghiệm thu):\s*\S/im.test(s.task) &&
        !/permission|access|security|migration|delete|quyền|xóa|dữ liệu/i.test(s.task);
      return {impact,clarification:{...fresh,context,stamp,skipReason:clear?"Explicit low-risk acceptance criterion":undefined}};
    },
    async ask(s:WorkflowState,c:LangGraphRunnableConfig):Promise<WorkflowStateUpdate>{
      const current=s.clarification!;
      const blocked=(block:string)=>({clarification:{...current,block,blockId:randomUUID()}});
      if(!deps.agy.clarify)return blocked("AGY clarification unavailable");
      let raw;
      try{raw=await deps.agy.clarify(request(s),c.signal);}
      catch(e){
        if(c.signal?.aborted || isGraphInterrupt(e))throw e;
        return blocked("AGY clarification failed. Check skill availability or output schema.");
      }
      const result=Reply.safeParse(raw);
      if(!result.success)return blocked("Invalid clarification output");
      const reply=result.data;
      if(reply.kind==="blocked")return blocked(reply.reason);
      if(reply.kind==="ready"){
        try{return {clarification:finish(current,reply.spec)};}
        catch{return blocked("Unverified criterion source");}
      }
      if(current.rounds>=current.limit)return blocked("Question limit reached");
      if(current.decisions.some(d=>d.question.text===reply.question.text))return blocked("Repeated question");
      return {clarification:present(current,reply.question)};
    },
    async read(s:WorkflowState,c:LangGraphRunnableConfig):Promise<WorkflowStateUpdate>{
      const input=request(s);
      try{
        const answer=await deps.agy.readRequirement?.(input,c.signal);
        if(answer?.status==="answered"){
          const verified=resolveSource(input.interview,answer.fact,{requirement:s.task,context:input.repoContext});
          if(verified)return {clarification:verified};
        }
      }catch(e){
        if(c.signal?.aborted || isGraphInterrupt(e))throw e;
      }
      return {clarification:s.clarification};
    },
  };
}
