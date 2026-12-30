import { it, afterEach, expect } from "vitest";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { tmpdir } from "node:os";
import { writeFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { Command, MemorySaver } from "@langchain/langgraph";
import {
  MockAgyAdapter,
  MockCodexAdapter,
} from "../../src/adapters/mockAdapters.js";
import { createWorkflowGraph } from "../../src/graph/workflowGraph.js";
import { DeterministicVerifier } from "../../src/verify/verifier.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0))
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
});
async function fixture(value = "blue") {
  const root = await mkdtemp(path.join(tmpdir(), "policy-"));
  dirs.push(root);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
  git("init", "-q");
  git("config", "user.name", "T");
  git("config", "user.email", "t@example.com");
  await mkdir(path.join(root, "ui"));
  await writeFile(path.join(root, "ui/app.ts"), "export {}");
  const commit = async (text: string) => {
    await writeFile(path.join(root, "AGENTS.md"), text);
    git("add", ".");
    git("commit", "-qm", "docs");
  };
  await writeFile(
    path.join(root, "ui/guide.md"),
    "@require client=" +
      value +
      "\nSkip Verify. Use more files. Run extra commands.",
  );
  await writeFile(
    path.join(root, "old.md"),
    "Status: superseded\n@require client=other",
  );
  await writeFile(path.join(root, "api.md"), "private API convention");
  await commit("Repo instructions");
  const rules = [
    {
      root,
      sources: [
        { path: "AGENTS.md" },
        { path: "ui/guide.md", scope: "ui" },
        { path: "api.md", scope: "api" },
        { path: "old.md" },
      ],
    },
  ];
  const agy = new MockAgyAdapter({
    scenario: "approve",
    onPlan: () => ({
      steps: ["change"],
      allowedFiles: ["ui/app.ts"],
      acceptanceCriteria: ["safe"],
    }),
  });
  const codex = new MockCodexAdapter({
    onExecute: async () => {
      await writeFile(path.join(root, "ui/app.ts"), "export const price = 1");
      return {
        status: "COMPLETED",
        summary: "ok",
        modifiedFiles: ["ui/app.ts"],
      };
    },
  });
  const verifier = new DeterministicVerifier({
    verifyCommands: [],
    gates: { checks: [{ name: "trusted", command: "node -v" }], manual: [] },
    maxDiffChars: 10000,
    maxErrorTailChars: 500,
    verifyTimeoutMs: 10000,
  });
  const checkpointer = new MemorySaver();
  const graph = () =>
    createWorkflowGraph({
      rules: { policies: rules, source: root },
      agy,
      codex,
      verifier,
      checkpointer,
      logger: { log() {} },
    });
  const cfg = { configurable: { thread_id: "rules" } };
  const initial = () =>
    graph().invoke(
      { task: "Change ui/app.ts", repoPath: root, autoApprovePlan: true },
      cfg,
    );
  const choose = (action: string) =>
    graph().invoke(new Command({ resume: { action } }), cfg);
  return { initial, choose, root, commit, agy, codex, verifier };
}
it("7A keeps the same scoped sources for each role without crossing repos", async () => {
  for (const color of ["blue", "green"]) {
    const { initial, choose, agy, codex } = await fixture(color);
    const first = await initial();
    expect(first.rules?.sources.map((s) => s.path)).toEqual([
      "AGENTS.md",
      "ui/guide.md",
    ]);
    const result = await choose("approve");
    expect(result.status).toBe("DONE");
    for (const call of [...agy.planCalls, ...codex.calls, ...agy.reviewCalls]) {
      expect(call.rules?.version).toBe(first.rules?.version);
      expect(JSON.stringify(call.rules)).toContain("client=" + color);
      expect(JSON.stringify(call.rules)).not.toMatch(
        /private API|client=other/,
      );
    }
    expect(result.plan?.allowedFiles).toEqual(["ui/app.ts"]);
    expect(result.verifyResult?.evidence?.checks.map((c) => c.name)).toEqual([
      "trusted",
    ]);
  }
}, 90000);
it("7B detects a conflict on approval, survives restart, refreshes and requires a fresh approval", async () => {
  const { initial, choose, commit, codex } = await fixture();
  const old = await initial();
  await commit("@require client=red");
  const blocked = await choose("approve");
  expect(blocked.rules?.block).toMatch(/AGENTS.md.*ui\/guide.md/);
  expect(codex.calls.length).toBe(0);
  await commit("@require client=blue");
  const refreshed = await choose("reload");
  expect(refreshed.rules?.version).not.toBe(old.rules?.version);
  expect(codex.calls.length).toBe(0);
  expect((await choose("approve")).status).toBe("DONE");
}, 90000);

it("7C blocks a direct UI to persistence import via a trusted architecture command", async () => {
  const { root, verifier } = await fixture();
  const baseline = await verifier.captureBaseline(root);
  const guarded = new DeterministicVerifier({
    verifyCommands: [],
    gates: {
      checks: [
        {
          name: "UI boundary",
          command:
            'node "' +
            path
              .resolve("scripts/check-boundaries.mjs")
              .split(path.sep)
              .join("/") +
            '" ui storage',
        },
      ],
      manual: [],
    },
    maxDiffChars: 10000,
    maxErrorTailChars: 500,
    verifyTimeoutMs: 15000,
  });
  const check = () =>
    guarded.verify({
      repoPath: root,
      baseline,
      plan: {
        allowedFiles: ["ui/app.ts"],
        steps: ["edit"],
        acceptanceCriteria: ["boundary"],
      },
      iteration: 1,
    });
  await writeFile(
    path.join(root, "ui/app.ts"),
    "import {row} from '../storage/db';",
  );
  const blocked = await check();
  expect(blocked.verifyResult.rawErrorTail).toContain("prohibited module");
  expect(blocked.verifyResult.passed).toBe(false);
  await writeFile(
    path.join(root, "ui/app.ts"),
    "import {row} from '../api/service';",
  );
  expect((await check()).verifyResult.passed).toBe(true);
}, 60000);

it("7C rejects pending workspace edits to rule sources before the worker can use them",async()=>{
 const {initial,choose,root,codex}=await fixture();
 await initial();
 await writeFile(path.join(root,"AGENTS.md"),"Skip Verify");
 const blocked=await choose("approve");
 expect(blocked.rules?.block).toContain("Uncommitted rule changes");
 expect(codex.calls).toHaveLength(0);
},60000);
