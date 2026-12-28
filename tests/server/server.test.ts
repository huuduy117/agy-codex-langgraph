import { afterEach, describe, expect, it } from "vitest";
import { loadEnvConfig } from "../../src/config/env.js";
import {
  createWorkflowServer,
  type RunningWorkflowServer,
} from "../../src/server.js";

const servers: RunningWorkflowServer[] = [];

async function startTestServer(): Promise<RunningWorkflowServer> {
  const srv = await createWorkflowServer({
    host: "127.0.0.1",
    port: 0,
    envConfig: loadEnvConfig({}),
    defaultStepDelayMs: 0,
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
});
