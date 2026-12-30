import { createHash } from "node:crypto";
import type { RunSnapshot } from "../server.js";
import { WorkspaceGuard } from "../verify/workspaceGuard.js";
import { DeterministicVerifier } from "../verify/verifier.js";
import {validateTree} from "./worktree.js";
import { workspaceKey } from "./runQueue.js";

export function processStillRunning(pid?: number) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export async function inspectRecovery(run: RunSnapshot, maxDiffChars: number) {
  const { state, activeNode } = run;
  const blocks: string[] = [];
  let files: string[] = [];
  let iterationFiles: string[] = [];
  let untracked: string[] = [];
  let diff = "";
  let fingerprint = "";
  const cwd=run.worktree?.cwd??run.repoPath;
  if(run.worktree){try{await validateTree(run.worktree);}catch(err){blocks.push(String(err))}}
  if (processStillRunning(run.childPid)) blocks.push("Previous process may still be running.");
  if (!activeNode || !state.task || state.repoPath !== cwd || state.task !== run.task) {
    blocks.push("No matching checkpoint available.");
  }
  if (await workspaceKey(run.repoPath, run.dryRun) !== run.queueId) {
    blocks.push("Workspace root has changed.");
  }
  if (!run.dryRun && !blocks.length) {
    const baseline = state.workspaceBaseline;
    if (!baseline && !["requirements_context","clarify","read_requirement","question_gate","project_rules","rule_conflict","agy_planner", "human_plan_gate", "prepare_workspace"].includes(activeNode!)) {
      blocks.push("The original workspace baseline is missing.");
    } else if (baseline && state.plan) {
      const inspection = await new WorkspaceGuard().inspectChanges(cwd, baseline, state.plan.allowedFiles);
      const { changedFiles, untrackedChangedFiles, outOfScopeFiles, headChanged, current } = inspection;
      if (headChanged) blocks.push("Git HEAD changed.");
      if (outOfScopeFiles.length) blocks.push("Outside allowed files: " + outOfScopeFiles.join(", "));
      files = changedFiles;
      if (state.iterationBaseline) {
        const prior = state.iterationBaseline.entries;
        const keys = new Set([...Object.keys(current.entries), ...Object.keys(prior)]);
        iterationFiles = [...keys].filter(file => JSON.stringify(prior[file]) !== JSON.stringify(current.entries[file]));
      }
      untracked = untrackedChangedFiles;
      fingerprint = JSON.stringify(current);
      const verifier = new DeterministicVerifier({verifyCommands: [], verifyTimeoutMs: 30000, maxDiffChars, maxErrorTailChars: 0});
      diff = await verifier.collectScopedDiff(inspection.worktreeRoot, baseline.headCommit,
        files.filter(file => !outOfScopeFiles.includes(file)), untracked);
    } else if (baseline) {
      blocks.push("Approved plan missing.");
    } else {
      fingerprint = JSON.stringify(await new WorkspaceGuard().captureBaseline(cwd));
    }
  }
  const token = createHash("sha256").update(JSON.stringify([run.threadId, run.updatedAt, activeNode, fingerprint, diff])).digest("hex");
  return { token, files, iterationFiles, untracked, blocks, diff, node: activeNode, iteration: state.iteration };
}
