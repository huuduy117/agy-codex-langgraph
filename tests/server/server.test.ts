import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadEnvConfig } from "../../src/config/env.js";
import {
  createWorkflowServer,
  type RunningWorkflowServer,
  type WorkflowServerOptions,
} from "../../src/server.js";

const servers: RunningWorkflowServer[] = [];
const tempDirs: string[] = [];

async function startTestServer(
  overrides: Partial<WorkflowServerOptions> = {}
): Promise<RunningWorkflowServer> {
  const srv = await createWorkflowServer({
    host: "127.0.0.1",
    databasePath: ":memory:", port: 0,
    envConfig: loadEnvConfig({}),
    defaultStepDelayMs: 0,
    ...overrides,
  });
  servers.push(srv);
  return srv;
}

async function waitForRunStatus(
  baseUrl: string,
  threadId: string,
  expected: string[],
  timeoutMs = 5000
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${baseUrl}/api/runs/${threadId}`);
    const data = (await res.json()) as {
      runStatus: string;
      pendingInterrupt: { type: string } | null;
      state: { status: string; iteration: number; plan?: { allowedFiles: string[] } };
      logs: Array<{ node: string }>;
    };
    if (expected.includes(data.runStatus)) {
      return data;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for run ${threadId} to reach ${expected.join("|")}`);
}

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()!;
    await srv.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("Workflow HTTP/SSE bridge server", () => {
  it("serves health metadata and runs a dry-run revise workflow to DONE", async () => {
    const srv = await startTestServer();
    const healthRes = await fetch(`${srv.baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean; defaults: { maxIterations: number } };
    expect(health.ok).toBe(true);
    expect(health.defaults.maxIterations).toBe(3);

    const createRes = await fetch(`${srv.baseUrl}/api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        task: "Test UI revise flow",
        dryRun: true,
        dryRunScenario: "revise",
        autoApprovePlan: true,
        maxIterations: 3,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { threadId: string };

    const finished = await waitForRunStatus(srv.baseUrl, created.threadId, ["done"]);
    expect(finished.state.status).toBe("DONE");
    expect(finished.state.iteration).toBe(2);
    expect(finished.logs.length).toBeGreaterThanOrEqual(8);

    // Clear logs endpoint works
    const clearRes = await fetch(`${srv.baseUrl}/api/runs/${created.threadId}/logs`, {
      method: "DELETE",
    });
    expect(clearRes.status).toBe(200);
    const afterClear = (await (await fetch(`${srv.baseUrl}/api/runs/${created.threadId}`)).json()) as {
      logs: unknown[];
    };
    expect(afterClear.logs).toEqual([]);
  });

  it("pauses at human_plan_gate and human_escalation, rejects invalid resume with 400 without losing session, then resumes to DONE", async () => {
    const srv = await startTestServer();
    const createRes = await fetch(`${srv.baseUrl}/api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        task: "Interactive HITL UI test",
        dryRun: true,
        dryRunScenario: "escalate",
        autoApprovePlan: false,
        maxIterations: 2,
      }),
    });
    expect(createRes.status).toBe(201);
    const { threadId } = (await createRes.json()) as { threadId: string };

    // 1. Paused at plan_approval
    const pausedPlan = await waitForRunStatus(srv.baseUrl, threadId, ["paused"]);
    expect(pausedPlan.pendingInterrupt?.type).toBe("plan_approval");

    // Invalid glob edit MUST return 400 and NOT poison MemorySaver
    const badEditRes = await fetch(`${srv.baseUrl}/api/runs/${threadId}/resume`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "edit",
        plan: {
          steps: ["Bad edit"],
          allowedFiles: ["src/*.ts"],
          acceptanceCriteria: ["Passes"],
        },
      }),
    });
    expect(badEditRes.status).toBe(400);

    // Valid approve resumes into coding -> verify -> review x2 -> pauses at human_escalation
    const approveRes = await fetch(`${srv.baseUrl}/api/runs/${threadId}/resume`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "approve" }),
    });
    expect(approveRes.status).toBe(202);

    const pausedEscalation = await waitForRunStatus(srv.baseUrl, threadId, ["paused"]);
    expect(pausedEscalation.pendingInterrupt?.type).toBe("human_escalation");

    // Empty continue instructions MUST return 400 without losing session
    const badContinueRes = await fetch(`${srv.baseUrl}/api/runs/${threadId}/resume`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "continue", instructions: "   " }),
    });
    expect(badContinueRes.status).toBe(400);

    // Valid continue with unioned addAllowedFiles reaches DONE
    const continueRes = await fetch(`${srv.baseUrl}/api/runs/${threadId}/resume`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "continue",
        instructions: "Use helper module",
        extraIterations: 1,
        addAllowedFiles: ["src/helper.ts"],
      }),
    });
    expect(continueRes.status).toBe(202);

    const done = await waitForRunStatus(srv.baseUrl, threadId, ["done"]);
    expect(done.state.status).toBe("DONE");
    expect(done.state.iteration).toBe(3);
    expect(done.state.plan?.allowedFiles).toContain("src/helper.ts");
  });

  it("streams SSE snapshot and step events for a run", async () => {
    const srv = await startTestServer();
    const createRes = await fetch(`${srv.baseUrl}/api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        task: "SSE stream test",
        dryRun: true,
        dryRunScenario: "approve",
        autoApprovePlan: true,
      }),
    });
    const { threadId } = (await createRes.json()) as { threadId: string };
    await waitForRunStatus(srv.baseUrl, threadId, ["done"]);

    const controller = new AbortController();
    const sseRes = await fetch(`${srv.baseUrl}/api/runs/${threadId}/events`, {
      signal: controller.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");

    const reader = sseRes.body!.getReader();
    const { value } = await reader.read();
    const chunk = new TextDecoder().decode(value);
    expect(chunk).toContain("event: snapshot");
    expect(chunk).toContain(threadId);
    controller.abort();
  });

  it("exposes /api/models, /api/fs/list, /api/workspaces/inspect, persists per-agent configs, and validates real-cli repoPath", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "agy-srv-ws-"));
    tempDirs.push(tempDir);

    const srv = await startTestServer({
      modelCatalogRunner: async () => ({
        exitCode: 0,
        stdout: "gemini-4-neon-high\tGemini Neon (High)\nclaude-opus-5-5-high\tClaude Opus 5.5 (High)\n",
        stderr: "",
        timedOut: false,
        aborted: false,
        durationMs: 10,
      }),
    });

    // 1. /api/models
    const modelsRes = await fetch(`${srv.baseUrl}/api/models`);
    expect(modelsRes.status).toBe(200);
    const catalog = (await modelsRes.json()) as {
      agy: { source: string; models: Array<{ id: string }>; efforts: string[] };
      codex: { models: Array<{ id: string }>; efforts: string[] };
    };
    expect(catalog.agy.source).toBe("cli");
    expect(catalog.agy.models.map((m) => m.id)).toContain("gemini-4-neon-high");
    expect(catalog.agy.efforts).toContain("xhigh");
    expect(catalog.codex.models.length).toBeGreaterThan(0);

    // 2. /api/fs/list valid & missing
    const fsRes = await fetch(
      `${srv.baseUrl}/api/fs/list?path=${encodeURIComponent(tempDir)}`
    );
    expect(fsRes.status).toBe(200);
    const fsData = (await fsRes.json()) as { currentPath: string; entries: unknown[] };
    expect(fsData.currentPath).toBe(path.resolve(tempDir));

    const fsMissingRes = await fetch(
      `${srv.baseUrl}/api/fs/list?path=${encodeURIComponent(path.join(tempDir, "missing"))}`
    );
    expect(fsMissingRes.status).toBe(404);

    // 3. /api/workspaces/inspect
    const inspectRes = await fetch(`${srv.baseUrl}/api/workspaces/inspect`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: tempDir }),
    });
    expect(inspectRes.status).toBe(200);
    const inspected = (await inspectRes.json()) as {
      exists: boolean;
      isDirectory: boolean;
      isGitRepo: boolean;
    };
    expect(inspected.exists).toBe(true);
    expect(inspected.isDirectory).toBe(true);
    expect(inspected.isGitRepo).toBe(false);

    // 4. POST /api/runs with agentConfigs + verifyCommands stores resolved values
    const runRes = await fetch(`${srv.baseUrl}/api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        task: "Check per-agent overrides",
        repoPath: tempDir,
        dryRun: true,
        dryRunScenario: "approve",
        autoApprovePlan: true,
        verifyCommands: ["npm run lint", "npm test"],
        agentConfigs: {
          agyPlanner: { model: "gemini-4-neon-xhigh", effort: "xhigh" },
          codexWorker: { model: "gpt-6.3-astra", effort: "high" },
          agyReviewer: { model: "claude-opus-5-5-high", effort: "medium" },
        },
      }),
    });
    expect(runRes.status).toBe(201);
    const created = (await runRes.json()) as {
      threadId: string;
      run: {
        verifyCommands: string[];
        agentConfigs: {
          agyPlanner: { model: string | null; effort: string | null };
          codexWorker: { model: string | null; effort: string | null };
          agyReviewer: { model: string | null; effort: string | null };
        };
      };
    };
    expect(created.run.verifyCommands).toEqual(["npm run lint", "npm test"]);
    expect(created.run.agentConfigs.agyPlanner).toEqual({
      model: "gemini-4-neon-xhigh",
      effort: "xhigh",
    });
    expect(created.run.agentConfigs.codexWorker).toEqual({
      model: "gpt-6.3-astra",
      effort: "high",
    });
    expect(created.run.agentConfigs.agyReviewer).toEqual({
      model: "claude-opus-5-5-high",
      effort: "medium",
    });
    await waitForRunStatus(srv.baseUrl, created.threadId, ["done"]);

    // 5. POST /api/runs with dryRun: false rejects nonexistent repoPath early with HTTP 400
    const badPathRes = await fetch(`${srv.baseUrl}/api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        task: "Fail fast on invalid repo path",
        repoPath: path.join(tempDir, "does-not-exist"),
        dryRun: false,
      }),
    });
    expect(badPathRes.status).toBe(400);
  });

  it("persists per-run codexSandbox and agentTimeoutMs overrides and syncs prior checkpointed state when a later node throws", async () => {
    const srv = await startTestServer({
      adapterFactory: () => ({
        agy: {
          name: "CrashingReviewAgy",
          async plan() {
            return {
              steps: ["Step 1"],
              allowedFiles: ["src/a.ts"],
              acceptanceCriteria: ["Passes"],
            };
          },
          async review() {
            throw new Error("Simulated reviewer crash after verify");
          },
        },
        codex: {
          name: "OkCodex",
          async execute() {
            return {
              status: "COMPLETED",
              summary: "Edited src/a.ts",
              modifiedFiles: ["src/a.ts"],
            };
          },
        },
        verifier: {
          async captureBaseline() {
            return { headCommit: "abc123", entries: {} };
          },
          async verify() {
            return {
              diff: "diff --git a/src/a.ts b/src/a.ts\n+const ok = true;",
              verifyResult: {
                passed: true,
                exitCode: 0,
                summary: "All checks passed",
                rawErrorTail: "",
                outOfScopeFiles: [],
              },
            };
          },
        },
      }),
    });

    const createRes = await fetch(`${srv.baseUrl}/api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        task: "Verify state sync on crash",
        dryRun: true,
        autoApprovePlan: true,
        codexSandbox: "danger-full-access",
        agentTimeoutMs: 480_000,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      threadId: string;
      run: { codexSandbox: string; agentTimeoutMs: number };
    };
    expect(created.run.codexSandbox).toBe("danger-full-access");
    expect(created.run.agentTimeoutMs).toBe(480_000);

    const failed = await waitForRunStatus(srv.baseUrl, created.threadId, ["failed"]);
    const fullRes = await fetch(`${srv.baseUrl}/api/runs/${created.threadId}`);
    const full = (await fullRes.json()) as {
      errorMessage: string | null;
      state: {
        iteration: number;
        diff: string;
        codexResult: { summary: string } | null;
        verifyResult: { passed: boolean; summary: string } | null;
      };
    };

    expect(failed.runStatus).toBe("failed");
    expect(full.errorMessage).toContain("Simulated reviewer crash after verify");
    // Prior checkpointed state from codex_worker and verify_node MUST be synced even though agy_reviewer threw
    expect(full.state.iteration).toBe(1);
    expect(full.state.codexResult?.summary).toBe("Edited src/a.ts");
    expect(full.state.verifyResult?.passed).toBe(true);
    expect(full.state.diff).toContain("+const ok = true;");
  });
});

async function post(base: string, endpoint: string, body: object = {}) {
  return fetch(base + "/api/" + endpoint, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}

it("persists an isolated park through HTTP and SQLite restart", async () => {
  const { integrationFixture } = await import("./integrationFixture.js");
  const fixture = await integrationFixture(await tempWorkspace());
  let srv = await fixture.start();
  servers.push(srv);
  const { threadId } = await (await post(srv.baseUrl, "runs", {
    task: "Update a.ts", repoPath: fixture.root, dryRun: false, autoApprovePlan: false,
  })).json();
  const endpoint = "runs/" + threadId;
  const paused = await waitForRunStatus(srv.baseUrl, threadId, ["paused"]);
  expect(paused.pendingInterrupt?.type).toBe("plan_approval");
  expect((await post(srv.baseUrl, endpoint + "/park", { reason: "design" })).status).toBe(200);
  await servers.pop()!.close();
  srv = await fixture.start();
  servers.push(srv);
  expect(await waitForRunStatus(srv.baseUrl, threadId, ["paused"])).toMatchObject({
    parked: true, parkedReason: "design", pendingInterrupt: paused.pendingInterrupt,
  });
  expect((await post(srv.baseUrl, endpoint + "/resume", { action: "approve" })).status).toBe(202);
  expect(await waitForRunStatus(srv.baseUrl, threadId, ["paused"], 15000)).toMatchObject({
    parked: false, unparkedAt: expect.any(String),
  });
}, 30000);

it("uses runtime defaults and compatible tiers in snapshots", async () => {
  const { baseUrl } = await startTestServer({ envConfig: loadEnvConfig({
    WORKER_RUNTIME: "claude", REVIEWER_RUNTIME: "codex",
    CLAUDE_MODEL: "sonnet", CLAUDE_EFFORT: "high",
    AGY_MODEL: "gemini-default", CODEX_MODEL: "codex-default",
  }) });
  const create = async (extra: object) => (await (await post(baseUrl, "runs", {
    task: "Routing", dryRun: true, ...extra,
  })).json()).run.agentConfigs;
  expect(await create({})).toMatchObject({
    codexWorker: { model: "sonnet", effort: "high" }, agyReviewer: { model: "codex-default" },
  });
  expect(await create({ tier: "hard", agentConfigs: { codexWorker: { model: "opus" } } })).toMatchObject({
    codexWorker: { model: "opus", effort: "high" }, agyReviewer: { model: "gpt-5.4", effort: "xhigh" },
  });
});

async function tempWorkspace() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "studio-"));
  tempDirs.push(dir);
  return dir;
}

async function restart(options: WorkflowServerOptions) {
  await servers.pop()!.close();
  return startTestServer(options);
}

it("reopens SQLite at both interrupts, keeps the thread and persists cleared logs", async () => {
  const options = { databasePath: path.join(await tempWorkspace(), "runs.db") };
  let {baseUrl} = await startTestServer(options);
  const {threadId} = await (await post(baseUrl, "runs", { task: "restart", maxIterations: 1 })).json();
  const endpoint = "runs/" + threadId;
  await waitForRunStatus(baseUrl, threadId, ["paused"]);
  ({baseUrl} = await restart(options));
  const plan = await waitForRunStatus(baseUrl, threadId, ["paused"]);
  expect(plan.pendingInterrupt?.type).toBe("plan_approval");
  expect((await post(baseUrl, endpoint + "/resume", { action: "approve" })).status).toBe(202);
  await waitForRunStatus(baseUrl, threadId, ["paused"]);
  ({baseUrl} = await restart(options));
  const review = await waitForRunStatus(baseUrl, threadId, ["paused"]);
  expect(review.pendingInterrupt?.type).toBe("human_escalation");
  expect(review.logs.length).toBeGreaterThan(plan.logs.length);
  await post(baseUrl, endpoint + "/resume", {action: "continue", instructions: "Fix", extraIterations: 1});
  expect((await waitForRunStatus(baseUrl, threadId, ["done"])).state.iteration).toBe(2);
  await fetch(baseUrl + "/api/" + endpoint + "/logs", {method:"DELETE"});
  ({baseUrl} = await restart(options));
  expect((await waitForRunStatus(baseUrl, threadId, ["done"])).logs).toEqual([]);
});

it("serializes a worktree, keeps the interrupt across restart and only resumes its own queue once", async () => {
  const a = await tempWorkspace();
  const b = await tempWorkspace();
  const { execFileSync } = await import("node:child_process");
  const { mkdir } = await import("node:fs/promises");
  execFileSync("git", ["init", "-q", a]);
  await mkdir(path.join(a, "child"));
  const options = {databasePath: path.join(await tempWorkspace(), "runs.db")};
  let {baseUrl} = await startTestServer(options);
  const start = async (task: string, repoPath: string, autoApprovePlan = true) =>
    (await post(baseUrl, "runs", {task, repoPath, autoApprovePlan, dryRunScenario:"approve"})).json();
  const first = await start("A1", a, false);
  const second = await start("A2", path.join(a, "child"));
  const cancel = await start("A3", a);
  await post(baseUrl, "runs/" + cancel.threadId + "/stop");
  expect(second.run.runStatus).toBe("queued");
  const other = await start("B1", b);
  await waitForRunStatus(baseUrl, other.threadId, ["done"]);
  await waitForRunStatus(baseUrl, first.threadId, ["paused"]);
  ({baseUrl} = await restart(options));
  await waitForRunStatus(baseUrl, second.threadId, ["queued"]);
  const respond = () => post(baseUrl, "runs/" + first.threadId + "/resume", {action:"reject"});
  expect((await Promise.all([respond(),respond()])).map(r=>r.status).sort()).toEqual([202,409]);
  await waitForRunStatus(baseUrl, first.threadId, ["failed"]);
  ({baseUrl} = await restart(options));
  await waitForRunStatus(baseUrl, second.threadId, ["queued"]);
  const resume = () => post(baseUrl, "queues/" + second.run.queueId + "/resume");
  expect((await Promise.all([resume(),resume()])).map(r=>r.status).sort()).toEqual([200,409]);
  const done = await waitForRunStatus(baseUrl, second.threadId, ["done"]);
  expect(done.logs.filter(l => l.node === "codex_worker")).toHaveLength(1);
  await waitForRunStatus(baseUrl, cancel.threadId, ["stopped"]);
});

it("rejects parking non-isolated or non-paused runs and persists parked metadata on RunStore", async () => {
  const dbPath = path.join(await tempWorkspace(), "park.db");
  const { baseUrl } = await startTestServer({ databasePath: dbPath });
  const created = await (
    await post(baseUrl, "runs", {
      task: "Dry run non-isolated",
      autoApprovePlan: false,
      dryRun: true,
    })
  ).json();
  const resRunning = await post(baseUrl, "runs/" + created.threadId + "/park", {
    reason: "too early",
  });
  expect(resRunning.status).toBe(409);

  await waitForRunStatus(baseUrl, created.threadId, ["paused"]);
  const resNonIsolated = await post(
    baseUrl,
    "runs/" + created.threadId + "/park",
    { reason: "shared workspace" },
  );
  expect(resNonIsolated.status).toBe(409);

  const { RunStore } = await import("../../src/persistence/runStore.js");
  const mem = new RunStore(":memory:");
  try {
    mem.save({
      ...created.run,
      parked: true,
      parkedReason: "waiting for design",
    });
    const legacy = { ...created.run, threadId: "legacy-id" };
    mem.save(legacy);
    const loaded = mem.load();
    const parked = loaded.find((r) => r.threadId === created.threadId);
    const old = loaded.find((r) => r.threadId === "legacy-id");
    expect(parked?.parked).toBe(true);
    expect(parked?.parkedReason).toBe("waiting for design");
    expect(old?.parked).toBeUndefined();
  } finally {
    mem.saver.db.close();
  }
});

it("stops an active task before opening the next slot", async () => {
  const {baseUrl} = await startTestServer({defaultStepDelayMs:500});
  const first = await (await post(baseUrl, "runs", {task:"A"})).json();
  const second = await (await post(baseUrl, "runs", {task:"B", autoApprovePlan:true, stepDelayMs:0})).json();
  await post(baseUrl,"runs/"+first.threadId+"/stop");
  await waitForRunStatus(baseUrl,first.threadId,["stopped"]);
  await waitForRunStatus(baseUrl,second.threadId,["queued"]);
  await post(baseUrl,"queues/"+first.run.queueId+"/resume");
  await waitForRunStatus(baseUrl,second.threadId,["done"]);
});

it.each(["codex_worker", "verify_node"])("requires a fresh review after restart inside %s", async node => {
  const {execFileSync} = await import("node:child_process");
  const {writeFile, unlink} = await import("node:fs/promises");
  const {DeterministicVerifier} = await import("../../src/verify/verifier.js");
  const repoPath = await tempWorkspace();
  execFileSync("git",["init","-q",repoPath]);
  const file = path.join(repoPath,"a.ts");
  const outside = path.join(repoPath,"other.ts");
  let entered!: () => void;
  const wrote = new Promise<void>(resolve => entered = resolve);
  let executions = 0;
  let blocked = true;
  const stall = async (signal?: AbortSignal) => {
    entered();
    await new Promise<void>(resolve => signal?.addEventListener("abort", () => resolve(), {once:true}));
    throw new Error("interrupted");
  };
  const options: WorkflowServerOptions = {
    databasePath:path.join(await tempWorkspace(),"studio.db"),
    adapterFactory: () => ({
      agy: { name:"test", async plan(){return {steps:["write"],allowedFiles:["a.ts"],acceptanceCriteria:["ok"]};},
        async review(){ return {decision:"APPROVE",issues:[],instructions:"ok"}; } },
      codex: { name:"test", async execute(_,signal) {
        executions++;
        await writeFile(file,"in progress");
        if (blocked && node === "codex_worker") await stall(signal);
        return {status:"COMPLETED",modifiedFiles:["a.ts"],summary:"done"};
      }},
      verifier: {
        captureBaseline(root){ return new DeterministicVerifier({verifyCommands:[],verifyTimeoutMs:1000,maxDiffChars:1000,maxErrorTailChars:100}).captureBaseline(root); },
        async verify(_,signal) {
          if (blocked && node === "verify_node") await stall(signal);
          return {diff:"",verifyResult:{passed:true,summary:"ok",exitCode:0,rawErrorTail:"",outOfScopeFiles:[]}};
        },
      }
    }),
  };
  let {baseUrl} = await startTestServer(options);
  const {threadId} = await (await post(baseUrl,"runs",{task:"recovery",repoPath,dryRun:false,autoApprovePlan:true})).json();
  await wrote;
  blocked = false;
  ({baseUrl} = await restart(options));
  const endpoint = "runs/" + threadId + "/recovery";
  const inspect = async () => (await fetch(baseUrl+"/api/"+endpoint)).json();
  await waitForRunStatus(baseUrl, threadId, ["interrupted"]);
  expect(executions).toBe(1);
  const preview = await inspect();
  expect(preview.node).toBe(node);
  expect(preview.files).toEqual(["a.ts"]);
  expect(preview.iterationFiles).toEqual(["a.ts"]);
  expect(preview.diff).toContain("in progress");
  await writeFile(file,"changed after preview");
  expect((await post(baseUrl,endpoint,preview)).status).toBe(409);
  await writeFile(outside,"outside");
  const invalid = await inspect();
  expect(invalid.blocks.join(" ")).toContain("other.ts");
  expect(invalid.diff).not.toContain("outside");
  expect((await post(baseUrl,endpoint,invalid)).status).toBe(409);
  await unlink(outside);
  const fresh = await inspect();
  if(node==="codex_worker"){
    expect(fresh.uncertainAttempt).toBeTruthy();
    expect((await post(baseUrl,endpoint,{token:fresh.token})).status).toBe(409);
  }
  const confirm = () => post(baseUrl,endpoint,{token:fresh.token,retryAttempt:fresh.uncertainAttempt});
  expect((await Promise.all([confirm(),confirm()])).map(r => r.status).sort()).toEqual([202,409]);
  await waitForRunStatus(baseUrl,threadId,["done"]);
  expect(executions).toBe(node === "codex_worker" ? 2 : 1);
});

it("runs independent workspaces concurrently, then advances FIFO on success", async () => {
  const {baseUrl} = await startTestServer();
  const [a,b] = await Promise.all([tempWorkspace(),tempWorkspace()]);
  const launch = async (task:string, repoPath:string, autoApprovePlan=false) =>
    (await post(baseUrl,"runs",{task,repoPath,autoApprovePlan,dryRunScenario:"approve"})).json();
  const first = await launch("first",a);
  const second = await launch("second",a,true);
  const third = await launch("third",a,true);
  const other = await launch("independent",b);
  await waitForRunStatus(baseUrl,first.threadId,["paused"]);
  await waitForRunStatus(baseUrl,other.threadId,["paused"]);
  await waitForRunStatus(baseUrl,second.threadId,["queued"]);
  await waitForRunStatus(baseUrl,third.threadId,["queued"]);
  await post(baseUrl,"runs/"+first.threadId+"/resume",{action:"approve"});
  await waitForRunStatus(baseUrl,third.threadId,["done"]);
  await waitForRunStatus(baseUrl,second.threadId,["done"]);
  await waitForRunStatus(baseUrl,other.threadId,["paused"]);
});

it("does not release a stopped worker until the subprocess exits", async () => {
  const {createAdapters} = await import("../../src/adapters/factory.js");
  const {baseUrl} = await startTestServer({
    adapterFactory(config,options) {
      const adapters = createAdapters(config,options);
      adapters.codex.execute = async (_,signal) => {
        await options.runner!({command:process.execPath, args:["-e","setInterval(() => {}, 1000)"],signal,timeoutMs:10000});
        return {status:"COMPLETED",summary:"end",modifiedFiles:[]};
      };
      return adapters;
    },
  });
  const {threadId} = await (await post(baseUrl,"runs",{task:"spawn",autoApprovePlan:true})).json();
  let pid = 0;
  await expect.poll(async () => {
    pid = (await (await fetch(baseUrl+"/api/runs/"+threadId)).json()).childPid;
    return pid;
  },{timeout:5000}).toBeGreaterThan(0);
  const stop = await post(baseUrl,"runs/"+threadId+"/stop");
  expect((await stop.json()).status).toBe("stopping");
  await waitForRunStatus(baseUrl,threadId,["stopped"]);
  expect(() => process.kill(pid,0)).toThrow();
});

it("R5 blocks recovery with changed HEAD, missing baseline or live child",async()=>{
  const {execFileSync}=await import("node:child_process");
  const {inspectRecovery}=await import("../../src/server/recovery.js");
  const {workspaceKey}=await import("../../src/server/runQueue.js");
  const {WorkspaceGuard}=await import("../../src/verify/workspaceGuard.js");
  const repoPath=await tempWorkspace();
  execFileSync("git",["init","-q",repoPath]);
  const baseline=await new WorkspaceGuard().captureBaseline(repoPath);
  const run={repoPath,queueId:await workspaceKey(repoPath,false),task:"Test",dryRun:false,
    activeNode:"codex_worker",state:{task:"Test",repoPath,plan:{allowedFiles:["example.ts"]}}} as import("../../src/server.js").RunSnapshot;
  expect((await inspectRecovery(run,1000)).blocks.join()).toMatch(/baseline is missing/);
  run.state.workspaceBaseline=baseline;
  expect((await inspectRecovery({...run,childPid:process.pid},1000)).blocks.join()).toMatch(/process may still/);
  execFileSync("git",["-C",repoPath,"-c","user.name=T","-c","user.email=t@example.com","commit","--allow-empty","-qm","new"]);
  expect((await inspectRecovery(run,1000)).blocks.join()).toMatch(/HEAD changed/);
});
it("3E serializes two browser answers and rejects stale revisions", async () => {
  const srv=await startTestServer();
  const post=(p:string,data:unknown)=>fetch(srv.baseUrl+"/api/runs"+p,{method:"POST",
    headers:{"content-type":"application/json"},body:JSON.stringify(data)});
  const {threadId}=await (await post("",{task:"Add export",clarificationMode:"always",dryRun:true,
    dryRunScenario:"approve",autoApprovePlan:true})).json();
  const {pendingInterrupt:q}=await waitForRunStatus(srv.baseUrl,threadId,["paused"]) as any;
  expect(q.type).toBe("clarification");
  const url="/"+threadId+"/resume";
  const body={action:"answer",revision:q.revision,questionId:q.questionId,text:"Admin only"};
  expect((await post(url,{...body,revision:42})).status).toBe(409);
  expect((await post(url,{...body,answeredBy:"user"})).status).toBe(400);
  const replies=await Promise.all([post(url,body),post(url,body)]);
  expect(replies.map(r=>r.status).sort()).toEqual([202,409]);
  const done=await waitForRunStatus(srv.baseUrl,threadId,["done"]);
  expect(done.state.iteration).toBe(1);
});

it("5A/E/G recovers an Epic interview, seals the parent and charges the group once",async()=>{
  const {integrationFixture}=await import("./integrationFixture.js");
  const {RunStore}=await import("../../src/persistence/runStore.js");
  const dir=await tempWorkspace();
  const f=await integrationFixture(dir);
  const options={databasePath:path.join(dir,"studio.db"),envConfig:loadEnvConfig({...f.env,AGY_MODE:"mock",CODEX_MODE:"mock"})};
  let {baseUrl}=await startTestServer(options);
  const seed={task:"Update a.ts",repoPath:f.root};
  const off=await post(baseUrl,"epics/plan",seed);
  expect(off.status).toBe(200);
  expect((await off.json()).tasks.length).toBeGreaterThan(0);
  const {threadId}=await (await post(baseUrl,"epics/plan",{...seed,clarificationMode:"always"})).json();
  const endpoint="runs/"+threadId;
  const q=(await waitForRunStatus(baseUrl,threadId,["paused"])).pendingInterrupt as any;
  await servers.pop()!.close();
  const store=new RunStore(options.databasePath);
  const stale=store.get(threadId)!;
  stale.state={};stale.pendingInterrupt=null;
  store.save(stale);store.saver.db.close();
  ({baseUrl}=await startTestServer(options));
  const answer={action:"answer",revision:q.revision,questionId:q.questionId,text:"SENTINEL_opaque"};
  expect((await post(baseUrl,endpoint+"/resume",answer)).status).toBe(202);
  const done=await waitForRunStatus(baseUrl,threadId,["done"]) as any;
  expect(done.state.iteration).toBe(0);
  expect(done.proposal.criteria).toContain(answer.text);
  expect(JSON.stringify(done.logs)).not.toContain(answer.text);
  ({baseUrl}=await restart(options));
  const report=await (await fetch(baseUrl+"/api/"+endpoint+"/report")).json();
  expect(report).toMatchObject({questions:1,usage:{calls:4,costUsd:null}});
  expect(JSON.stringify(report)).not.toContain(answer.text);
  const input={...seed,dryRun:false,epic:done.proposal};
  const first=await post(baseUrl,"runs",input);
  expect(first.status).toBe(201);
  const {threads}=await first.json();
  expect(threads.length).toBeGreaterThan(1);
  expect((await (await post(baseUrl,"runs",input)).json()).threads).toEqual(threads);
  const child=await (await fetch(baseUrl+"/api/runs/"+threads[1])).json();
  expect(child.epic.parent).toEqual({threadId,revision:q.revision});
  expect(child.epic.criteria).toContain(answer.text);
  await waitForRunStatus(baseUrl,threads[0],["paused","failed"]);
  await post(baseUrl,"runs/"+threads[0]+"/stop");
  expect((await post(baseUrl,endpoint+"/retire")).status).toBe(200);
  expect((await post(baseUrl,"runs",input)).status).toBe(409);
  await waitForRunStatus(baseUrl,threads[1],["stopped"]);
  input.epic.parent.revision++;
  expect((await post(baseUrl,"runs",input)).status).toBe(409);
},30000);

it("5C upgrades a copy of a pre-interview run without spending clarification calls",async()=>{
  const {RunStore}=await import("../../src/persistence/runStore.js");
  const {copyFile}=await import("node:fs/promises");
  const dir=await tempWorkspace(),source=path.join(dir,"old.db"),databasePath=path.join(dir,"copy.db");
  const original=await startTestServer({databasePath:source});
  const {threadId}=await (await post(original.baseUrl,"runs",{task:"old",dryRunScenario:"approve"})).json();
  await waitForRunStatus(original.baseUrl,threadId,["paused"]);
  await servers.pop()!.close();
  const store=new RunStore(source);
  const run=store.get(threadId)!;
  delete run.interview;delete run.graphVersion;delete run.draftEpic;
  store.save(run);
  store.saver.db.exec("DROP TABLE model_results");
  store.saver.db.close();
  await copyFile(source,databasePath);
  const {baseUrl}=await startTestServer({databasePath,envConfig:{...loadEnvConfig({}),clarificationMode:"always"}});
  expect((await post(baseUrl,"runs/"+threadId+"/resume",{action:"approve"})).status).toBe(202);
  const done=await waitForRunStatus(baseUrl,threadId,["done"]) as any;
  expect(done.state.clarification??null).toBeNull();
  expect(done.metrics.events.map((e:{node:string})=>e.node)).not.toContain("clarification");
});

it("6F changes the default only for new runs and preserves a pending answer across rollback",async()=>{
 const databasePath=path.join(await tempWorkspace(),"rollback.db");
 const options=(mode:string)=>({databasePath,envConfig:loadEnvConfig({STUDIO_CLARIFICATION_MODE:mode})});
 let {baseUrl}=await startTestServer(options("always"));
 const create=async()=> (await post(baseUrl,"runs",{task:"Ask before implementing",repoPath:await tempWorkspace(),
   dryRun:true,dryRunScenario:"approve",autoApprovePlan:true})).json();
 const {threadId}=await create();
 const q=(await waitForRunStatus(baseUrl,threadId,["paused"])).pendingInterrupt as any;
 ({baseUrl}=await restart(options("off")));
 const second=await create();
 const complete=await waitForRunStatus(baseUrl,second.threadId,["done"]) as any;
 expect(complete.state.clarification??null).toBeNull();
 ({baseUrl}=await restart(options("always")));
 const pending=await waitForRunStatus(baseUrl,threadId,["paused"]) as any;
 expect(pending.pendingInterrupt).toEqual(q);
 expect(pending.metrics.events).toHaveLength(2);
 expect((await post(baseUrl,"runs/"+threadId+"/resume",{action:"answer",questionId:q.questionId,revision:q.revision,text:"Confirmed"})).status).toBe(202);
 const done=await waitForRunStatus(baseUrl,threadId,["done"]) as any;
 expect(done.state.clarification.decisions[0].text).toBe("Confirmed");
});
