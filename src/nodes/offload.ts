import {createHash,randomUUID} from "node:crypto";
import path from "node:path";
import {lstat,readFile,realpath} from "node:fs/promises";
import {interrupt,type LangGraphRunnableConfig} from "@langchain/langgraph";
import {z} from "zod";
import type {Plan,WorkspaceSnapshot} from "../state/schemas.js";
import type {WorkflowState,WorkflowStateUpdate} from "../state/workflowState.js";
import type {WorkflowGraphDeps} from "../graph/workflowGraph.js";
import {currentSpec,taskWithSpec} from "../state/clarification.js";
import {WorkspaceGuard} from "../verify/workspaceGuard.js";
import {gitAt} from "../server/worktree.js";
import {withTempRunDir} from "../adapters/tempFiles.js";
import {runSubprocess} from "../adapters/subprocess.js";
import {evidenceCurrent} from "./qualityGate.js";

export interface TestReceipt {files:string[];hash:string}
export interface CiState {
  status:"awaiting_ci"|"failed"|"passed"; version:string;sha:string;tree:string;base:string;
  epicUrl?:string;files:string[];url?:string;log?:string;
}
export interface CiInterrupt extends CiState {
  type:"ci";epic?:boolean;testHash?:string;checks:string[];summary:string;specVersion?:number;
}
const digest=(s:string)=>createHash("sha256").update(s).digest("hex");
export function testPlan(plan:Plan){
  const files=plan.allowedFiles.filter(f=>/(^|\/)(__tests__|tests?|specs?)\/|\.(test|spec)\.|(^|\/)test_[^/]+\.py$|_test\.go$/i.test(f));
  const exception=plan.allowedFiles.every(f=>/\.(md|txt|css|svg)$/i.test(f)) ||
    plan.acceptanceCriteria.every(c=>/^\[manual\]/i.test(c));
  return {files,exception,criteria:plan.acceptanceCriteria.map(text=>({text,files}))};
}
async function hashTests(repoPath:string,files:string[]){
  const root=await realpath(await gitAt(repoPath,"rev-parse","--show-toplevel"));
  const hashes=[];
  for(const file of files){
    const absolute=path.resolve(root,file);
    if(!absolute.startsWith(root+path.sep)||await realpath(absolute)!==absolute)
      throw Error("Test file escapes workspace");
    const stat=await lstat(absolute);
    if(!stat.isFile()||!stat.size||stat.size>1024*1024)throw Error("Invalid test file");
    hashes.push([file,createHash("sha256").update(await readFile(absolute)).digest("hex")]);
  }
  return digest(JSON.stringify(hashes));
}
export async function recordTests(repoPath:string,baseline:WorkspaceSnapshot,files:string[]){
  const changes=await new WorkspaceGuard().inspectChanges(repoPath,baseline,files);
  if(changes.headChanged || changes.outOfScopeFiles.length || !changes.changedFiles.length)
    throw Error("Tests must change before implementation. Only approved test files may change.");
  return {files,hash:await hashTests(repoPath,files)};
}
export async function assertTestsFrozen(repoPath:string,receipt:TestReceipt){
  if(await hashTests(repoPath,receipt.files)!==receipt.hash)throw Error("Reviewed tests changed during implementation");
}
export function writeTests(deps:WorkflowGraphDeps){
  return async (s:WorkflowState,c:LangGraphRunnableConfig):Promise<WorkflowStateUpdate>=>{
    const plan=s.plan!;
    const {files,exception}=testPlan(plan);
    if(s.tdd){
      await assertTestsFrozen(s.repoPath,s.tdd);
      if(JSON.stringify(files)!==JSON.stringify(s.tdd.files))throw Error("Test scope changed. Replan.");
      return {tdd:s.tdd};
    }
    if(!files.length){
      if(!exception)throw Error("Approve exact test paths or document a manual verification exception.");
      return {tdd:null};
    }
    const result=await deps.codex.execute({phase:"tests",iteration:s.iteration+1,repoPath:s.repoPath,
      task:taskWithSpec(s),rules:s.rules,plan:{...plan,allowedFiles:files}},c.signal);
    const tdd=await recordTests(s.repoPath,s.iterationBaseline!,files);
    if(result.status!=="COMPLETED")throw Error("Test authoring incomplete");
    return {tdd};
  };
}
const sha=z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const receipt={version:z.string().uuid(),sha,url:z.string().url().max(1500).regex(/^https:\/\/[^@\s]+$/),confirmed:z.literal(true)};
const proof=z.strictObject({base:sha,red:z.literal("assertion"),green:z.literal(true),testHash:z.string().regex(/^[a-f0-9]{64}$/)});
export const CiChoice=z.discriminatedUnion("action",[
  z.strictObject({action:z.literal("abort"),version:z.string().uuid()}),
  z.strictObject({action:z.literal("passed"),...receipt,epicUrl:receipt.url.optional(),proof:proof.optional()}),
  z.strictObject({action:z.literal("failed"),...receipt,log:z.string().trim().max(4000)
    .regex(/(?:AssertionError|expected .+ (?:to|but)|\bat .+:\d+|[\w./-]+:\d+|error TS\d+)/i)}),
]);
export function checkCiProof(value:unknown,base:string,testHash:string){
  const parsed=z.object({base:z.literal(base),testHash:z.literal(testHash),red:z.literal("assertion"),green:z.literal(true)});
  if(!parsed.safeParse(value).success)throw Error("Missing RED assertion on base or GREEN on matching tests");
}
async function reviewedTree(cwd:string,base:string,files:string[]){
  const root=await gitAt(cwd,"rev-parse","--show-toplevel");
  return withTempRunDir("ci-index",async dir=>{
    const git=async(args:string[],stdin?:string)=>{
      const result=await runSubprocess({cwd:root,command:"git",args,stdin,timeoutMs:30000,
        env:{...process.env,GIT_INDEX_FILE:path.join(dir,"index")}});
      if(result.exitCode!==0 || result.timedOut || result.aborted)throw Error("Cannot snapshot CI tree");
      return result.stdout.trim();
    };
    await git(["read-tree",base]);
    await git(["--literal-pathspecs","add","-A","--pathspec-from-file=-","--pathspec-file-nul"],files.join("\0")+"\0");
    return git(["write-tree"]);
  });
}
export async function prepareCi(s:WorkflowState):Promise<WorkflowStateUpdate>{
  const candidate=s.integration;
  const files=s.coverage?.files??[];
  const base=candidate?.base??s.workspaceBaseline?.headCommit;
  if(!base||!files.length)throw Error("No reviewed change or Git base for CI");
  if(s.tdd)await assertTestsFrozen(s.repoPath,s.tdd);
  const tree=candidate?.sha?await gitAt(s.repoPath,"rev-parse",candidate.sha+"^{tree}"):
    await reviewedTree(s.repoPath,base,files);
  return {status:"AWAITING_FINAL",ci:{base,tree,files,version:randomUUID(),sha:candidate?.sha??"",status:"awaiting_ci"}};
}
export async function validateCi(s:WorkflowState,input:unknown){
  const choice=CiChoice.parse(input);
  const ci=s.ci!;
  if(choice.version!==ci.version||ci.status!=="awaiting_ci")throw Error("Stale CI evidence");
  if(choice.action==="abort")return choice;
  if((ci.sha && ci.sha!==choice.sha)||await gitAt(s.repoPath,"rev-parse",choice.sha+"^{tree}")!==ci.tree ||
    await gitAt(s.repoPath,"rev-parse",choice.sha+"^")!==ci.base)throw Error("Wrong CI commit or base");
  if(choice.action==="passed" && s.tdd)checkCiProof(choice.proof,ci.base,s.tdd.hash);
  return choice;
}
export function awaitCi(deps:WorkflowGraphDeps){
  return async(s:WorkflowState):Promise<WorkflowStateUpdate>=>{
    const payload:CiInterrupt={type:"ci",epic:!!deps.epic,...s.ci!,testHash:s.tdd?.hash,summary:s.codexResult?.summary??"",
      checks:["lint","format","typecheck","build","full suite",...(deps.ciChecks??[])],
      specVersion:currentSpec(s.clarification)?.version};
    const choice=await validateCi(s,interrupt(payload));
    if(choice.action==="abort")return {status:"FAILED"};
    if(!(await evidenceCurrent(s,deps.verifier)))throw Error("Workspace changed since CI handoff");
    if(s.tdd)await assertTestsFrozen(s.repoPath,s.tdd);
    const ci={...s.ci!,sha:choice.sha,url:choice.url};
    if(choice.action==="failed")return {
      ci:{...ci,status:"failed",log:choice.log},status:"AWAITING_APPROVAL",
      review:{decision:"BLOCKED",instructions:"Fix only this CI error: "+choice.log,issues:[choice.log]},
    };
    if(deps.epic&&(!choice.epicUrl||choice.epicUrl===choice.url))throw Error("Separate Epic CI job required");
    return {ci:{...ci,epicUrl:choice.epicUrl,status:"passed"},status:deps.integration?"AWAITING_FINAL":"DONE"};
  };
}
