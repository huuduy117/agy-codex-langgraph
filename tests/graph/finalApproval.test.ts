import * as integration from "../../src/nodes/integration.js";
import { expect, it, afterEach, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Command, MemorySaver } from "@langchain/langgraph";
import { gitAt, planTree, provisionTree } from "../../src/server/worktree.js";
import { createWorkflowGraph } from "../../src/graph/workflowGraph.js";
import {
  MockAgyAdapter,
  MockCodexAdapter,
} from "../../src/adapters/mockAdapters.js";
import { DeterministicVerifier } from "../../src/verify/verifier.js";

let dir: string;
afterEach(async () => {
  vi.restoreAllMocks();
  if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
});
async function setup(maxIterations = 1, cmd = "node -v") {
  dir = await mkdtemp(path.join(tmpdir(), "final review "));
  const root = path.join(dir, "repo");
  await mkdir(root);
  const git = (...args: string[]) => gitAt(root, ...args);
  await git("init", "-q");
  await git("config", "user.name", "T");
  await git("config", "user.email", "t@example.com");
  await writeFile(path.join(root, "a.ts"), "original");
  await git("add", "a.ts");
  await git("commit", "-qm", "base");
  const tree = await planTree(root, path.join(dir, "trees"), "task");
  await provisionTree(tree);
  const agy = new MockAgyAdapter({
    scenario: "approve",
    onPlan: () => ({
      allowedFiles: ["a.ts"],
      steps: ["Update"],
      acceptanceCriteria: ["correct"],
    }),
  });
  const codex = new MockCodexAdapter({
    onExecute: async (req) => {
      await writeFile(
        path.join(req.repoPath, "a.ts"),
        "candidate " + req.iteration,
      );
      return { status: "COMPLETED", summary: "ok", modifiedFiles: ["a.ts"] };
    },
  });
  const verifier = new DeterministicVerifier({
    gates: { checks: [{ name: "Integration", command: cmd }], manual: [] },
    verifyCommands: [],
    verifyTimeoutMs: 8000,
    maxDiffChars: 24000,
    maxErrorTailChars: 500,
  });
  const checkpointer = new MemorySaver();
  const graph = () =>
    createWorkflowGraph({
      agy,
      codex,
      verifier,
      checkpointer,
      logger: { log() {} },
      integration: { tree: () => tree },
    });
  const cfg = {
    durability: "sync" as const,
    configurable: { thread_id: "task" },
  };
  const state = await graph().invoke(
    {
      task: "Update a.ts",
      repoPath: tree.cwd,
      maxIterations,
      autoApprovePlan: true,
    },
    cfg,
  );
  const choose = (action: string, version = state.integration?.version) =>
    graph().invoke(
      new Command({ resume: { version, action, note: "revise" } }),
      cfg,
    );
  return { tree, git, state, choose, codex, verifier, agy, graph, cfg };
}
it("5A auto approve stops for final review, survives reload, rejects without writing", async () => {
  const { tree, git, state, choose } = await setup();
  expect(state.status).toBe("AWAITING_FINAL");
  expect(state.integration?.diff).toContain("+candidate 1");
  expect(await git("rev-parse", "HEAD")).toBe(tree.base);
  expect((await choose("reject")).status).toBe("FAILED");
  expect(await git("rev-parse", "HEAD")).toBe(tree.base);
  expect(await readFile(path.join(tree.cwd, "a.ts"), "utf8")).toBe(
    "candidate 1",
  );
}, 60000);
it("5A requests changes within the iteration budget and invalidates approval", async () => {
  const { tree, git, choose, codex } = await setup();
  const result = await choose("revise");
  expect(result.integration).toBeNull();
  expect(result.review?.decision).toBe("REVISE");
  expect(codex.calls).toHaveLength(1);
  expect(await git("rev-parse", "HEAD")).toBe(tree.base);
}, 60000);
it("5B refuses a changed target, rebuilds and reviews against the new target", async () => {
  const { tree, git, choose, state, agy } = await setup();
  await writeFile(path.join(tree.root, "other.ts"), "other");
  await git("add", "other.ts");
  await git("commit", "-qm", "other");
  const head = await git("rev-parse", "HEAD");
  const stale = await choose("integrate");
  expect(stale.integration?.block).toMatch(/target/i);
  expect(await git("rev-parse", "HEAD")).toBe(head);
  const reviews = agy.reviewCalls.length;
  const fresh = await choose("recheck", stale.integration?.version);
  expect(fresh.integration?.base).toBe(head);
  expect(fresh.integration?.version).not.toBe(state.integration?.version);
  expect(agy.reviewCalls.length).toBeGreaterThan(reviews);
  const applied = await choose("integrate", fresh.integration?.version);
  expect(applied.status).toBe("DONE");
  expect(await git("rev-parse", "HEAD")).toBe(fresh.integration?.sha);
  expect(await git("show", "HEAD:other.ts")).toBe("other");
}, 90000);
it("5D integration failure cannot be approved", async () => {
  const { choose, state, tree, git } = await setup(
    1,
    `node -e "process.exit(require('fs').readFileSync('.git','utf8').includes('candidate-')?1:0)"`,
  );
  expect(state.integration?.block).toContain("Integration");
  expect((await choose("integrate")).status).not.toBe("DONE");
  expect(await git("rev-parse", "HEAD")).toBe(tree.base);
}, 60000);

it.each(["before", "after"])(
  "5C interrupts %s applying intent, replays once from checkpoint",
  async (when) => {
    const { graph, cfg, state, git, choose, tree } = await setup();
    const real = integration.integrate;
    vi.spyOn(integration, "integrate").mockImplementationOnce(
      async (...args) => {
        if (when === "after") await real(...args);
        throw Error("simulated crash");
      },
    );
    await expect(choose("integrate")).rejects.toThrow("simulated crash");
    const expected = state.integration!.sha;
    expect(await git("rev-parse", "HEAD")).toBe(
      when === "after" ? expected : tree.base,
    );
    const result = await graph().invoke(null, cfg);
    expect(result.integration?.integrated).toBe(expected);
    expect(await git("rev-parse", "HEAD")).toBe(expected);
    expect(await git("rev-list", "--count", "HEAD")).toBe("2");
    expect(result.status).toBe("DONE");
  },
  90000,
);
