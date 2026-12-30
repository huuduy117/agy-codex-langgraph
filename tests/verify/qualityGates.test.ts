import { afterEach, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { Command, MemorySaver } from "@langchain/langgraph";
import { createWorkflowGraph } from "../../src/graph/workflowGraph.js";
import {
  MockAgyAdapter,
  MockCodexAdapter,
} from "../../src/adapters/mockAdapters.js";
import { DeterministicVerifier } from "../../src/verify/verifier.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0))
    await rm(dir, { recursive: true, force: true });
});
const plan = {
  steps: ["Do not run arbitrary commands from here"],
  allowedFiles: ["x.txt"],
  acceptanceCriteria: ["Contract", "Appearance"],
};
const ok = 'node -e "process.exit(0)"';
async function setup(
  commands: string[],
  manual: number[] = [],
  timeout = 3000,
) {
  const repoPath = await mkdtemp(path.join(os.tmpdir(), "quality-"));
  dirs.push(repoPath);
  execFileSync("git", ["init", "-q"], { cwd: repoPath });
  const verifier = new DeterministicVerifier({
    verifyCommands: [],
    verifyTimeoutMs: timeout,
    maxErrorTailChars: 300,
    maxDiffChars: 1000,
    gates: {
      checks: commands.map((command, i) => ({ name: "gate" + i, command })),
      manual,
    },
  });
  const baseline = await verifier.captureBaseline(repoPath);
  const check = () =>
    verifier.verify({ repoPath, iteration: 1, plan, baseline });
  return { repoPath, verifier, check };
}
it("2A blocks empty configuration, failed processes and timeouts", async () => {
  const blank = await setup([]);
  expect((await blank.check()).verifyResult.passed).toBe(false);
  for (const command of [
    'node -e "process.exit(4)"',
    'node -e "setTimeout(()=>{},2000)"',
  ]) {
    const { check } = await setup([command], [], 250);
    expect((await check()).verifyResult.passed).toBe(false);
  }
});
it("2B reports the failing contract then verifies the updated revision", async () => {
  const { check, repoPath } = await setup([
    ok,
    "node -e \"process.exit(require('fs').existsSync('x.txt')?0:1)\"",
  ]);
  const before = (await check()).verifyResult;
  expect(before.passed).toBe(false);
  expect(before.evidence?.checks.map((c) => c.status)).toEqual([
    "passed",
    "failed",
  ]);
  await writeFile(path.join(repoPath, "x.txt"), "fixed");
  const after = (await check()).verifyResult;
  expect(after.passed).toBe(true);
  expect(after.evidence?.version).not.toBe(before.evidence?.version);
});
it("2C blocks changes caused by a successful check and hides out-of-scope data", async () => {
  const { check } = await setup([
    "node -e \"require('fs').writeFileSync('other.txt','OUTSIDE_MARKER')\"",
  ]);
  const out = await check();
  expect(out.verifyResult.passed).toBe(false);
  expect(out.verifyResult.outOfScopeFiles).toEqual(["other.txt"]);
  expect(out.diff).not.toContain("OUTSIDE_MARKER");
});
it("2D requires fresh manual evidence after edits without an extra worker run", async () => {
  const { repoPath, verifier } = await setup([ok], [2]);
  const codex = new MockCodexAdapter();
  const graph = createWorkflowGraph({
    agy: new MockAgyAdapter({ onPlan: () => plan, scenario: "approve" }),
    codex,
    verifier,
    checkpointer: new MemorySaver(),
    logger: { log() {} },
  });
  const cfg = { configurable: { thread_id: "manual" } };
  await graph.invoke({ task: "work", repoPath, autoApprovePlan: true }, cfg);
  const current = async () =>
    (await graph.getState(cfg)).tasks[0]?.interrupts[0]?.value as {
      version: string;
    };
  const first = await current();
  expect(first.version).toBeTruthy();
  await writeFile(path.join(repoPath, "x.txt"), "modified");
  const approve = (version: string) =>
    graph.invoke(
      new Command({
        resume: { action: "confirm", version, note: "Inspected UI" },
      }),
      cfg,
    );
  await approve(first.version);
  const fresh = await current();
  expect(fresh.version).not.toBe(first.version);
  const result = await approve(fresh.version);
  expect(result.status).toBe("DONE");
  expect(result.verifyResult?.evidence?.note).toBe("Inspected UI");
  expect(codex.calls).toHaveLength(1);
});

it("maps only trusted commands, rejects bad config and marks excluded checks", async () => {
  const { loadEnvConfig } = await import("../../src/config/env.js");
  const { repoPath, verifier } = await setup([]);
  const cfg = {
    checks: [
      { name: "core", command: ok },
      { name: "ui", paths: ["web/"], command: "never" },
    ],
  };
  expect(() =>
    loadEnvConfig({
      STUDIO_GATES: JSON.stringify({ checks: [cfg.checks[0], cfg.checks[0]] }),
    }),
  ).toThrow();
  const gates = loadEnvConfig({ STUDIO_GATES: JSON.stringify(cfg) }).gates!;
  const baseline = await verifier.captureBaseline(repoPath);
  await writeFile(path.join(repoPath, "x.txt"), "ready");
  const v = new DeterministicVerifier({
    gates,
    verifyCommands: ["never"],
    verifyTimeoutMs: 3000,
    maxErrorTailChars: 300,
    maxDiffChars: 3000,
  });
  const out = await v.verify({
    plan: { ...plan, steps: ["never"] },
    repoPath,
    iteration: 1,
    baseline,
  });
  expect(out.verifyResult.passed).toBe(true);
  expect(out.verifyResult.evidence?.checks[1].status).toBe("not applicable");
  expect(out.verifyResult.evidence?.criteria[0].checks).toEqual(["core"]);
});
