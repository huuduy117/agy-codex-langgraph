import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile, rm, mkdir } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, expect, it } from "vitest";
import { analyzeImpact } from "../../src/nodes/context.js";
import { runCli } from "../../src/cli.js";
import { collectRepoContext } from "../../src/nodes/agyPlannerNode.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0))
    await rm(dir, { recursive: true, force: true });
});
async function fixture(large = false) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "impact-"));
  dirs.push(dir);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  await mkdir(path.join(dir, "src"));
  const files: Record<string, string> = {
    "src/z.ts": "export function settleInvoice() {}",
    "src/handler.ts":
      'import {settleInvoice} from "@/z"; export const charge = settleInvoice;',
    "src/chi trả.test.ts": 'import {charge} from "./handler.js"; charge()',
    "tsconfig.json": JSON.stringify({
      compilerOptions: { paths: { "@/*": ["src/*"] } },
    }),
    ".env": "PRIVATE=secret-marker",
    "package.json": JSON.stringify({ credentials: "secret-marker" }),
    "src/secret.ts": "export const settleInvoiceSecret = 'secret-marker'",
    "src/huge.ts": "x".repeat(130000),
  };
  if (large) for (let i = 0; i < 992; i++) files["a" + i + ".txt"] = "example";
  await Promise.all(
    Object.entries(files).map(([name, data]) =>
      writeFile(path.join(dir, name), data),
    ),
  );
  execFileSync("git", ["add", "."], { cwd: dir });
  return dir;
}

it("1A finds a symbol past path 900, its alias caller and indirect test deterministically", async () => {
  const dir = await fixture(true);
  const get = () => collectRepoContext(dir, undefined, "Fix settleInvoice");
  const result = await get();
  expect(result).toContain("src/z.ts");
  expect(result).toContain("src/handler.ts");
  expect(result).toContain("src/chi trả.test.ts");
  expect(result).toEqual(await get());
  expect(result).toMatch(/caller of|symbol reference/);
  expect(result).toMatch(/test of/);
  expect(result).not.toMatch(/secret-marker|\.env|secret\.ts/);
});
it("1B bounds cycles, denies unsafe files and requires review when dependencies are missing", async () => {
  const dir = await fixture();
  await writeFile(
    path.join(dir, "src/z.ts"),
    'import "./handler"; import "./unknown"; export const settleInvoice = 1',
  );
  const report = await analyzeImpact(dir, "src/z.ts");
  expect(report.requiresReview).toBe(true);
  expect(report.warnings.join()).toMatch(/Unresolved/);
  expect(report.files.filter((f) => f.path === "src/z.ts")).toHaveLength(1);
  const limited = await analyzeImpact(dir, "src/z.ts", undefined, 10);
  expect(limited.requiresReview).toBe(true);
  expect(limited.warnings.join()).toMatch(/skipped/);
  expect(JSON.stringify(limited)).not.toContain("secret-marker");
});

it("1C shows references at the CLI gate and supports rejection and edits", async () => {
  const dir = await fixture();
  const output: string[] = [];
  const run = (task: string, answers: string[]) =>
    runCli(
      [
        "--repo",
        dir,
        "--task",
        task,
        "--dry-run",
        "--dry-run-scenario",
        "approve",
      ],
      {
        env: {},
        io: {
          ask: async () => {
            if (!answers.length) throw Error("Unexpected question");
            return answers.shift()!;
          },
          writeOut: (s) => output.push(s),
          writeErr: (s) => output.push(s),
        },
      },
    );
  expect(await run("src/missing.ts", ["reject", "missing path"])).toBe(1);
  expect(output.join()).toContain("Requested path missing");
  expect(output.join()).not.toContain("Codex COMPLETED");
  expect(await run("src/z.ts", ["edit", "src/z.ts", "", ""])).toBe(0);
  expect(output.join()).toContain("src/handler.ts");
  expect(output.join()).toContain("1 allowed files");
  expect(output.join()).not.toContain("secret-marker");
});

it("blocks auto-approve when a requested path cannot be resolved, without granting context paths", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "no-path-"));
  dirs.push(dir);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  await writeFile(
    path.join(dir, "helper.ts"),
    "export function derivedValue(){}",
  );
  execFileSync("git", ["add", "."], { cwd: dir });
  const { createWorkflowGraph } =
    await import("../../src/graph/workflowGraph.js");
  const { MockAgyAdapter, MockVerifier, MockCodexAdapter } =
    await import("../../src/adapters/mockAdapters.js");
  const agy = new MockAgyAdapter(),
    codex = new MockCodexAdapter();
  const graph = createWorkflowGraph({
    agy,
    codex,
    verifier: new MockVerifier(),
  });
  const config = { configurable: { thread_id: "blocked" } };
  await graph.invoke(
    {
      task: "src/missing.ts derivedValue",
      repoPath: dir,
      autoApprovePlan: true,
    },
    config,
  );
  const snapshot = await graph.getState(config);
  expect(snapshot.next).toEqual(["human_plan_gate"]);
  expect(agy.planCalls[0]?.repoContext).toContain("helper.ts");
  expect(snapshot.values.plan?.allowedFiles).not.toContain("helper.ts");
  expect(codex.calls).toHaveLength(0);
});
