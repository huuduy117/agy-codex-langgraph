import { afterEach, expect, it } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { MemorySaver } from "@langchain/langgraph";
import { createWorkflowGraph } from "../../src/graph/workflowGraph.js";
import {
  MockAgyAdapter,
  MockCodexAdapter,
} from "../../src/adapters/mockAdapters.js";
import { DeterministicVerifier } from "../../src/verify/verifier.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
async function setup(body: string | Buffer, failAt = 0, duplicate = false) {
  const repoPath = await mkdtemp(path.join(os.tmpdir(), "review-"));
  dirs.push(repoPath);
  execFileSync("git", ["init", "-q"], { cwd: repoPath });
  const seen: string[] = [];
  const plan = {
    steps: ["Change interface"],
    allowedFiles: ["api.ts", "client.ts"],
    acceptanceCriteria: ["Api contract"],
  };
  let fail = failAt;
  const agy = new MockAgyAdapter({
    onPlan: () => plan,
    onReview: (input) => {
      if (input.partId) {
        if (fail && seen.length + 1 === fail) {
          fail = 0;
          throw Error("simulated reviewer stop");
        }
        const issues = ["BORDER_ERROR", "TAIL_ERROR"].filter((m) =>
          input.diff.includes(m),
        );
        seen.push(input.partId);
        return {
          partId: duplicate ? seen[0] : input.partId,
          decision: issues.length ? "REVISE" : "APPROVE",
          issues,
          instructions: "Reviewed section",
        };
      }
      return { decision: "APPROVE", issues: [], instructions: "Aggregate" };
    },
  });
  const codex = new MockCodexAdapter({
    onExecute: async () => {
      await writeFile(path.join(repoPath, "api.ts"), body);
      await writeFile(path.join(repoPath, "client.ts"), "import './api'");
      return {
        status: "COMPLETED",
        summary: "done",
        modifiedFiles: plan.allowedFiles,
      };
    },
  });
  const verifier = new DeterministicVerifier({
    verifyCommands: [],
    verifyTimeoutMs: 8000,
    maxErrorTailChars: 300,
    maxDiffChars: 24000,
    gates: { checks: [{ name: "contract", command: "node -v" }], manual: [] },
  });
  const checkpointer = new MemorySaver();
  const graph = () =>
    createWorkflowGraph({
      agy,
      codex,
      verifier,
      checkpointer,
      logger: { log() {} },
    });
  const input = {
    repoPath,
    task: "work",
    autoApprovePlan: true,
    maxIterations: 1,
  };
  const cfg = { configurable: { thread_id: "coverage" } };
  return { seen, graph, input, cfg, codex, agy, repoPath };
}
it("4A covers the end and a boundary of a long diff despite an approving synthesis", async () => {
  const { seen, graph, input, cfg } = await setup(
    "x".repeat(23997) + "BORDER_ERROR" + "z".repeat(90000) + "TAIL_ERROR",
  );
  const result = await graph().invoke(input, cfg);
  expect(result.status).not.toBe("DONE");
  expect(seen.length).toBeGreaterThan(5);
  expect(result.review?.issues.join()).toMatch(/BORDER_ERROR.*TAIL_ERROR/);
  expect(result.coverage?.parts.every((p) => p.result)).toBe(true);
},60000);
it("4B blocks duplicate part receipts and routes binary files for manual review", async () => {
  const dup = await setup("text", 0, true);
  const result = await dup.graph().invoke(dup.input, dup.cfg);
  expect(result.review?.decision).toBe("BLOCKED");
  const binary = await setup(Buffer.from([0, 1, 2]));
  const interrupted = await binary.graph().invoke(binary.input, binary.cfg);
  expect(interrupted.status).not.toBe("DONE");
  expect(interrupted.coverage?.manual).toContain("api.ts");
});
it("4C checkpoint resumes the pending part once and does not reuse changed files", async () => {
  for (const changed of [false, true]) {
    const { graph, input, cfg, seen, repoPath, codex, agy } = await setup(
      "valid",
      2,
    );
    await expect(graph().invoke(input, cfg)).rejects.toThrow(/reviewer stop/);
    const first = seen[0];
    if (changed) await writeFile(path.join(repoPath, "api.ts"), "new version");
    const resumed = await graph().invoke(null, cfg);
    expect(resumed.status).toBe("DONE");
    expect(seen).toHaveLength(changed ? 3 : 2);
    if (changed) expect(seen[1]).not.toBe(first);
    expect(codex.calls).toHaveLength(1);
    expect(agy.reviewCalls.at(-1)?.diff).toMatch(/api.ts[\s\S]*client.ts/);
  }
}, 60000);

it("4B catches missing entries, read failures, staged and unstaged changes including renames", async () => {
  const {
    input: { repoPath },
  } = await setup("text");
  const { WorkspaceGuard } = await import("../../src/verify/workspaceGuard.js");
  const { collectParts } = await import("../../src/verify/coverage.js");
  const { guardCoverage } = await import("../../src/nodes/reviewParts.js");
  const { runSubprocess } = await import("../../src/adapters/subprocess.js");
  const git = (...a: string[]) => execFileSync("git", a, { cwd: repoPath });
  await writeFile(path.join(repoPath, "old.ts"), "a\n");
  git("add", ".");
  git(
    "-c",
    "user.name=T",
    "-c",
    "user.email=t@example.com",
    "commit",
    "-qm",
    "init",
  );
  const guard = new WorkspaceGuard();
  const baseline = await guard.captureBaseline(repoPath);
  git("mv", "old.ts", "new.ts");
  await writeFile(path.join(repoPath, "new.ts"), "b\n");
  const changes = await guard.inspectChanges(repoPath, baseline, [
    "old.ts",
    "new.ts",
  ]);
  const complete = await collectParts(changes, runSubprocess, 24000);
  expect(complete.parts.some((p) => p.file === "old.ts")).toBe(true);
  expect(complete.parts.filter((p) => p.file === "new.ts")).toHaveLength(2);
  const partial = await collectParts(
    changes,
    async () => {
      throw Error("unreadable");
    },
    24000,
  );
  expect(partial.manual).toContain("new.ts");
  expect(
    guardCoverage(
      { coverage: { files: ["a"], parts: [], manual: [] } } as any,
      { decision: "APPROVE", issues: [], instructions: "" },
    ).decision,
  ).toBe("BLOCKED");
});

it("4C detects an incompatible client using an independent contract test", async () => {
  const {
    input: { repoPath },
  } = await setup("sample");
  const verifier = new DeterministicVerifier({
    verifyCommands: [],
    verifyTimeoutMs: 8000,
    maxDiffChars: 24000,
    maxErrorTailChars: 100,
    gates: {
      checks: [{ name: "contract", command: "node client.cjs" }],
      manual: [],
    },
  });
  const baseline = await verifier.captureBaseline(repoPath);
  await writeFile(
    path.join(repoPath, "api.cjs"),
    "module.exports = { newName: 1 }",
  );
  await writeFile(
    path.join(repoPath, "client.cjs"),
    "require('node:assert/strict').equal(require('./api.cjs').oldName,1)",
  );
  const out = await verifier.verify({
    repoPath,
    iteration: 1,
    baseline,
    plan: {
      steps: ["change"],
      allowedFiles: ["api.cjs", "client.cjs"],
      acceptanceCriteria: ["compatible API"],
    },
  });
  expect(out.verifyResult.evidence?.checks[0].status).toBe("failed");
});
