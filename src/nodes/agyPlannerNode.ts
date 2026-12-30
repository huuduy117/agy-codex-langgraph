import { analyzeImpact, formatImpact } from "./context.js";
import { runSubprocess } from "../adapters/subprocess.js";
import type { AgyAdapter, SubprocessRunnerFn } from "../adapters/types.js";
import {
  withStepTelemetry,
  type WorkflowLogger,
} from "../observability/logger.js";
import { PlanSchema } from "../state/schemas.js";

export async function collectRepoContext(
  repoPath: string,
  runner: SubprocessRunnerFn = runSubprocess,
  task = "",
): Promise<string> {
  return formatImpact(await analyzeImpact(repoPath, task, runner));
}

export interface AgyPlannerNodeDeps {
  criteria?: string[];
  agy: AgyAdapter;
  logger: WorkflowLogger;
  repoContextCollector?: (repoPath: string, task: string) => Promise<string>;
}

export function createAgyPlannerNode(deps: AgyPlannerNodeDeps) {
  return withStepTelemetry(
    "agy_planner",
    deps.logger,
    async (state, config) => {
      const impact = deps.repoContextCollector
        ? null
        : await analyzeImpact(
            state.repoPath,
            state.task,
            runSubprocess,
            undefined,
            config?.signal,
          );
      const repoContext = impact
        ? formatImpact(impact)
        : await deps.repoContextCollector!(state.repoPath, state.task);
      const rawPlan = await deps.agy.plan(
        {
          task: state.task,
          rules:state.rules,
          repoPath: state.repoPath,
          repoContext,
        },
        config?.signal,
      );
      const plan = PlanSchema.parse(rawPlan);
      if(deps.criteria)plan.acceptanceCriteria=[...new Set([...plan.acceptanceCriteria,...deps.criteria])];

      return {
        update: {
          plan,
          impact,
          status: "AWAITING_APPROVAL",
        },
        summary: `Planned ${plan.steps.length} step(s) across ${plan.allowedFiles.length} allowed file(s)`,
        routeTo: "human_plan_gate",
      };
    },
  );
}
