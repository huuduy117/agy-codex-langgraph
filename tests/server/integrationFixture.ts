import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createWorkflowServer } from "../../src/server.js";
import { loadEnvConfig } from "../../src/config/env.js";
import {
  MockAgyAdapter,
  MockCodexAdapter,
} from "../../src/adapters/mockAdapters.js";

export const failCandidate = `node -e "process.exit(require('fs').readFileSync('.git','utf8').includes('candidate-')?1:0)"`;
export async function integrationFixture(dir: string, command = "node -v") {
  const root = path.join(dir, "root");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  await mkdir(root, { recursive: true });
  git("init", "-q");
  await writeFile(path.join(root, "a.ts"), "original");
  git("add", "a.ts");
  git(
    "-c",
    "user.name=T",
    "-c",
    "user.email=t@example.com",
    "commit",
    "-qm",
    "base",
  );
  const base = git("rev-parse", "HEAD");
  const env = {
    STUDIO_WORKTREES: path.join(dir, "trees"),
    STUDIO_GATES: JSON.stringify({
      checks: [{ name: "Integration", command }],
    }),
    STUDIO_FINAL_REVIEW: "true",
  };
  const start = (port = 0) =>
    createWorkflowServer({
      port,
      defaultStepDelayMs: 0,
      envConfig: loadEnvConfig(env),
      databasePath: path.join(dir, "runs.db"),
      adapterFactory: (_, opts) => ({
        agy: new MockAgyAdapter({
          scenario: "approve",
          onPlan: () => ({
            steps: ["edit"],
            allowedFiles: ["a.ts"],
            acceptanceCriteria: ["contract"],
          }),
        }),
        codex: new MockCodexAdapter({
          onExecute: async (input) => {
            await writeFile(
              path.join(input.repoPath, "a.ts"),
              "const approved = " + input.iteration,
            );
            return {
              status: "COMPLETED",
              summary: "ready",
              modifiedFiles: ["a.ts"],
            };
          },
        }),
        verifier: opts.realVerifier!,
      }),
    });
  const launch = async (url: string) => {
    const res = await fetch(url + "/api/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        repoPath: root,
        task: "Update a.ts",
        dryRun: false,
        autoApprovePlan: true,
        stepDelayMs: 0,
      }),
    });
    if (!res.ok) throw Error(await res.text());
    const id = (await res.json()).threadId;
    for (let i = 0; i < 300; i++) {
      const run = await (await fetch(url + "/api/runs/" + id)).json();
      if (run.runStatus === "paused") return run;
      if (run.runStatus === "failed") throw Error(run.errorMessage);
      await new Promise((r) => setTimeout(r, 200));
    }
    throw Error("No final approval");
  };
  return { root, git, base, env, start, launch };
}
