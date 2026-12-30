import { execFileSync } from "node:child_process";
import {
  mkdtemp,
  readFile,
  writeFile,
  mkdir,
  rm,
  rename,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { it, expect, afterEach } from "vitest";
import { loadEnvConfig } from "../../src/config/env.js";
import {
  createWorkflowServer,
  type RunningWorkflowServer,
} from "../../src/server.js";
import { MockAgyAdapter } from "../../src/adapters/mockAdapters.js";
import { DeterministicVerifier } from "../../src/verify/verifier.js";

let server: RunningWorkflowServer | undefined, dir: string;
afterEach(async () => {
  await server?.close();
  server = undefined;
  if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
});
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const post = (url: string, body = {}) =>
  fetch(server!.baseUrl + "/api/" + url, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
const get = async (id: string) =>
  (await fetch(server!.baseUrl + "/api/runs/" + id)).json();
async function wait(id: string, ...states: string[]) {
  let current;
  for (let i = 0; i < 180; i++) {
    current = await get(id);
    if (states.includes(current.runStatus)) return current;
    if (current.runStatus === "failed")
      throw Error(current.errorMessage ?? "Failed");
    await new Promise((r) => setTimeout(r, 100));
  }
  throw Error("Timed out: " + current.runStatus);
}
async function fixture() {
  dir = await mkdtemp(path.join(os.tmpdir(), "isolated test "));
  const root = path.join(dir, "source");
  const sub = path.join(root, "sub dir");
  await mkdir(sub, { recursive: true });
  git(root, "init", "-q");
  await writeFile(path.join(sub, "x.txt"), "original");
  git(root, "add", ".");
  git(
    root,
    "-c",
    "user.name=T",
    "-c",
    "user.email=t@example.com",
    "commit",
    "-qm",
    "base",
  );
  const seen: string[] = [];
  const restart = async (isolate = true) => {
    await server?.close();
    server = await createWorkflowServer({
      port: 0,
      databasePath: path.join(dir, "studio.sqlite"),
      envConfig: loadEnvConfig(
        isolate ? { STUDIO_WORKTREES: path.join(dir, "managed") } : {},
      ),
      adapterFactory: () => ({
        agy: new MockAgyAdapter({
          scenario: "approve",
          onPlan: () => ({
            steps: ["edit"],
            allowedFiles: ["sub dir/x.txt"],
            acceptanceCriteria: ["correct"],
          }),
        }),
        verifier: new DeterministicVerifier({
          verifyCommands: [],
          verifyTimeoutMs: 5000,
          maxDiffChars: 2048,
          maxErrorTailChars: 500,
        }),
        codex: {
          name: "fixture",
          async execute(input) {
            const file = path.join(input.repoPath, "x.txt");
            seen.push(await readFile(file, "utf8"));
            if (input.task === "A") {
              await writeFile(file, "broken");
              throw Error("worker failure");
            }
            return { status: "COMPLETED", summary: "done", modifiedFiles: [] };
          },
        },
      }),
    });
  };
  await restart();
  const create = async (task: string, approve = true) =>
    (
      await (
        await post("runs", {
          repoPath: sub,
          dryRun: false,
          task,
          autoApprovePlan: approve,
          allowDirtyBase: true,
        })
      ).json()
    ).threadId;
  return { root, sub, seen, create, restart };
}
it("3A/C isolates retries from a failed task and preserves source HEAD, index and user files", async () => {
  const { root, sub, seen, create } = await fixture();
  const file = path.join(sub, "x.txt");
  await writeFile(file, "staged");
  git(root, "add", ".");
  await writeFile(file, "local");
  await writeFile(path.join(root, "other.txt"), "user");
  const before = [
    git(root, "rev-parse", "HEAD"),
    git(root, "write-tree"),
    git(root, "status", "--porcelain"),
  ];
  const no = await post("runs", {
    task: "reject dirty",
    repoPath: sub,
    dryRun: false,
  });
  expect(no.status).toBe(409);
  const a = await create("A"),
    b = await create("B");
  const failed = await wait(a, "failed");
  expect((await get(b)).runStatus).toBe("queued");
  expect((await post("runs/" + a + "/cleanup")).status).toBe(409);
  expect((await post("queues/" + failed.queueId + "/resume")).status).toBe(200);
  const done = await wait(b, "done");
  expect(seen).toEqual(["original", "original"]);
  expect(done.worktree.dir).not.toEqual(failed.worktree.dir);
  expect(done.queueId).toEqual(failed.queueId);
  expect([
    git(root, "rev-parse", "HEAD"),
    git(root, "write-tree"),
    git(root, "status", "--porcelain"),
  ]).toEqual(before);
  expect(await readFile(file, "utf8")).toBe("local");
  expect(await readFile(path.join(root, "other.txt"), "utf8")).toBe("user");
  expect((await post("runs/" + b + "/cleanup")).status).toBe(200);
  expect(git(root, "branch", "--list", done.worktree.branch)).toContain(
    done.worktree.branch,
  );
}, 60000);

it("3B/C retains worktree on restart and refuses a different branch or moved directory", async () => {
  const { create, restart, seen } = await fixture();
  const id = await create("B", false);
  const first = await wait(id, "paused");
  expect((await post("runs/" + id + "/cleanup")).status).toBe(409);
  await restart();
  const restored = await wait(id, "paused");
  expect(restored.worktree.dir).toBe(first.worktree.dir);
  const tree = restored.worktree.dir;
  git(tree, "switch", "-qc", "different");
  const resume = () => post("runs/" + id + "/resume", { action: "approve" });
  expect((await resume()).status).toBe(409);
  git(tree, "switch", "-q", restored.worktree.branch);
  await rename(tree, tree + "-moved");
  expect((await resume()).status).toBe(409);
  await rename(tree + "-moved", tree);
  expect(
    (await Promise.all([resume(), resume()])).map((r) => r.status).sort(),
  ).toEqual([202, 409]);
  await wait(id, "done");
  expect(seen).toHaveLength(1);
}, 60000);

it("3D leaves earlier snapshot paths and completed history unchanged", async () => {
  const { create, restart, sub } = await fixture();
  await restart(false);
  const old = await create("B");
  await wait(old, "done");
  const paused = await create("B", false);
  await wait(paused, "paused");
  await restart();
  expect((await get(old)).runStatus).toBe("done");
  const restored = await wait(paused, "paused");
  expect(restored.state.repoPath).toBe(sub);
  expect(restored.worktree).toBeUndefined();
  expect(
    (await post("runs/" + paused + "/resume", { action: "approve" })).status,
  ).toBe(202);
  await wait(paused, "done");
}, 60000);

it("3C isolates dependency setup and rejects missing lockfiles", async () => {
  const { planTree, provisionTree } =
    await import("../../src/server/worktree.js");
  const { root } = await fixture();
  const setup = async (thread: string) => {
    const tree = await planTree(root, path.join(dir, "setup"), thread);
    await provisionTree(tree, true, async (opts) => {
      expect(opts.args).toContain("--ignore-scripts");
      expect(opts.cwd).toBe(tree.dir);
      expect(opts.env?.PORT).toBe("0");
      expect(opts.env?.STUDIO_TASK_DATA).toBe(tree.dir + "-data");
      return {
        exitCode: 0,
        stdout: "",
        stderr: "",
        timedOut: false,
        aborted: false,
        durationMs: 1,
      };
    });
  };
  await expect(setup("missing")).rejects.toThrow();
  await writeFile(path.join(root, "package.json"), "{}");
  await writeFile(path.join(root, "package-lock.json"), "{}");
  git(root, "add", ".");
  git(
    root,
    "-c",
    "user.name=T",
    "-c",
    "user.email=t@example.com",
    "commit",
    "-qm",
    "lock",
  );
  await setup("with lock");
}, 60000);
