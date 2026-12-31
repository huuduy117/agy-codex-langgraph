import { analyzeImpact, formatImpact } from "./context.js";
import { runSubprocess } from "../adapters/subprocess.js";
import type { AgyAdapter, SubprocessRunnerFn } from "../adapters/types.js";
import {
  withStepTelemetry,
  type WorkflowLogger,
} from "../observability/logger.js";
import { PlanSchema } from "../state/schemas.js";
import {currentSpec,taskWithSpec} from "../state/clarification.js";

export async function collectRepoContext(
  repoPath: string,
  runner: SubprocessRunnerFn = runSubprocess,
  task = "",
): Promise<string> {
  return formatImpact(await analyzeImpact(repoPath, task, runner));
}

export interface AgyPlannerNodeDeps {
  draft?:boolean;
  criteria?: string[];
  epicNotes?: () => string[];
  agy: AgyAdapter;
  logger: WorkflowLogger;
  repoContextCollector?: (repoPath: string, task: string) => Promise<string>;
}

export function createAgyPlannerNode(deps: AgyPlannerNodeDeps) {
  return withStepTelemetry(
    "agy_planner",
    deps.logger,
    async (state, config) => {
      const impact = state.clarification ? state.impact : deps.repoContextCollector
        ? null
        : await analyzeImpact(
            state.repoPath,
            state.task,
            runSubprocess,
            undefined,
            config?.signal,
          );
      const repoContext = state.clarification?.context ?? (impact
        ? formatImpact(impact)
        : await deps.repoContextCollector!(state.repoPath, state.task));
      const rawPlan = await deps.agy.plan(
        {
          task: (deps.draft?"Plan independently integrable tasks, one per step. ":"")+taskWithSpec(state),
          rules:state.rules,
          epicNotes: deps.epicNotes?.(),
          repoPath: state.repoPath,
          repoContext,
        },
        config?.signal,
      );
      const plan = PlanSchema.parse(rawPlan);
      const spec=currentSpec(state.clarification);
      if(spec)plan.acceptanceCriteria=[...new Set([...plan.acceptanceCriteria,...spec.acceptanceCriteria.map(ac=>ac.text)])];
      if(deps.criteria)plan.acceptanceCriteria=[...new Set([...plan.acceptanceCriteria,...deps.criteria])];

      return {
        update: {
          plan,
          impact,
          status: deps.draft?"DONE":"AWAITING_APPROVAL",
        },
        summary: `Planned ${plan.steps.length} step(s) across ${plan.allowedFiles.length} allowed file(s)`,
        routeTo: deps.draft?"done":"human_plan_gate",
      };
    },
  );
}
