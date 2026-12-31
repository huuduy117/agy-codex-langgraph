import {taskWithSpec} from "../state/clarification.js";
import { interrupt,isGraphInterrupt } from "@langchain/langgraph";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { realpath } from "node:fs/promises";
import { withTempRunDir } from "../adapters/tempFiles.js";
import { runSubprocess } from "../adapters/subprocess.js";
import type {
  ReviewerAdapter,
  SubprocessRunnerFn,
  Verifier,
} from "../adapters/types.js";
import {
  gitAt,
  installPackages,
  sourceDirty,
  validateTree,
  type TaskTree,
} from "../server/worktree.js";
import {
  FinalDecision,
  ReviewSchema,
  type VerifyResult,
  type Review,
} from "../state/schemas.js";
import type {
  WorkflowState,
  WorkflowStateUpdate,
} from "../state/workflowState.js";
import { evidenceCurrent } from "./qualityGate.js";
import { reviewPart, guardCoverage, synthesis } from "./reviewParts.js";
import { collectParts, type Coverage } from "../verify/coverage.js";

export interface Candidate {
  target: string;
  version: string;
  base: string;
  sha: string;
  dir: string;
  diff: string;
  checks?: VerifyResult;
  review?: Review;
  coverage?: Coverage;
  block?: string;
  intent?: string;
  integrated?: string;
}
export interface FinalInterrupt {
  type: "final";
  version: string;
  block?: string;
}
export interface IntegrationOptions {
  stale?: () => Promise<boolean | undefined>;
  paused?: () => boolean;
  tree: () => TaskTree;
  install?: boolean;
  runner?: SubprocessRunnerFn;
  maxDiffChars?: number;
}

async function targetHead(tree: TaskTree) {
  const { root, target } = tree;
  if ((await gitAt(root, "symbolic-ref", "HEAD")) !== "refs/heads/" + target)
    throw Error("Target branch changed");
  if (await sourceDirty(root))
    throw Error("Target has local changes. Save them before rechecking.");
  return gitAt(root, "rev-parse", "HEAD");
}

async function buildCommit(
  tree: TaskTree,
  files: string[],
  base: string,
  signal?: AbortSignal,
) {
  return withTempRunDir("studio-index", async (temp) => {
    const git = async (args: string[], stdin?: string) => {
      const result = await runSubprocess({
        command: "git",
        cwd: tree.dir,
        args,
        stdin,
        signal,
        env: { ...process.env, GIT_INDEX_FILE: path.join(temp, "index") },
        timeoutMs: 60000,
      });
      if (result.exitCode !== 0 || result.timedOut || result.aborted)
        throw Error(result.stderr.trim() || "Could not prepare candidate");
      return result.stdout.trim();
    };
    if (!files.length) throw Error("No changes to integrate");
    await git(["read-tree", tree.base]);
    await git(
      [
        "--literal-pathspecs",
        "add",
        "-A",
        "--pathspec-from-file=-",
        "--pathspec-file-nul",
      ],
      files.join("\0") + "\0",
    );
    const commit = (id: string, parent: string) =>
      git([
        "-c",
        "user.name=Workflow Studio",
        "-c",
        "user.email=studio@localhost",
        "commit-tree",
        id,
        "-p",
        parent,
        "-m",
        "Reviewed changes from " + tree.branch,
      ]);
    const original = await commit(await git(["write-tree"]), tree.base);
    if (base === tree.base) return original;
    await git(["merge-base", "--is-ancestor", tree.base, base]);
    const merged = await git([
      "merge-tree",
      "--write-tree",
      base,
      original,
    ]).catch(() => {
      throw Error(
        "Target conflict. Resolve on a new task from the updated branch.",
      );
    });
    return commit(merged, base);
  });
}

export async function prepareIntegration(
  state: WorkflowState,
  options: IntegrationOptions,
  verifier: Verifier,
  agy: ReviewerAdapter,
  signal?: AbortSignal,
): Promise<WorkflowStateUpdate> {
  const tree = options.tree();
  const c: Candidate = {
    version: randomUUID(),
    base: "",
    sha: "",
    dir: "",
    target: tree.target,
    diff: "",
  };
  try {
    await validateTree(tree);
    if (
      !state.verifyResult?.passed ||
      !state.verifyResult.evidence ||
      !state.coverage ||
      state.review?.decision !== "APPROVE" ||
      !state.plan ||
      guardCoverage(state, state.review).decision !== "APPROVE" ||
      !(await evidenceCurrent(state, verifier))
    )
      throw Error("Verify and review the current workspace first");
    c.base = await targetHead(tree);
    c.sha = await buildCommit(tree, state.coverage.files, c.base, signal);
    const git = (...args: string[]) => gitAt(tree.root, ...args);
    const names = await git(
      "diff",
      "--no-renames",
      "--name-only",
      "-z",
      c.base,
      c.sha,
    );
    const files = names.split("\0").filter(Boolean);
    if (
      !files.length ||
      !files.every(
        (file) =>
          state.coverage!.files.includes(file) &&
          state.plan!.allowedFiles.includes(file),
      )
    )
      throw Error("Empty or out-of-scope candidate");
    const diff = await git(
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--binary",
      c.base,
      c.sha,
    );
    if (Buffer.byteLength(diff) > 1024 * 1024 || diff.includes("\uFFFD"))
      throw Error(
        "Cannot display a complete candidate. Split this change before integrating.",
      );
    c.diff = diff;
    c.dir = tree.dir + "-candidate-" + c.version;
    await git("worktree", "add", "--detach", c.dir, c.sha);
    const repoPath = path.join(c.dir, path.relative(tree.dir, tree.cwd));
    if ((await realpath(repoPath)) !== repoPath)
      throw Error("Invalid candidate directory");
    if (options.install)
      await installPackages(
        { ...tree, dir: c.dir, cwd: repoPath },
        options.runner ?? runSubprocess,
      );
    const baseline = await verifier.captureBaseline(repoPath);
    if (baseline.headCommit !== c.sha || Object.keys(baseline.entries).length)
      throw Error("Candidate changed during setup");
    // A clean checkout runs every configured check, including path-filtered suites.
    c.checks = (
      await verifier.verify(
        { repoPath, plan: state.plan, baseline, iteration: state.iteration },
        signal,
      )
    ).verifyResult;
    const e = c.checks.evidence;
    if (
      !e ||
      e.block ||
      c.checks.exitCode !== 0 ||
      !e.checks.length ||
      e.checks.some((check) => check.status !== "passed")
    )
      throw Error(c.checks.summary);
    if (!c.checks.passed) {
      if (
        !state.verifyResult.evidence.note ||
        !e.criteria.some((criterion) => criterion.manual)
      )
        throw Error("Missing manual evidence");
      e.note = state.verifyResult.evidence.note;
      c.checks.passed = true;
    }
    if (c.base !== tree.base) {
      const coverage = await collectParts(
        { worktreeRoot: c.dir, current: baseline, changedFiles: files },
        runSubprocess,
        options.maxDiffChars ?? 24000,
        signal,
        [c.base, c.sha],
      );
      if (coverage.manual.length)
        throw Error(
          "Updated target requires a fresh manual review in a new task",
        );
      const updated = {
        ...state,
        repoPath,
        coverage,
        verifyResult: c.checks,
        diff: c.diff.slice(0, options.maxDiffChars ?? 24000),
      };
      const review = reviewPart(agy, verifier);
      for (const _ of coverage.parts) {
        const next = await review(updated, { signal });
        if (!next.coverage || !("parts" in next.coverage))
          throw Error("Candidate changed during review");
        updated.coverage = next.coverage;
      }
      c.coverage = updated.coverage;
      c.review = guardCoverage(
        updated,
        ReviewSchema.parse(
          await agy.review(
            {
              repoPath,
              task: taskWithSpec(state),
              rules: state.rules,
              plan: state.plan,
              iteration: state.iteration,
              maxIterations: state.maxIterations,
              codexResult: state.codexResult,
              verifyResult: c.checks,
              diff: synthesis(updated),
            },
            signal,
          ),
        ),
      );
      if (c.review.decision !== "APPROVE")
        throw Error(
          c.review.issues.join(", ") || "Updated target failed review",
        );
    }
    await checkCandidate(tree, c, state, verifier);
  } catch (error) {
    signal?.throwIfAborted();
    if(isGraphInterrupt(error))throw error;
    c.block = String(error);
  }
  return { integration: c, status: "AWAITING_FINAL" };
}

export async function checkCandidate(
  tree: TaskTree,
  c: Candidate,
  state: WorkflowState,
  verifier: Verifier,
) {
  if (c.block || !c.sha || c.target !== tree.target || !c.checks?.passed)
    throw Error(c.block || "No verified candidate");
  await validateTree(tree);
  if ((await targetHead(tree)) !== c.base)
    throw Error("Target advanced. Recheck and review the new candidate.");
  if (!(await evidenceCurrent(state, verifier)))
    throw Error("Task files changed. Recheck before approval.");
  if (
    (await realpath(c.dir)) !== c.dir ||
    (await gitAt(c.dir, "rev-parse", "HEAD")) !== c.sha ||
    (await sourceDirty(c.dir)) ||
    (await gitAt(tree.root, "rev-parse", c.sha + "^")) !== c.base
  )
    throw Error("Candidate changed. Recheck and review.");
}

export function finalGate(state: WorkflowState): WorkflowStateUpdate {
  const c = state.integration!;
  const payload: FinalInterrupt = {
    type: "final",
    version: c.version,
    block: c.block,
  };
  const choice = FinalDecision.parse(interrupt(payload));
  if (choice.version !== c.version) return { status: "AWAITING_FINAL" };
  if (choice.action === "reject") return { status: "FAILED" };
  if (choice.action === "recheck")
    return {
      status: "VERIFYING",
      integration: null,
      coverage: null,
      verifyResult: null,
      review: null,
    };
  if (choice.action === "revise")
    return {
      status:
        state.iteration >= state.maxIterations ? "AWAITING_APPROVAL" : "CODING",
      humanGuidance: choice.note!,
      review: {
        decision: "REVISE",
        issues: [choice.note!],
        instructions: choice.note!,
      },
      integration: null,
      coverage: null,
      verifyResult: null,
    };
  if (c.block) return { status: "AWAITING_FINAL" };
  return { status: "INTEGRATING", integration: { ...c, intent: c.version } };
}

const active = new Set<string>();
export async function integrate(
  state: WorkflowState,
  options: IntegrationOptions,
  verifier: Verifier,
  signal?: AbortSignal,
): Promise<WorkflowStateUpdate> {
  const c = state.integration!,
    tree = options.tree();
  if(state.ci&&(state.ci.status!=="passed"||state.ci.sha!==c.sha||state.ci.base!==c.base))
    throw Error("CI evidence does not match integration candidate");
  const git = (...args: string[]) => gitAt(tree.root, ...args);
  // A Git ref keeps the per-branch lock and the candidate alive across crashes.
  const lock =
    "refs/studio-locks/" +
    createHash("sha256").update(tree.target).digest("hex");
  const key = tree.root + lock;
  if (
    !c.intent ||
    c.intent !== c.version ||
    c.block ||
    !c.sha ||
    active.has(key)
  )
    throw Error("Missing integration intent or target busy");
  active.add(key);
  let held = false;
  try {
    const head = await targetHead(tree);
    if (head !== c.sha) {
      try {
        await git("update-ref", lock, c.sha, "");
      } catch {
        if ((await git("rev-parse", lock)) !== c.sha)
          throw Error("Target locked by another integration");
      }
      held = true;
      await checkCandidate(tree, c, state, verifier);
      if ((await targetHead(tree)) !== c.base)
        throw Error("Target changed immediately before integration.");
      if (await options.stale?.())
        return { status: "RULES_CHANGED", integration: null };
      if (options.paused?.())
        throw Error("Workspace paused. Resume queue before integration.");
      signal?.throwIfAborted();
      await git(
        "merge",
        "--ff-only",
        "--no-overwrite-ignore",
        "--no-edit",
        c.sha,
      );
    } else
      held =
        (await git("rev-parse", "--verify", lock).catch(() => "")) === c.sha;
    if (
      (await targetHead(tree)) !== c.sha ||
      (await git("rev-parse", c.sha + "^")) !== c.base
    )
      throw Error("Uncertain target. Inspect Git history before continuing.");
    return { status: "DONE", integration: { ...c, integrated: c.sha } };
  } catch (error) {
    signal?.throwIfAborted();
    return {
      status: "AWAITING_FINAL",
      integration: { ...c, block: String(error), intent: undefined },
    };
  } finally {
    try {
      if (held) await git("update-ref", "-d", lock, c.sha);
    } finally {
      active.delete(key);
    }
  }
}
