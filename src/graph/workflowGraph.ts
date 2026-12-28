import { END, MemorySaver, START, StateGraph } from "@langchain/langgraph";
import type { BaseCheckpointSaver } from "@langchain/langgraph-checkpoint";
import type { AgyAdapter, CodexAdapter, Verifier } from "../adapters/types.js";
import { createAgyPlannerNode } from "../nodes/agyPlannerNode.js";
import { createAgyReviewerNode } from "../nodes/agyReviewerNode.js";
import { createCodexWorkerNode } from "../nodes/codexWorkerNode.js";
import { createHumanEscalationNode } from "../nodes/humanEscalationNode.js";
import { createHumanPlanGateNode } from "../nodes/humanPlanGateNode.js";
import { createVerifyNode } from "../nodes/verifyNode.js";
import {
  createLogger,
  type WorkflowLogger,
} from "../observability/logger.js";
import { createWorkflowState } from "../state/workflowState.js";
import {
  routeAfterEscalation,
  routeAfterPlanGate,
  routeAfterReviewer,
} from "./routing.js";

export interface WorkflowGraphDeps {
  agy: AgyAdapter;
  agyReviewer?: AgyAdapter;
  codex: CodexAdapter;
  verifier: Verifier;
  checkpointer?: BaseCheckpointSaver;
  logger?: WorkflowLogger;
  maxHistoryEntries?: number;
  repoContextCollector?: (repoPath: string) => Promise<string>;
}

export function createWorkflowGraph(deps: WorkflowGraphDeps) {
  const logger = deps.logger ?? createLogger("pretty");
  const checkpointer = deps.checkpointer ?? new MemorySaver();
  const State = createWorkflowState(deps.maxHistoryEntries ?? 20);

  const workflow = new StateGraph(State)
    .addNode(
      "agy_planner",
      createAgyPlannerNode({
        agy: deps.agy,
        logger,
        repoContextCollector: deps.repoContextCollector,
      })
    )
    .addNode("human_plan_gate", createHumanPlanGateNode({ logger }))
    .addNode(
      "codex_worker",
      createCodexWorkerNode({
        codex: deps.codex,
        verifier: deps.verifier,
        logger,
      })
    )
    .addNode(
      "verify_node",
      createVerifyNode({
        verifier: deps.verifier,
        logger,
      })
    )
    .addNode(
      "agy_reviewer",
      createAgyReviewerNode({
        agy: deps.agyReviewer ?? deps.agy,
        logger,
      })
    )
    .addNode("human_escalation", createHumanEscalationNode({ logger }))
    .addEdge(START, "agy_planner")
    .addEdge("agy_planner", "human_plan_gate")
    .addConditionalEdges("human_plan_gate", routeAfterPlanGate, {
      codex_worker: "codex_worker",
      [END]: END,
    })
    .addEdge("codex_worker", "verify_node")
    .addEdge("verify_node", "agy_reviewer")
    .addConditionalEdges("agy_reviewer", routeAfterReviewer, {
      [END]: END,
      codex_worker: "codex_worker",
      human_escalation: "human_escalation",
    })
    .addConditionalEdges("human_escalation", routeAfterEscalation, {
      codex_worker: "codex_worker",
      [END]: END,
    });

  return workflow.compile({ checkpointer });
}
