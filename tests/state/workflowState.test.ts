import { END, START, StateGraph } from "@langchain/langgraph";
import { describe, expect, it } from "vitest";
import {
  CodexExecutionSchema,
  EscalationResumeSchema,
  HistoryEntrySchema,
  PlanGateResumeSchema,
  PlanSchema,
  ReviewSchema,
  VerifyResultSchema,
  mergeAllowedFiles,
  normalizeRelativeRepoPath,
} from "../../src/state/schemas.js";
import { createWorkflowState } from "../../src/state/workflowState.js";

describe("state schemas & path normalization", () => {
  it("normalizes Windows separators and leading ./ in allowedFiles", () => {
    const plan = PlanSchema.parse({
      steps: ["Update handler"],
      allowedFiles: [".\\src\\api\\handler.ts", "./src/api/types.ts", "src//utils/a.ts"],
      acceptanceCriteria: ["Typecheck passes"],
    });
    expect(plan.allowedFiles).toEqual([
      "src/api/handler.ts",
      "src/api/types.ts",
      "src/utils/a.ts",
    ]);
  });

  it("rejects absolute paths, parent traversal, empty paths, and glob characters (*, ?) in allowedFiles", () => {
    const invalidPaths = [
      "",
      "   ",
      ".",
      "./",
      "C:\\repo\\a.ts",
      "c:/repo/a.ts",
      "/etc/passwd",
      "\\\\server\\share\\a.ts",
      "../secret.ts",
      "src/../../a.ts",
      "src/*.ts",
      "src/**/*.ts",
      "src/file?.ts",
    ];

    for (const bad of invalidPaths) {
      expect(() => normalizeRelativeRepoPath(bad)).toThrow();
      expect(
        PlanSchema.safeParse({
          steps: ["step 1"],
          allowedFiles: [bad],
          acceptanceCriteria: ["criteria 1"],
        }).success
      ).toBe(false);
    }
  });

  it("unions and deduplicates addAllowedFiles without overwriting existing paths", () => {
    expect(
      mergeAllowedFiles(["src/a.ts", "src/c.ts"], ["./src\\a.ts", "src/b.ts"])
    ).toEqual(["src/a.ts", "src/c.ts", "src/b.ts"]);
  });

  it("validates HITL resume payloads strictly", () => {
    expect(PlanGateResumeSchema.parse({ action: "approve" })).toEqual({
      action: "approve",
    });

    expect(
      PlanGateResumeSchema.safeParse({
        action: "edit",
        plan: {
          steps: ["s"],
          allowedFiles: ["src/*.ts"],
          acceptanceCriteria: ["c"],
        },
      }).success
    ).toBe(false);

    expect(
      EscalationResumeSchema.parse({ action: "continue", instructions: "Try X" })
    ).toMatchObject({
      action: "continue",
      instructions: "Try X",
      extraIterations: 1,
    });

    expect(
      EscalationResumeSchema.parse({
        action: "continue",
        instructions: "Allow helper",
        extraIterations: 2,
        addAllowedFiles: [".\\src\\helper.ts"],
      })
    ).toEqual({
      action: "continue",
      instructions: "Allow helper",
      extraIterations: 2,
      addAllowedFiles: ["src/helper.ts"],
    });

    expect(
      EscalationResumeSchema.safeParse({ action: "continue", instructions: "" }).success
    ).toBe(false);
  });

  it("validates CodexExecution, VerifyResult, Review, and HistoryEntry schemas", () => {
    expect(
      CodexExecutionSchema.parse({
        status: "COMPLETED",
        summary: "Updated handler",
        modifiedFiles: ["src/a.ts"],
      })
    ).toMatchObject({ status: "COMPLETED" });

    expect(
      VerifyResultSchema.parse({
        passed: true,
        exitCode: 0,
        summary: "All checks passed",
        rawErrorTail: "",
      })
    ).toMatchObject({ passed: true, outOfScopeFiles: [] });

    expect(
      ReviewSchema.parse({
        decision: "REVISE",
        issues: ["Missing edge case"],
        instructions: "Handle null input",
      })
    ).toMatchObject({ decision: "REVISE" });

    expect(
      HistoryEntrySchema.parse({
        timestamp: "2026-12-28T00:00:00Z",
        node: "agy_planner",
        iteration: 0,
        durationMs: 12,
        status: "AWAITING_APPROVAL",
        summary: "Created plan",
      })
    ).toMatchObject({ node: "agy_planner" });
  });
});

describe("WorkflowState reducers", () => {
  it("appends and trims history to maxHistoryEntries keeping newest entries", () => {
    const State = createWorkflowState(3);
    const reducer = State.spec.history.operator;
    const mk = (i: number) => ({
      timestamp: `2026-12-28T00:00:0${i}Z`,
      node: `node_${i}`,
      iteration: i,
      durationMs: 10,
      status: "CODING" as const,
      summary: `step ${i}`,
    });

    let acc = reducer([], [mk(1), mk(2)]);
    acc = reducer(acc, [mk(3), mk(4)]);
    expect(acc.map((e) => e.node)).toEqual(["node_2", "node_3", "node_4"]);
  });

  it("initializes expected defaults on WorkflowState inside StateGraph", async () => {
    const State = createWorkflowState(10);
    const graph = new StateGraph(State)
      .addNode("noop", () => ({}))
      .addEdge(START, "noop")
      .addEdge("noop", END)
      .compile();

    const result = await graph.invoke({ task: "init check" });
    expect(result.task).toBe("init check");
    expect(result.iteration).toBe(0);
    expect(result.maxIterations).toBe(3);
    expect(result.status).toBe("PLANNING");
    expect(result.autoApprovePlan).toBe(false);
    expect(result.history).toEqual([]);
    expect(result.plan).toBeNull();
    expect(result.workspaceBaseline).toBeNull();
  });
});
