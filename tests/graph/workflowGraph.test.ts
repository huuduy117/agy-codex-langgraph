import { Command, MemorySaver } from "@langchain/langgraph";
import { describe, expect, it } from "vitest";
import {
  MockAgyAdapter,
  MockCodexAdapter,
  MockVerifier,
} from "../../src/adapters/mockAdapters.js";
import { SubprocessExecutionError } from "../../src/adapters/subprocess.js";
import { createWorkflowGraph } from "../../src/graph/workflowGraph.js";
import { createLogger } from "../../src/observability/logger.js";

const silentLogger = createLogger("json", () => {});

describe("Workflow StateGraph integration tests", () => {
  it("Scenario 1: passes and reaches DONE on iteration 1 (APPROVE)", async () => {
    const agy = new MockAgyAdapter({ scenario: "approve" });
    const codex = new MockCodexAdapter();
    const verifier = new MockVerifier({ scenario: "approve" });
    const graph = createWorkflowGraph({
      agy,
      codex,
      verifier,
      checkpointer: new MemorySaver(),
      logger: silentLogger,
    });

    const result = await graph.invoke(
      {
        task: "Add input validation",
        repoPath: "C:\\fake\\repo",
        autoApprovePlan: true,
        maxIterations: 3,
      },
      { configurable: { thread_id: "scenario-1" } }
    );

    expect(result.status).toBe("DONE");
    expect(result.iteration).toBe(1);
    expect(result.review?.decision).toBe("APPROVE");
    expect(result.verifyResult?.passed).toBe(true);
    expect(result.history.map((h) => h.node)).toEqual([
      "agy_planner",
      "human_plan_gate",
      "codex_worker",
      "verify_node",
      "agy_reviewer",
    ]);
  });

  it("Scenario 2: receives REVISE on iteration 1, applies feedback on iteration 2, and reaches DONE", async () => {
    const agy = new MockAgyAdapter({
      onReview: (req) => {
        if (req.iteration === 1) {
          return {
            decision: "REVISE",
            issues: ["Missing null check on payload"],
            instructions: "Add null guard in src/example.ts line 10",
          };
        }
        return {
          decision: "APPROVE",
          issues: [],
          instructions: "Null guard verified and tests pass",
        };
      },
    });
    const codex = new MockCodexAdapter();
    const verifier = new MockVerifier();
    const graph = createWorkflowGraph({
      agy,
      codex,
      verifier,
      checkpointer: new MemorySaver(),
      logger: silentLogger,
    });

    const result = await graph.invoke(
      {
        task: "Harden payload parser",
        repoPath: "C:\\fake\\repo",
        autoApprovePlan: true,
        maxIterations: 3,
      },
      { configurable: { thread_id: "scenario-2" } }
    );

    expect(result.status).toBe("DONE");
    expect(result.iteration).toBe(2);
    expect(result.review?.decision).toBe("APPROVE");
    expect(codex.calls).toHaveLength(2);
    expect(codex.calls[1]?.reviewFeedback?.instructions).toBe(
      "Add null guard in src/example.ts line 10"
    );
  });

  it("Scenario 3: hits maxIterations, triggers human_escalation interrupt(), and resumes with guidance + unioned addAllowedFiles to DONE", async () => {
    const agy = new MockAgyAdapter({
      onReview: (req) => {
        if (req.iteration <= 2) {
          return {
            decision: "REVISE",
            issues: [`Issue at iter ${req.iteration}`],
            instructions: `Fix iter ${req.iteration}`,
          };
        }
        return {
          decision: "APPROVE",
          issues: [],
          instructions: "Resolved after human escalation guidance",
        };
      },
    });
    const codex = new MockCodexAdapter();
    const verifier = new MockVerifier();
    const graph = createWorkflowGraph({
      agy,
      codex,
      verifier,
      checkpointer: new MemorySaver(),
      logger: silentLogger,
    });

    const config = { configurable: { thread_id: "scenario-3" } };

    await graph.invoke(
      {
        task: "Refactor caching layer",
        repoPath: "C:\\fake\\repo",
        autoApprovePlan: true,
        maxIterations: 2,
      },
      config
    );

    const pausedState = await graph.getState(config);
    expect(pausedState.values.status).toBe("AWAITING_APPROVAL");
    expect(pausedState.values.iteration).toBe(2);
    const pendingInterrupt = pausedState.tasks[0]?.interrupts[0]?.value as {
      type: string;
      iteration: number;
      maxIterations: number;
    };
    expect(pendingInterrupt?.type).toBe("human_escalation");
    expect(pendingInterrupt?.iteration).toBe(2);
    expect(pendingInterrupt?.maxIterations).toBe(2);

    const resumed = await graph.invoke(
      new Command({
        resume: {
          action: "continue",
          instructions: "Use LRU helper in src/helper.ts",
          extraIterations: 1,
          addAllowedFiles: [".\\src\\helper.ts"],
        },
      }),
      config
    );

    expect(resumed.status).toBe("DONE");
    expect(resumed.iteration).toBe(3);
    expect(resumed.maxIterations).toBe(3);
    expect(codex.calls).toHaveLength(3);
    expect(codex.calls[2]?.humanGuidance).toBe("Use LRU helper in src/helper.ts");
    // Union semantics: original allowedFiles preserved + new file appended
    expect(codex.calls[2]?.plan.allowedFiles).toEqual([
      "src/example.ts",
      "tests/example.test.ts",
      "src/helper.ts",
    ]);
  });

  it("pauses at human_plan_gate when autoApprovePlan is false, supports edit/reject, and rejects invalid glob in resume payload", async () => {
    const graph = createWorkflowGraph({
      agy: new MockAgyAdapter({ scenario: "approve" }),
      codex: new MockCodexAdapter(),
      verifier: new MockVerifier(),
      checkpointer: new MemorySaver(),
      logger: silentLogger,
    });

    const editConfig = { configurable: { thread_id: "plan-gate-edit" } };
    await graph.invoke(
      {
        task: "Edit plan test",
        repoPath: "C:\\fake\\repo",
        autoApprovePlan: false,
      },
      editConfig
    );

    const snap = await graph.getState(editConfig);
    expect(snap.values.status).toBe("AWAITING_APPROVAL");
    expect(
      (snap.tasks[0]?.interrupts[0]?.value as { type: string })?.type
    ).toBe("plan_approval");

    // Malformed resume with glob wildcard must throw Zod error (dedicated thread because failed resume write stays in checkpointer)
    const invalidConfig = { configurable: { thread_id: "plan-gate-invalid-glob" } };
    await graph.invoke(
      {
        task: "Invalid glob plan test",
        repoPath: "C:\\fake\\repo",
        autoApprovePlan: false,
      },
      invalidConfig
    );
    await expect(
      graph.invoke(
        new Command({
          resume: {
            action: "edit",
            plan: {
              steps: ["Edit all ts"],
              allowedFiles: ["src/*.ts"],
              acceptanceCriteria: ["Passes"],
            },
          },
        }),
        invalidConfig
      )
    ).rejects.toThrow(/glob/i);

    // Valid edit succeeds and completes on clean paused thread
    const editedResult = await graph.invoke(
      new Command({
        resume: {
          action: "edit",
          plan: {
            steps: ["Edit custom file"],
            allowedFiles: ["src/custom.ts"],
            acceptanceCriteria: ["Custom test passes"],
          },
        },
      }),
      editConfig
    );
    expect(editedResult.status).toBe("DONE");
    expect(editedResult.plan?.allowedFiles).toEqual(["src/custom.ts"]);

    // Reject path ends with FAILED
    const rejectConfig = { configurable: { thread_id: "plan-gate-reject" } };
    await graph.invoke(
      {
        task: "Reject plan test",
        repoPath: "C:\\fake\\repo",
        autoApprovePlan: false,
      },
      rejectConfig
    );
    const rejected = await graph.invoke(
      new Command({ resume: { action: "reject", reason: "Out of scope" } }),
      rejectConfig
    );
    expect(rejected.status).toBe("FAILED");
    expect(rejected.iteration).toBe(0);
  });

  it("handles BLOCKED escalation abort and rejects empty continue instructions", async () => {
    const graph = createWorkflowGraph({
      agy: new MockAgyAdapter({
        onReview: () => ({
          decision: "BLOCKED",
          issues: ["Need API credentials"],
          instructions: "Provide credentials or abort",
        }),
      }),
      codex: new MockCodexAdapter(),
      verifier: new MockVerifier(),
      checkpointer: new MemorySaver(),
      logger: silentLogger,
    });

    const config = { configurable: { thread_id: "blocked-abort" } };
    await graph.invoke(
      {
        task: "Blocked task",
        repoPath: "C:\\fake\\repo",
        autoApprovePlan: true,
        maxIterations: 3,
      },
      config
    );

    const paused = await graph.getState(config);
    expect(
      (paused.tasks[0]?.interrupts[0]?.value as { type: string })?.type
    ).toBe("human_escalation");

    // Empty instructions must fail strict Zod validation (dedicated thread)
    const invalidEscalationConfig = {
      configurable: { thread_id: "blocked-invalid-resume" },
    };
    await graph.invoke(
      {
        task: "Blocked invalid resume task",
        repoPath: "C:\\fake\\repo",
        autoApprovePlan: true,
        maxIterations: 3,
      },
      invalidEscalationConfig
    );
    await expect(
      graph.invoke(
        new Command({ resume: { action: "continue", instructions: "   " } }),
        invalidEscalationConfig
      )
    ).rejects.toThrow();

    const aborted = await graph.invoke(
      new Command({ resume: { action: "abort", reason: "Cannot proceed" } }),
      config
    );
    expect(aborted.status).toBe("FAILED");
  });

  it("prevents hallucinated APPROVE from reaching DONE when verifyResult.passed is false", async () => {
    let verifyCount = 0;
    const graph = createWorkflowGraph({
      agy: new MockAgyAdapter({
        onReview: () => ({
          decision: "APPROVE",
          issues: [],
          instructions: "Looks good",
        }),
      }),
      codex: new MockCodexAdapter(),
      verifier: new MockVerifier({
        onVerify: () => {
          verifyCount++;
          if (verifyCount === 1) {
            return {
              diff: "+broken",
              verifyResult: {
                passed: false,
                exitCode: 1,
                summary: "Typecheck failed",
                rawErrorTail: "TS2322 error",
                outOfScopeFiles: [],
              },
            };
          }
          return {
            diff: "+fixed",
            verifyResult: {
              passed: true,
              exitCode: 0,
              summary: "All checks passed",
              rawErrorTail: "",
              outOfScopeFiles: [],
            },
          };
        },
      }),
      checkpointer: new MemorySaver(),
      logger: silentLogger,
    });

    const result = await graph.invoke(
      {
        task: "Guard hallucinated approve",
        repoPath: "C:\\fake\\repo",
        autoApprovePlan: true,
        maxIterations: 3,
      },
      { configurable: { thread_id: "hallucinated-approve" } }
    );

    expect(verifyCount).toBe(2);
    expect(result.iteration).toBe(2);
    expect(result.status).toBe("DONE");
  });

  it("still runs verify_node when codex_worker fails with timeout/non-zero exit, then recovers on next iteration", async () => {
    let codexAttempt = 0;
    const codex = new MockCodexAdapter({
      onExecute: (req) => {
        codexAttempt++;
        if (codexAttempt === 1) {
          throw new SubprocessExecutionError("codex timed out after partial edit", {
            command: "codex",
            exitCode: null,
            timedOut: true,
            aborted: false,
            stderr: "timeout",
          });
        }
        return {
          status: "COMPLETED",
          summary: `Recovered on iter ${req.iteration}`,
          modifiedFiles: [...req.plan.allowedFiles],
        };
      },
    });
    const verifier = new MockVerifier({
      onVerify: (req) => {
        if (req.iteration === 1) {
          return {
            diff: "+partial dirty edit",
            verifyResult: {
              passed: false,
              exitCode: 2,
              summary: "Guardrail violation: out-of-scope file left on disk",
              rawErrorTail: "outside.ts",
              outOfScopeFiles: ["outside.ts"],
            },
          };
        }
        return {
          diff: "+clean fix",
          verifyResult: {
            passed: true,
            exitCode: 0,
            summary: "Passed",
            rawErrorTail: "",
            outOfScopeFiles: [],
          },
        };
      },
    });
    const agy = new MockAgyAdapter({
      onReview: (req) => {
        if (!req.verifyResult.passed) {
          expect(req.codexResult?.status).toBe("FAILED");
          return {
            decision: "REVISE",
            issues: ["Revert outside.ts and finish allowed edits"],
            instructions: "Revert outside.ts and complete the change",
          };
        }
        return {
          decision: "APPROVE",
          issues: [],
          instructions: "Clean recovery",
        };
      },
    });

    const graph = createWorkflowGraph({
      agy,
      codex,
      verifier,
      checkpointer: new MemorySaver(),
      logger: silentLogger,
    });

    const result = await graph.invoke(
      {
        task: "Recover from Codex timeout",
        repoPath: "C:\\fake\\repo",
        autoApprovePlan: true,
        maxIterations: 3,
      },
      { configurable: { thread_id: "codex-timeout-verify" } }
    );

    expect(verifier.verifyCalls).toHaveLength(2);
    expect(result.status).toBe("DONE");
    expect(result.iteration).toBe(2);
  });

  it("uses dedicated agyReviewer adapter for review when provided while keeping agy for planner", async () => {
    let plannerPlans = 0;
    let plannerReviews = 0;
    let reviewerReviews = 0;

    const plannerAgy = new MockAgyAdapter({
      onPlan: () => {
        plannerPlans++;
        return {
          steps: ["Step 1"],
          allowedFiles: ["src/a.ts"],
          acceptanceCriteria: ["Passes"],
        };
      },
      onReview: () => {
        plannerReviews++;
        return { decision: "BLOCKED", issues: ["Wrong adapter"], instructions: "" };
      },
    });

    const reviewerAgy = new MockAgyAdapter({
      onReview: () => {
        reviewerReviews++;
        return { decision: "APPROVE", issues: [], instructions: "Approved by reviewer" };
      },
    });

    const graph = createWorkflowGraph({
      agy: plannerAgy,
      agyReviewer: reviewerAgy,
      codex: new MockCodexAdapter(),
      verifier: new MockVerifier({ scenario: "approve" }),
      checkpointer: new MemorySaver(),
      logger: silentLogger,
    });

    const result = await graph.invoke(
      {
        task: "Split planner/reviewer adapters",
        repoPath: "C:\\fake\\repo",
        autoApprovePlan: true,
        maxIterations: 2,
      },
      { configurable: { thread_id: "split-agy-adapters" } }
    );

    expect(result.status).toBe("DONE");
    expect(plannerPlans).toBe(1);
    expect(plannerReviews).toBe(0);
    expect(reviewerReviews).toBe(1);
  });
});

it("never calls Codex when the pre-write checkpoint cannot be saved", async () => {
  class BrokenSaver extends MemorySaver {
    override async put(...args: Parameters<MemorySaver["put"]>) {
      if (args[1].channel_values.workspaceBaseline) throw new Error("disk full");
      return super.put(...args);
    }
  }
  const codex = new MockCodexAdapter();
  const graph = createWorkflowGraph({
    agy: new MockAgyAdapter(), codex, verifier: new MockVerifier(),
    // Keep this persistence fixture independent of the checkout's impact-review gate.
    repoContextCollector: async () => "",
    checkpointer:new BrokenSaver(),logger:silentLogger,
  });
  await expect(graph.invoke({task:"disk failure",repoPath:process.cwd(),autoApprovePlan:true},
    {configurable:{thread_id:"write-failure"},durability:"sync"})).rejects.toThrow(/disk full/);
  expect(codex.calls).toHaveLength(0);
});
