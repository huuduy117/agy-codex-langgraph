import {
  readRules,
  ruleConflict,
  type RulesOptions,
} from "../nodes/projectRules.js";
import type { LangGraphRunnableConfig } from "@langchain/langgraph";
import type {
  WorkflowState,
  WorkflowStateUpdate,
} from "../state/workflowState.js";
import {
  finalGate,
  prepareIntegration,
  integrate,
  type IntegrationOptions,
} from "../nodes/integration.js";
import { reviewTarget, reviewPart } from "../nodes/reviewParts.js";
import { createQualityGate, needsQualityGate } from "../nodes/qualityGate.js";
import { END, MemorySaver, START, StateGraph } from "@langchain/langgraph";
import type { BaseCheckpointSaver } from "@langchain/langgraph-checkpoint";
import type { AgyAdapter, CodexAdapter, Verifier } from "../adapters/types.js";
import { createAgyPlannerNode } from "../nodes/agyPlannerNode.js";
import { createAgyReviewerNode } from "../nodes/agyReviewerNode.js";
import { createCodexWorkerNode } from "../nodes/codexWorkerNode.js";
import { createHumanEscalationNode } from "../nodes/humanEscalationNode.js";
import { createHumanPlanGateNode } from "../nodes/humanPlanGateNode.js";
import { createVerifyNode } from "../nodes/verifyNode.js";
import { createLogger, type WorkflowLogger } from "../observability/logger.js";
import { createWorkflowState } from "../state/workflowState.js";
import {
  routeAfterEscalation,
  routeAfterPlanGate,
  routeAfterReviewer,
} from "./routing.js";

export interface WorkflowGraphDeps {
  meter?:import("../observability/metrics.js").Meter;
  rules?: RulesOptions;
  epic?: { files: string[]; criteria: string[] };
  integration?: IntegrationOptions;
  agy: AgyAdapter;
  agyReviewer?: AgyAdapter;
  codex: CodexAdapter;
  verifier: Verifier;
  checkpointer?: BaseCheckpointSaver;
  logger?: WorkflowLogger;
  maxHistoryEntries?: number;
  repoContextCollector?: (repoPath: string, task: string) => Promise<string>;
}

export function createWorkflowGraph(deps: WorkflowGraphDeps) {
  const logger = deps.logger ?? createLogger("pretty");
  const checkpointer = deps.checkpointer ?? new MemorySaver();
  const State = createWorkflowState(deps.maxHistoryEntries ?? 20);

  const stale = async (state: WorkflowState) =>
    deps.rules &&
    (await readRules(deps.rules, state))?.version !== state.rules?.version;
  type Step = (
    s: WorkflowState,
    c: LangGraphRunnableConfig,
  ) => Promise<WorkflowStateUpdate>;
  const checked =
    (step: Step): Step =>
    async (s, c) => {
      if (await stale(s)) return { status: "RULES_CHANGED" };
      const update = await step(s, c);
      if (update.status === "DONE" && (await stale(s)))
        return { status: "RULES_CHANGED" };
      return update;
    };
  const workflow = new StateGraph(State)
    .addNode("project_rules", async (s): Promise<WorkflowStateUpdate> => {
      const rules = await readRules(deps.rules!, s);
      return {
        rules,
        autoApprovePlan: rules || s.rules ? false : s.autoApprovePlan,
        review: null,
        coverage: null,
        verifyResult: null,
        integration: null,
        status: rules?.block ? "AWAITING_APPROVAL" : "PLANNING",
      };
    })
    .addNode("rule_conflict", ruleConflict)
    .addConditionalEdges("project_rules", (s) =>
      s.rules?.block ? "rule_conflict" : "agy_planner",
    )
    .addConditionalEdges("rule_conflict", (s) =>
      s.status === "FAILED" ? END : "project_rules",
    )
    .addNode(
      "agy_planner",
      createAgyPlannerNode({
        agy: deps.agy,
        criteria: deps.epic?.criteria,
        logger,
        repoContextCollector: deps.repoContextCollector,
      }),
    )
    .addNode("human_plan_gate", createHumanPlanGateNode({ logger }))
    // A synchronous checkpoint must precede the first possible workspace write.
    .addNode("prepare_workspace", async (state) => {
      if (await stale(state)) return { status: "RULES_CHANGED" as const };
      if (
        deps.epic &&
        (!state.plan ||
          state.plan.allowedFiles.some(
            (file) => !deps.epic!.files.includes(file),
          ) ||
          deps.epic.criteria.some(
            (text) => !state.plan!.acceptanceCriteria.includes(text),
          ))
      )
        throw Error("Plan violates the approved Epic scope or criteria.");
      const before = await deps.verifier.captureBaseline(state.repoPath);
      return {
        workspaceBaseline: state.workspaceBaseline ?? before,
        iterationBaseline: before,
      };
    })
    .addNode(
      "codex_worker",
      checked(
        createCodexWorkerNode({
          codex: deps.codex,
          verifier: deps.verifier,
          logger,
        }),
      ),
    )
    .addNode(
      "verify_node",
      checked(
        createVerifyNode({
          verifier: deps.verifier,
          logger,
        }),
      ),
    )
    .addNode(
      "agy_reviewer",
      checked(
        createAgyReviewerNode({
          finalReview: !!deps.integration,
          verifier: deps.verifier,
          agy: deps.agyReviewer ?? deps.agy,
          logger,
        }),
      ),
    )
    .addNode(
      "review_part",
      checked(reviewPart(deps.agyReviewer ?? deps.agy, deps.verifier)),
    )
    .addConditionalEdges("review_part", (s) =>
      s.status === "RULES_CHANGED" ? "project_rules" : reviewTarget(s),
    )
    .addNode("quality_gate", createQualityGate(deps.verifier))
    .addNode("human_escalation", createHumanEscalationNode({ logger }))
    .addNode(
      "prepare_integration",
      checked((s, c) =>
        prepareIntegration(
          s,
          deps.integration!,
          deps.verifier,
          deps.agyReviewer ?? deps.agy,
          c.signal,
        ),
      ),
    )
    .addNode("final_gate", finalGate)
    .addNode("apply_integration",(s,c)=>{
       const apply=()=>integrate(s,{...deps.integration!,stale:()=>stale(s)},deps.verifier,c.signal);
       return deps.meter?deps.meter.measure("integration",s.iteration,apply):apply();
    })
    .addConditionalEdges("prepare_integration", (s) =>
      s.status === "RULES_CHANGED" ? "project_rules" : "final_gate",
    )
    .addConditionalEdges(
      "final_gate",
      (s) =>
        (
          ({
            VERIFYING: "verify_node",
            FAILED: END,
            CODING: "prepare_workspace",
            AWAITING_APPROVAL: "human_escalation",
            INTEGRATING: "apply_integration",
          }) as Record<string, string>
        )[s.status] ?? "final_gate",
    )
    .addConditionalEdges("apply_integration", (s) =>
      s.status === "RULES_CHANGED"
        ? "project_rules"
        : s.status === "DONE"
          ? END
          : "final_gate",
    )
    .addEdge(START, deps.rules ? "project_rules" : "agy_planner")
    .addEdge("agy_planner", "human_plan_gate")
    .addConditionalEdges(
      "human_plan_gate",
      (s) =>
        s.status !== "FAILED" && s.rules && s.iteration >= s.maxIterations
          ? "verify_node"
          : routeAfterPlanGate(s),
      {
        verify_node: "verify_node",
        codex_worker: "prepare_workspace",
        [END]: END,
      },
    )
    .addConditionalEdges("prepare_workspace", (s) =>
      s.status === "RULES_CHANGED" ? "project_rules" : "codex_worker",
    )
    .addConditionalEdges("codex_worker", (s) =>
      s.status === "RULES_CHANGED" ? "project_rules" : "verify_node",
    )
    .addConditionalEdges("verify_node", (state) =>
      state.status === "RULES_CHANGED"
        ? "project_rules"
        : needsQualityGate(state)
          ? "quality_gate"
          : reviewTarget(state),
    )
    .addConditionalEdges("quality_gate", (state) =>
      state.status === "FAILED" ? END : reviewTarget(state),
    )
    .addConditionalEdges(
      "agy_reviewer",
      (s) =>
        s.status === "RULES_CHANGED" ? "project_rules" : routeAfterReviewer(s),
      {
        project_rules: "project_rules",
        prepare_integration: "prepare_integration",
        [END]: END,
        codex_worker: "prepare_workspace",
        human_escalation: "human_escalation",
      },
    )
    .addConditionalEdges("human_escalation", routeAfterEscalation, {
      codex_worker: "prepare_workspace",
      [END]: END,
    });

  return workflow.compile({ checkpointer });
}
