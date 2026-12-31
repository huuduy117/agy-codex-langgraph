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
import {interviewSteps,questionGate} from "../nodes/interview.js";
import {writeTests,prepareCi,awaitCi,assertTestsFrozen} from "../nodes/offload.js";
import {currentSpec,type Interview} from "../state/clarification.js";
import type { BaseCheckpointSaver } from "@langchain/langgraph-checkpoint";
import type {
  AgyAdapter,
  CodexAdapter,
  ReviewerAdapter,
  Verifier,
} from "../adapters/types.js";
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
  offload?:boolean;
  ciChecks?:string[];
  draft?:boolean;
  stamp?:(repo:string)=>Promise<string>;
  interview?:{mode:Interview["mode"];limit:number};
  meter?:import("../observability/metrics.js").Meter;
  rules?: RulesOptions;
  epic?: { files: string[]; criteria: string[] };
  epicNotes?: () => string[];
  integration?: IntegrationOptions;
  agy: AgyAdapter;
  agyReviewer?: ReviewerAdapter;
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
  const steps=interviewSteps(deps);
  const entry=deps.interview && deps.interview.mode!=="off"?"requirements_context":"agy_planner";

  if(entry==="requirements_context"&&
    (process.env.LANGCHAIN_TRACING||[process.env.LANGCHAIN_TRACING_V2,process.env.LANGSMITH_TRACING].some(v=>v?.toLowerCase()==="true")))
    throw Error("Disable external tracing before handling private clarification answers.");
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
      s.rules?.block ? "rule_conflict" : entry,
    )
    .addConditionalEdges("rule_conflict", (s) =>
      s.status === "FAILED" ? END : "project_rules",
    )
    .addNode("requirements_context",steps.context)
    .addConditionalEdges("requirements_context",s=>s.clarification?.skipReason?"agy_planner":"clarify")
    .addNode("clarify",steps.ask)
    .addConditionalEdges("clarify",s=>s.clarification?.block?"question_gate":
      s.clarification?.pending?"read_requirement":"agy_planner")
    .addNode("read_requirement",steps.read)
    .addConditionalEdges("read_requirement",s=>s.clarification?.pending?"question_gate":"clarify")
    .addNode("question_gate",questionGate)
    .addConditionalEdges("question_gate",s=>s.status==="FAILED"?END:s.clarification?.pending?"question_gate":"clarify")
    .addNode(
      "agy_planner",
      createAgyPlannerNode({
        draft:deps.draft,
        agy: deps.agy,
        criteria: deps.epic?.criteria,
        epicNotes: deps.epicNotes,
        logger,
        repoContextCollector: deps.repoContextCollector,
      }),
    )
    .addNode("human_plan_gate", createHumanPlanGateNode({ logger }))
    // A synchronous checkpoint must precede the first possible workspace write.
    .addNode("prepare_workspace", async (state) => {
      if (await stale(state)) return { status: "RULES_CHANGED" as const };
      if(currentSpec(state.clarification)?.acceptanceCriteria.some(ac=>!state.plan?.acceptanceCriteria.includes(ac.text)))
        throw Error("Missing required acceptance criterion");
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
        ci:null,integration:null,
      };
    })
    .addNode("write_tests",checked(writeTests(deps)))
    .addConditionalEdges("write_tests",s=>s.status==="RULES_CHANGED"?"project_rules":"codex_worker")
    .addNode("prepare_ci",checked(prepareCi))
    .addConditionalEdges("prepare_ci",s=>s.status==="RULES_CHANGED"?"project_rules":"await_ci")
    .addNode("await_ci",checked(awaitCi(deps)))
    .addConditionalEdges("await_ci",s=>s.status==="RULES_CHANGED"?"project_rules":
      s.status==="DONE"||s.status==="FAILED"?END:s.ci?.status==="failed"?"human_escalation":"final_gate")
    .addNode(
      "codex_worker",
      checked(
        createCodexWorkerNode({
          offload:deps.offload,
          epicNotes: deps.epicNotes,
          codex: deps.codex,
          verifier: deps.verifier,
          logger,
        }),
      ),
    )
    .addNode(
      "verify_node",
      checked(async(s,c)=>{
        if(deps.offload && s.tdd)await assertTestsFrozen(s.repoPath,s.tdd);
        return createVerifyNode({verifier:deps.verifier,logger})(s,c);
      }),
    )
    .addNode(
      "agy_reviewer",
      checked(
        createAgyReviewerNode({
          offload:deps.offload,
          epicNotes: deps.epicNotes,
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
       if(deps.offload && (s.ci?.status!=="passed" || s.ci.sha!==s.integration?.sha))
         throw Error("CI approval required for this candidate");
       const apply=()=>integrate(s,{...deps.integration!,stale:()=>stale(s)},deps.verifier,c.signal);
       return deps.meter?deps.meter.measure("integration",s.iteration,apply):apply();
    })
    .addConditionalEdges("prepare_integration", (s) =>
      s.status === "RULES_CHANGED" ? "project_rules" : deps.offload && !s.integration?.block?"prepare_ci":"final_gate",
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
    .addEdge(START, deps.rules ? "project_rules" : entry)
    .addConditionalEdges("agy_planner",()=>deps.draft?END:"human_plan_gate")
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
      s.status === "RULES_CHANGED" ? "project_rules" : deps.offload?"write_tests":"codex_worker",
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
        [END]: deps.offload?"prepare_ci":END,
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
