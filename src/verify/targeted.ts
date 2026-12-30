import {normalizeRelativeRepoPath} from "../state/schemas.js";
import type {SubprocessRunnerFn} from "../adapters/types.js";
import {runSubprocess} from "../adapters/subprocess.js";
import path from "node:path";
import {realpath} from "node:fs/promises";

export type Targeted={file:string;attempts:number;passed:boolean;tail:string};
export async function runTargeted(
  input:{file:string;repoPath:string;affected:string[];reason:string;fix?:string},
  prior?:Targeted,run:SubprocessRunnerFn=runSubprocess,
  reserve?:(entry:Targeted)=>void,
):Promise<Targeted>{
  const file=normalizeRelativeRepoPath(input.file);
  if(!input.reason.trim() || !input.affected.includes(file) || !/^[\w./ -]+\.[cm]?[jt]sx?$/.test(file) ||
    file.startsWith("-") || file!==input.file)throw Error("Expected one affected source file and a reason");
  if(prior && (prior.file!==file || prior.passed || prior.attempts>=2 || !input.fix?.trim()))
    throw Error("Stop and report the failure. One explained retry is permitted.");
  const test=/\.(spec|test)\.[cm]?[jt]sx?$/.test(file);
  const tool=path.resolve(input.repoPath,"node_modules",test?"jest/bin/jest.js":"eslint/bin/eslint.js");
  if(reserve){
    const root=await realpath(input.repoPath);
    const absolute=path.resolve(root,file);
    if(!absolute.startsWith(root+path.sep)||await realpath(absolute)!==absolute)throw Error("Invalid affected file");
    reserve({file,attempts:(prior?.attempts??0)+1,passed:false,tail:"Result unknown. Inspect before retry."});
  }
  const result=await run({command:process.execPath,cwd:input.repoPath,timeoutMs:60000,
    args:test?[tool,"--silent","--runInBand","--runTestsByPath",file]:[tool,"--quiet","--",file]});
  return {attempts:(prior?.attempts??0)+1,file,
    passed:result.exitCode===0&&!result.timedOut&&!result.aborted,
    tail:(result.stdout+"\n"+result.stderr).trim().split(/\r?\n/).slice(-30).join("\n").slice(-3000)};
}
