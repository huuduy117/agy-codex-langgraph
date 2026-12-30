import { interrupt } from "@langchain/langgraph";
import {testPlan} from "./offload.js";
import {
  withStepTelemetry,
  type WorkflowLogger,
} from "../observability/logger.js";
import { PlanGateResumeSchema, type Plan } from "../state/schemas.js";

export interface PlanApprovalInterruptPayload {
  type: "plan_approval";
  testPlan?:ReturnType<typeof testPlan>;
  impact?: import('./context.js').Impact;
  task: string;
  plan: Plan;
}

export interface HumanPlanGateNodeDeps {
  logger: WorkflowLogger;
}

export function createHumanPlanGateNode(deps: HumanPlanGateNodeDeps) {
  return withStepTelemetry("human_plan_gate", deps.logger, async (state) => {
    if (!state.plan) {
      throw new Error("human_plan_gate reached without a validated plan.");
    }

    if (state.autoApprovePlan && !state.rules && !state.impact?.requiresReview) {
      return {
        update: {
          status: "CODING",
        },
        summary: "Plan auto-approved (autoApprovePlan=true)",
        decision: "AUTO_APPROVE",
        routeTo: "codex_worker",
      };
    }

    // Pure node: zero side effects before interrupt() because LangGraph replays from top on resume.
    const payload: PlanApprovalInterruptPayload = {
      type: "plan_approval",
      testPlan:testPlan(state.plan),
      task: state.task,
      impact: state.impact ?? undefined,
      plan: state.plan,
    };
    const rawResume: unknown = interrupt(payload);
    const decision = PlanGateResumeSchema.parse(rawResume);

    if (decision.action === "approve") {
      return {
        update: {
          status: "CODING",
        },
        summary: "Plan approved by human reviewer",
        decision: "APPROVE_PLAN",
        routeTo: "codex_worker",
      };
    }

    if (decision.action === "edit") {
      return {
        update: {
          plan: decision.plan,
          status: "CODING",
        },
        summary: `Plan edited and approved by human (${decision.plan.allowedFiles.length} allowed files)`,
        decision: "EDIT_PLAN",
        routeTo: "codex_worker",
      };
    }

    return {
      update: {
        status: "FAILED",
      },
      summary: `Plan rejected by human${decision.reason ? `: ${decision.reason}` : ""}`,
      decision: "REJECT_PLAN",
      routeTo: "END",
    };
  });
}
