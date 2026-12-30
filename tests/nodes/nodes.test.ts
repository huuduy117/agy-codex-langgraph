import { MemorySaver } from "@langchain/langgraph";
import { describe, expect, it } from "vitest";
import {
  MockAgyAdapter,
  MockCodexAdapter,
  MockVerifier,
} from "../../src/adapters/mockAdapters.js";
import { SchemaValidationError } from "../../src/adapters/schemaEnforcer.js";
import { SubprocessExecutionError } from "../../src/adapters/subprocess.js";
import { createAgyReviewerNode } from "../../src/nodes/agyReviewerNode.js";
import { createCodexWorkerNode } from "../../src/nodes/codexWorkerNode.js";
import { createLogger } from "../../src/observability/logger.js";
import { createCheckpointer } from "../../src/persistence/checkpointer.js";
import type { WorkflowState } from "../../src/state/workflowState.js";

function makeBaseState(overrides: Partial<WorkflowState> = {}): WorkflowState {
  return {
    task: "Implement feature X",
    repoPath: "C:\\fake\\repo",
    autoApprovePlan: true,
    plan: {
      steps: ["Edit src/a.ts"],
      allowedFiles: ["src/a.ts"],
      acceptanceCriteria: ["Tests pass"],
    },
    coverage:null,
    impact: null,
    codexResult: null,
    iterationBaseline: null,
    workspaceBaseline: null,
    diff: "",
    verifyResult: null,
    review: null,
    humanGuidance: null,
    history: [],
    iteration: 0,
    maxIterations: 3,
    status: "CODING",
    ...overrides,
  };
}

describe("createCheckpointer", () => {
  it("returns MemorySaver for memory provider and supports custom sqlite/postgres drivers", () => {
    const mem = createCheckpointer({ provider: "memory" });
    expect(mem).toBeInstanceOf(MemorySaver);

    expect(createCheckpointer({ provider: "sqlite", connectionString: ":memory:" }).constructor.name).toBe("SqliteSaver");

    expect(() =>
      createCheckpointer({
        provider: "postgres",
        connectionString: "postgres://localhost/db",
      })
    ).toThrow(/@langchain\/langgraph-checkpoint-postgres/);

    const fakeSqlite = new MemorySaver();
    const resolved = createCheckpointer(
      { provider: "sqlite", connectionString: "file:./state.db" },
      { sqlite: () => fakeSqlite }
    );
    expect(resolved).toBe(fakeSqlite);
  });
});

describe("codexWorkerNode", () => {
  it("captures workspaceBaseline once when null and reuses it on subsequent iterations", async () => {
    const codex = new MockCodexAdapter();
    const verifier = new MockVerifier();
    const logger = createLogger("json", () => {});
    const node = createCodexWorkerNode({ codex, verifier, logger });

    const first = await node(makeBaseState({ iteration: 0, workspaceBaseline: null }));
    expect(verifier.baselineCalls).toHaveLength(1);
    expect(first.iteration).toBe(1);
    expect(first.status).toBe("VERIFYING");
    expect(first.workspaceBaseline).toEqual({
      headCommit: "mock-head-sha",
      entries: {},
    });

    const second = await node(
      makeBaseState({
        iteration: 1,
        workspaceBaseline: first.workspaceBaseline ?? null,
      })
    );
    expect(verifier.baselineCalls).toHaveLength(1);
    expect(second.iteration).toBe(2);
  });

  it("converts SubprocessExecutionError into FAILED codexResult (continuing to verify_node) while rethrowing SchemaValidationError", async () => {
    const logger = createLogger("json", () => {});
    const verifier = new MockVerifier();

    const crashingCodex = new MockCodexAdapter({
      onExecute: () => {
        throw new SubprocessExecutionError("codex timed out", {
          command: "codex",
          exitCode: null,
          timedOut: true,
          aborted: false,
          stderr: "timeout",
        });
      },
    });

    const nodeCrash = createCodexWorkerNode({
      codex: crashingCodex,
      verifier,
      logger,
    });
    const update = await nodeCrash(makeBaseState());
    expect(update.codexResult?.status).toBe("FAILED");
    expect(update.codexResult?.summary).toContain("timed out");
    expect(update.iteration).toBe(1);
    expect(update.status).toBe("VERIFYING");

    const schemaFailCodex = new MockCodexAdapter({
      onExecute: () => {
        throw new SchemaValidationError("bad schema", {
          attempts: 3,
          issues: ["status: invalid"],
          rawPreview: "{}",
        });
      },
    });

    const nodeSchemaFail = createCodexWorkerNode({
      codex: schemaFailCodex,
      verifier,
      logger,
    });
    await expect(nodeSchemaFail(makeBaseState())).rejects.toThrow(
      SchemaValidationError
    );
  });
});

describe("agyReviewerNode", () => {
  it("downgrades hallucinated APPROVE when verifyResult.passed is false and only sets DONE when both APPROVE and passed", async () => {
    const logger = createLogger("json", () => {});
    const alwaysApproveAgy = new MockAgyAdapter({
      onReview: () => ({
        decision: "APPROVE",
        issues: [],
        instructions: "Looks great",
      }),
    });

    const reviewer = createAgyReviewerNode({ agy: alwaysApproveAgy, logger });

    const blocked = await reviewer(
      makeBaseState({
        iteration: 1,
        maxIterations: 3,
        verifyResult: {
          passed: false,
          exitCode: 1,
          summary: "Unit tests failed",
          rawErrorTail: "AssertionError: expected 1 to be 2",
          outOfScopeFiles: [],
        },
      })
    );

    expect(blocked.review?.decision).toBe("REVISE");
    expect(blocked.status).toBe("CODING");
    expect(blocked.review?.issues.some((i) => /verification failed/i.test(i))).toBe(
      true
    );

    for(const status of ["PARTIAL","FAILED"] as const){
      const denied=await reviewer(makeBaseState({
        codexResult:{status,summary:"Incomplete",modifiedFiles:[]},
        verifyResult:{passed:true,exitCode:0,summary:"OK",rawErrorTail:"",outOfScopeFiles:[]}
      }));
      expect(denied.status).not.toBe("DONE");
    }
    const passed = await reviewer(
      makeBaseState({
        codexResult:{status:"COMPLETED",summary:"Done",modifiedFiles:[]},
        iteration: 3,
        maxIterations: 3,
        verifyResult: {
          passed: true,
          exitCode: 0,
          summary: "All tests passed",
          rawErrorTail: "",
          outOfScopeFiles: [],
        },
      })
    );

    expect(passed.review?.decision).toBe("APPROVE");
    expect(passed.status).toBe("DONE");
  });
});
