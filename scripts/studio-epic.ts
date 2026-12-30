import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright";
import { integrationFixture } from "../tests/server/integrationFixture.js";
import { createWorkflowServer } from "../src/server.js";
import { loadEnvConfig } from "../src/config/env.js";
import {
  MockAgyAdapter,
  MockCodexAdapter,
} from "../src/adapters/mockAdapters.js";

export async function exerciseEpic(page: Page, dir: string) {
  const f = await integrationFixture(path.join(dir, "epic"));
  const tasks = ["A", "B", "C", "D"].map((key, i) => ({
    key,
    task: "Change " + key,
    depends: [[], ["A"], ["A"], ["B", "C"]][i]!,
    resources: [key],
    files: ["task" + key + ".ts"],
    criteria: [1],
  }));
  for (const task of tasks)
    await writeFile(path.join(f.root, task.files[0]!), "original");
  f.git("add", ".");
  f.git(
    "-c",
    "user.name=T",
    "-c",
    "user.email=t@example.com",
    "commit",
    "-qm",
    "diamond",
  );
  const body = {
    task: "Billing changes",
    repoPath: f.root,
    dryRun: false,
    autoApprovePlan: true,
    epic: { id: "billing", slots: 2, criteria: ["correct"], tasks },
  };
  const started: string[] = [];
  let signal!: () => void, release!: () => void;
  const cStarted = new Promise<void>((resolve) => (signal = resolve));
  const mayFinish = new Promise<void>((resolve) => (release = resolve));
  const start = (port = 0) =>
    createWorkflowServer({
      port,
      databasePath: path.join(dir, "epic.db"),
      envConfig: loadEnvConfig({
        ...f.env,
        STUDIO_EPIC_CHECK: 'node -e "process.exit(1)"',
      }),
      adapterFactory: (_, opts) => ({
        agy: new MockAgyAdapter({
          scenario: "approve",
          onPlan: (input) => ({
            steps: ["Implement"],
            acceptanceCriteria: ["correct"],
            allowedFiles: [input.task.match(/task[A-D]\.ts/)?.[0]??"taskA.ts"],
          }),
        }),
        codex: new MockCodexAdapter({
          onExecute: async (input) => {
            const name = input.plan.allowedFiles[0]!,
              key = name[4]!;
            started.push(key);
            console.log("Epic start", key, new Date().toISOString());
            if (key === "B" && !input.task.includes("corrected")) {
              await cStarted;
              throw Error("Expected B failure");
            }
            if (key === "C") {
              signal();
              await mayFinish;
            }
            await writeFile(path.join(input.repoPath, name), "updated " + key);
            return {
              status: "COMPLETED",
              summary: "ok",
              modifiedFiles: [name],
            };
          },
        }),
        verifier: opts.realVerifier!,
      }),
    });
  let server = await start();
  const url = server.baseUrl + "/api/";
  const post = (route: string, body: unknown) =>
    fetch(url + route, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const runs = async () =>
    (await (await fetch(url + "runs")).json()).runs as any[];
  const get = async (key: string) =>
    (await runs()).find((r) => r.epic?.key === key && !r.epic.replacedBy);
  async function wait(key: string, status: string) {
    let r;
    for (let i = 0; i < 400; i++) {
      r = await get(key);
      if (r?.runStatus === status) return r;
      if (r?.runStatus === "failed" && status !== "failed")
        throw Error(key + " " + r.errorMessage);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    throw Error(
      [
        key,
        status,
        r?.runStatus,
        r?.activeNode,
        r?.errorMessage,
        r?.pendingInterrupt?.type,
      ].join(" "),
    );
  }
  async function approve(key: string) {
    const run = await wait(key, "paused");
    assert.equal(
      run.pendingInterrupt?.type,
      "final",
      JSON.stringify(run.pendingInterrupt)?.slice(0, 300),
    );
    assert(!run.pendingInterrupt.block, run.pendingInterrupt.block);
    const result = await post("runs/" + run.threadId + "/resume", {
      action: "integrate",
      version: run.pendingInterrupt.version,
    });
    assert.equal(result.status, 202, await result.text());
    const done = await wait(key, "done");
    assert.equal(done.state.integration.integrated, f.git("rev-parse", "HEAD"));
    console.log("Epic integrated", key, done.state.integration.integrated);
    return done;
  }
  const epics = () => page.getByRole("tab", { name: "Epics" }).click();
  try {
    const invalid = structuredClone(body);
    invalid.epic.tasks[0]!.depends = ["D"];
    assert.equal((await post("runs", invalid)).status, 400);
    assert.equal((await runs()).length, 0);
    const {threadId}=await (await post("epics/plan",{repoPath:f.root,task:body.task,clarificationMode:"always"})).json();
    const parent=async()=> (await fetch(url+"runs/"+threadId)).json();
    for(let i=0;i<200&&!(await parent()).pendingInterrupt;i++)await page.waitForTimeout(50);
    const q=(await parent()).pendingInterrupt;
    assert.equal(q.type,"clarification");
    const originalPort=server.port;
    await server.close();
    server=await start(originalPort);
    assert.equal((await parent()).pendingInterrupt.questionId,q.questionId);
    assert.equal((await post("runs/"+threadId+"/resume",{action:"answer",questionId:q.questionId,
      revision:q.revision,text:"correct"})).status,202);
    for(let i=0;i<200&&!(await parent()).proposal;i++)await page.waitForTimeout(50);
    const proposal=(await parent()).proposal;
    assert.equal(started.length,0);
    Object.assign(body.epic,{id:proposal.id,parent:proposal.parent});
    assert.deepEqual(
      (await Promise.all([post("runs", body), post("runs", body)]))
        .map((res) => res.status)
        .sort(),
      [200, 201],
    );
    assert.equal((await runs()).length, 5);
    assert.equal((await get("D")).epic.parent.threadId,threadId);
    await approve("A");
    const b = await wait("B", "failed");
    assert(b.queuePaused);
    release();
    const c = await wait("C", "paused");
    assert(c.queueHold);
    assert.equal((await get("D")).runStatus, "queued");
    await page.goto(server.baseUrl);
    await epics();
    await page.getByText("Queue paused", { exact: true }).last().waitFor();
    await page.getByTestId("epic-C").getByText("Checkpoint").waitFor();
    await page.screenshot({ path: "dist/epic-blocked.png" });
    await page.getByRole("button", { name: "Resume queue" }).click();
    await page
      .getByRole("button", { name: "Resume queue" })
      .waitFor({ state: "hidden" });
    assert.equal((await get("D")).runStatus, "queued");
    await approve("C");
    await page.getByLabel("Correct B").fill("Change B corrected");
    await page.getByRole("button", { name: "Replace failed task" }).click();
    await page.getByText("Previous attempt").waitFor();
    const fixed = await approve("B");
    assert.equal(fixed.epic.replaces, b.threadId);
    const d = await wait("D", "paused");
    assert(d.epic.depends.includes(fixed.threadId));
    const port = server.port;
    await server.close();
    server = await start(port);
    await page.reload();
    await epics();
    await page.getByTestId("epic-D").waitFor();
    await page.screenshot({ path: "dist/epic-resumed.png" });
    const second = await page.context().newPage();
    let done;
    try {
      await second.goto(server.baseUrl);
      await second.getByRole("tab", { name: "Epics" }).click();
      await second.getByTestId("epic-D").click();
      await second.getByTestId("final-card").waitFor();
      done = await approve("D");
    } finally {
      await second.close();
    }
    assert.equal(done.epic.overall.passed, false);
    assert.equal(started.filter((name) => name === "D").length, 1);
    assert.equal(started.filter((name) => name === "C").length, 1);
    await page.getByText("Overall checks failed").waitFor();
    await page.screenshot({ path: "dist/epic-overall.png" });
  } finally {
    release();
    await server.close();
  }
}
