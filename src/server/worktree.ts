import { mkdir, realpath, lstat, opendir } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import type { SubprocessRunnerFn } from "../adapters/types.js";
import { runSubprocess } from "../adapters/subprocess.js";

export interface TaskTree {
  root: string;
  target: string;
  base: string;
  branch: string;
  dir: string;
  cwd: string;
  ready: boolean;
  bytes?: number;
  removed?: boolean;
}
export async function gitAt(cwd: string, ...args: string[]) {
  const res = await runSubprocess({
    command: "git",
    args,
    cwd,
    timeoutMs: 60000,
  });
  if (res.exitCode !== 0 || res.timedOut || res.aborted)
    throw Error(res.stderr.trim() || "Git operation failed");
  if (Buffer.byteLength(res.stdout) >= 2 * 1024 * 1024)
    throw Error("Incomplete Git output");
  return res.stdout.trim();
}
export async function sourceDirty(cwd: string) {
  const root = await realpath(await gitAt(cwd, "rev-parse", "--show-toplevel"));
  return !!(await gitAt(root, "status", "--porcelain=v1", "-uall"));
}
function key(thread: string) {
  return createHash("sha256").update(thread).digest("hex").slice(0, 24);
}
export async function planTree(
  source: string,
  home: string,
  thread: string,
  allowDirty = false,
): Promise<TaskTree> {
  const cwd = await realpath(source);
  const root = await realpath(await gitAt(cwd, "rev-parse", "--show-toplevel"));
  const base = await gitAt(root, "rev-parse", "--verify", "HEAD").catch(() => {
    throw Error("Create a first commit before using a task worktree.");
  });
  const target = await gitAt(root, "symbolic-ref", "--short", "HEAD").catch(
    () => {
      throw Error("Choose a local branch before starting an isolated task.");
    },
  );
  if (!allowDirty && (await sourceDirty(root)))
    throw Error(
      "Uncommitted changes are excluded. Confirm a clean base first.",
    );
  if (isInside(root, path.resolve(home)))
    throw Error("Choose a worktree directory outside the source repository.");
  await mkdir(home, { recursive: true });
  const dir = path.join(await realpath(home), key(thread));
  if (isInside(root, dir)) throw Error("Unsafe worktree directory.");
  const relative = path.relative(root, cwd);
  if (!isInside(root, cwd)) throw Error("Invalid source directory");
  return {
    root,
    target,
    base,
    branch: "studio/" + key(thread),
    dir,
    cwd: path.join(dir, relative),
    ready: false,
  };
}
function isInside(root: string, file: string) {
  const rel = path.relative(root, file);
  return (
    !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep)
  );
}
export function taskEnv(tree: TaskTree, env: NodeJS.ProcessEnv = process.env) {
  const data = tree.dir + "-data";
  return {
    ...env,
    STUDIO_TASK_DATA: data,
    npm_config_cache: path.join(data, "npm"),
    PORT: "0",
  };
}
export async function provisionTree(
  tree: TaskTree,
  install = false,
  run: SubprocessRunnerFn = runSubprocess,
) {
  await gitAt(
    tree.root,
    "worktree",
    "add",
    "-b",
    tree.branch,
    tree.dir,
    tree.base,
  );
  tree.ready = true;
  await validateTree(tree);
  tree.bytes = await treeSize(tree.dir);
  if (install) {
    await installPackages(tree, run);
    await validateTree(tree);
  }
}
export async function installPackages(tree: TaskTree, run: SubprocessRunnerFn) {
  for (const name of ["package.json", "package-lock.json"]) {
    if (!(await lstat(path.join(tree.cwd, name))).isFile())
      throw Error("npm ci requires a regular " + name);
  }
  const result = await run({
    command: "npm",
    args: ["ci", "--ignore-scripts", "--no-audit", "--no-fund"],
    cwd: tree.cwd,
    env: taskEnv(tree),
    timeoutMs: 180000,
  });
  if (
    result.exitCode !== 0 ||
    result.aborted ||
    result.timedOut ||
    (await sourceDirty(tree.cwd))
  )
    throw Error("Dependency setup failed or modified source files.");
}
export async function validateTree(tree: TaskTree, checkHead = true) {
  if (!tree.ready || tree.removed)
    throw Error(
      "Worktree setup incomplete or already removed. Inspect before restarting.",
    );
  if (
    !isInside(tree.dir, tree.cwd) ||
    (await realpath(tree.dir)) !== tree.dir ||
    (await realpath(tree.cwd)) !== tree.cwd
  )
    throw Error("Worktree directory changed.");
  const [root, branch, head, common, origin] = await Promise.all([
    gitAt(tree.cwd, "rev-parse", "--show-toplevel"),
    gitAt(tree.cwd, "symbolic-ref", "--short", "HEAD"),
    gitAt(tree.cwd, "rev-parse", "HEAD"),
    gitAt(tree.cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"),
    gitAt(tree.root, "rev-parse", "--path-format=absolute", "--git-common-dir"),
  ]);
  if (
    (await realpath(root)) !== tree.dir ||
    (await realpath(common)) !== (await realpath(origin)) ||
    branch !== tree.branch ||
    (checkHead && head !== tree.base)
  )
    throw Error("Worktree root, branch or HEAD changed.");
}
async function treeSize(dir: string): Promise<number> {
  let bytes = 0;
  for await (const entry of await opendir(dir)) {
    if (entry.name === ".git" || entry.isSymbolicLink()) continue;
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) bytes += await treeSize(file);
    else if (entry.isFile()) bytes += (await lstat(file)).size;
  }
  return bytes;
}
export async function cleanupTree(
  tree: TaskTree,
  home: string,
  thread: string,
) {
  if (
    tree.dir !== path.join(await realpath(home), key(thread)) ||
    tree.branch !== "studio/" + key(thread)
  )
    throw Error("Unmanaged directory");
  await validateTree(tree, false);
  if (await gitAt(tree.dir, "status", "--porcelain", "--ignored", "-uall"))
    throw Error("Worktree still has changes or ignored files.");
  await gitAt(tree.root, "worktree", "remove", tree.dir);
  tree.removed = true;
}
