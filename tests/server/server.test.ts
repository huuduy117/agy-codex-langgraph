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
    port: 0,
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
