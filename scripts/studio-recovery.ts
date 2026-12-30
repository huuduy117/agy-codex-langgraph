import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import {
  mkdir,
  readFile,
  unlink,
  writeFile,
  appendFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright";
import { loadEnvConfig } from "../src/config/env.js";
import { createWorkflowServer } from "../src/server.js";
import { MockAgyAdapter } from "../src/adapters/mockAdapters.js";
import { DeterministicVerifier } from "../src/verify/verifier.js";

// Separate process: a real exit must not run server.close() or advance the checkpoint.
async function runFixture(dir: string, port: number, crashAt: string) {
  const repo = path.join(dir, "repo");
  const verifier = new DeterministicVerifier({
    gates: {
      checks: [
        {
          name: "Invoice contract",
          command:
            "node -e \"process.exit(require('fs').readFileSync('invoice.ts','utf8').includes('reviewed')?0:1)\"",
        },
      ],
      manual: [1],
    },
    verifyCommands: [],
    verifyTimeoutMs: 5000,
    maxDiffChars: 24000,
    maxErrorTailChars: 500,
  });
  const server = await createWorkflowServer({
    port,
    envConfig: loadEnvConfig({ STUDIO_WORKTREES: path.join(dir, "trees") }),
    databasePath: path.join(dir, "runs.sqlite"),
    adapterFactory: () => ({
      agy: new MockAgyAdapter({
        scenario: "approve",
        onPlan: () => {
          if(crashAt==="agy_planner")process.exit(42);
          return {
          steps: ["Update invoice"],
          allowedFiles: ["invoice.ts", "client.ts"],
          acceptanceCriteria: ["Ready"],
          };
        },
      }),
      codex: {
        name: "fixture",
        async execute(input) {
          assert.equal(path.dirname(input.repoPath), path.join(dir, "trees"));
          assert.deepEqual(input.plan.allowedFiles, ["invoice.ts"]);
          await appendFile(path.join(dir, "calls"), "worker\n");
          const file = path.join(input.repoPath, "invoice.ts");
          if (crashAt)
            await writeFile(file, "export const invoice = 'ready'\n");
          if (crashAt === "codex_worker") process.exit(42);
          assert.match(await readFile(file, "utf8"), /ready|reviewed/);
          return {
            status: "COMPLETED",
            modifiedFiles: ["invoice.ts"],
            summary: "Preserved change",
          };
        },
      },
      verifier: {
        captureBaseline: (root) => verifier.captureBaseline(root),
        async verify(input, signal) {
          if (crashAt === "verify_node") process.exit(42);
          return verifier.verify(input, signal);
        },
      },
    }),
  });
  process.send!({ port: server.port });
  process.once("message", async () => {
    await server.close();
    process.exit(0);
  });
}

if (process.argv[2] === "--recovery-fixture") {
  await runFixture(process.argv[3]!, Number(process.argv[4]), process.argv[5]!);
}

export async function exerciseRecovery(page: Page, tmp: string) {
  for (const node of ["agy_planner","codex_worker", "verify_node"]) {
    const dir = path.join(tmp, node);
    const repo = path.join(dir, "repo");
    await mkdir(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    const original = path.join(repo, "invoice.ts");
    await writeFile(original, "export const invoice = 'pending'\n");
    await writeFile(path.join(repo, "client.ts"), 'import "./invoice.js"\n');
    await writeFile(
      path.join(repo, "billing.test.ts"),
      'import "./client.js"\n',
    );
    git("add", ".");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "baseline",
    );
    const start = (port: number, crash: string) =>
      fork(
        fileURLToPath(import.meta.url),
        ["--recovery-fixture", dir, String(port), crash],
        { execArgv: ["--import", "tsx"] },
      );
    let child = start(0, node);
    const ready = async () => {
      const result = await Promise.race([
        once(child, "message"),
        once(child, "exit"),
      ]);
      assert(result[0]?.port, "Fixture server exited before startup");
      return result[0].port as number;
    };
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    try {
      const port = await ready();
      const url = "http://127.0.0.1:" + port;
      const launch = async () => {
        const response = await fetch(url + "/api/runs", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            repoPath: repo,
            dryRun: false,
            task: "Update invoice.ts",
          }),
        });
        assert(response.ok);
        return await response.json();
      };
      if(node==="agy_planner"){
        const exit=once(child,"exit");
        const first=await launch();
        assert.equal((await exit)[0],42);
        child=start(port,"");
        await ready();
        const endpoint=url+"/api/runs/"+first.threadId;
        const report=async()=> (await (await fetch(endpoint+"/report")).json()).usage;
        const before=await report();
        assert.equal(before.calls,1);
        assert.equal(before.incomplete,1);
        assert.equal(before.costUsd,null);
        const preview=await (await fetch(endpoint+"/recovery")).json();
        assert(preview.uncertainAttempt);
        assert.equal((await fetch(endpoint+"/recovery",{method:"POST",headers:{"content-type":"application/json"},
          body:JSON.stringify({token:preview.token})})).status,409);
        await page.goto(url);
        await button("View changes").click();
        await page.getByText(/Resuming confirms a retry/).waitFor();
        assert.equal((await report()).calls,1);
        await button("Resume from checkpoint").click();
        await button("View plan").waitFor();
        assert.equal((await report()).calls,2);
        continue;
      }
      const first = await launch();
      await page.goto(url);
      await button("View plan").click();
      const impact = page.getByTestId("plan-impact");
      await impact.getByText("billing.test.ts", { exact: true }).waitFor();
      assert.match(await impact.innerText(), /caller of invoice.ts/);
      await page.screenshot({ path: "dist/impact.png" });
      await button("Reject").click();
      await button("Resume queue").waitFor();
      assert.equal(
        await readFile(path.join(dir, "calls"), "utf8").catch(() => ""),
        "",
      );
      await button("Resume queue").click();
      await button("Resume queue").waitFor({ state: "hidden" });
      const second = await launch();
      assert.notEqual(first.threadId, second.threadId);
      await page.reload();
      await page
        .locator(".task-row")
        .filter({ hasText: /paused/i })
        .click();
      const tree = await page.getByTestId("task-tree");
      await tree.locator("summary").click();
      const run = await (
        await fetch(url + "/api/runs/" + second.threadId)
      ).json();
      assert((await tree.innerText()).includes(run.worktree.cwd));
      const target = path.join(run.worktree.cwd, "invoice.ts");
      const outside = path.join(run.worktree.cwd, "outside.txt");
      await page.screenshot({ path: "dist/worktree.png" });
      await button("Edit plan").click();
      await page.getByLabel("Allowed files (one relative path per line").fill("invoice.ts");
      const exited = once(child, "exit");
      await button("Save edits & continue").click();
      assert.equal((await exited)[0], 42);
      child = start(port, "");
      await ready();
      await page.reload();
      await page
        .locator(".task-row")
        .filter({ hasText: /interrupted/i })
        .click();
      const resume = button("Resume from checkpoint");
      const view = button("View changes");
      await view.click();
      await resume.waitFor();
      assert(await resume.isEnabled());
      if(node==="codex_worker")await page.getByText(/Resuming confirms a retry/).waitFor();
      await writeFile(target, "export const invoice = 'reviewed'\n"+"// safe\n".repeat(13000)+"// LAST_SECTION");
      await resume.click();
      await page
        .getByRole("alert")
        .filter({ hasText: "Refresh the preview" })
        .waitFor();
      assert.equal(await resume.count(), 0);
      await writeFile(outside, "REDACT_OUTSIDE");
      await view.click();
      await page
        .getByText("Outside allowed files: outside.txt", { exact: true })
        .waitFor();
      assert(await resume.isDisabled());
      assert(
        !(await page.locator("body").innerText()).includes("REDACT_OUTSIDE"),
      );
      const api = url + "/api/runs/" + second.threadId + "/recovery";
      const preview = await (await fetch(api)).json();
      assert.equal(
        (
          await fetch(api, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ token: preview.token }),
          })
        ).status,
        409,
      );
      await page.screenshot({ path: "dist/scope-blocked.png" });
      await unlink(outside);
      await button("Refresh changes").click();
      await page
        .getByText("Outside allowed files: outside.txt", { exact: true })
        .waitFor({ state: "hidden" });
      await page.locator("pre").filter({ hasText: "reviewed" }).waitFor();
      await resume.click();
      await button("Confirm checks").waitFor();
      await page.reload();
      await button("Confirm checks").waitFor();
      assert(await button("Confirm checks").isDisabled());
      await page
        .getByLabel("Manual evidence")
        .fill("Observed reviewed invoice");
      await button("Confirm checks").click();
      await page.getByText("Final status").waitFor({timeout:45000});
      assert.match(await page.locator("body").innerText(), /DONE/);
      await page.getByRole("tab", { name: "Checks" }).click();
      assert.match(
        await page.getByTestId("quality-evidence").innerText(),
        /Invoice contract · passed/,
      );
      const coverage=page.getByTestId("review-coverage");
      await coverage.locator("summary").last().click();
      assert.match(await coverage.innerText(),/APPROVE/);
      assert.match(await coverage.innerText(),/LAST_SECTION/);
      await page.screenshot({ path: "dist/acceptance-checks.png" });
      await page.getByRole("tab", { name: "Workflow" }).click();
      assert.equal(
        await readFile(path.join(dir, "calls"), "utf8"),
        "worker\n".repeat(node === "codex_worker" ? 2 : 1),
      );
      assert.match(await readFile(target, "utf8"), /reviewed/);
      assert.match(await readFile(original, "utf8"), /pending/);
      assert.equal(
        (await (await fetch(url + "/api/runs/" + second.threadId)).json())
          .worktree.dir,
        run.worktree.dir,
      );
    } finally {
      if (child.connected) {
        const exited = once(child, "exit");
        child.send("close");
        await exited;
      }
    }
  }
}
