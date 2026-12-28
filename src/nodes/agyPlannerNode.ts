import { readFile } from "node:fs/promises";
import path from "node:path";
import { runSubprocess } from "../adapters/subprocess.js";
import type { AgyAdapter, SubprocessRunnerFn } from "../adapters/types.js";
import {
  withStepTelemetry,
  type WorkflowLogger,
} from "../observability/logger.js";
import { PlanSchema } from "../state/schemas.js";

export async function collectRepoContext(
  repoPath: string,
  runner: SubprocessRunnerFn = runSubprocess
): Promise<string> {
  const parts: string[] = [];

  try {
    const lsRes = await runner({
      command: "git",
      args: ["ls-files"],
      cwd: repoPath,
      timeoutMs: 10_000,
    });
    if (lsRes.exitCode === 0 && lsRes.stdout.trim().length > 0) {
      const files = lsRes.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      const capped = files.slice(0, 200);
      const overflow =
        files.length > capped.length
          ? `\n... (${files.length - capped.length} more files omitted)`
          : "";
      parts.push(`Tracked files:\n${capped.join("\n")}${overflow}`);
    }
  } catch {
    // Repo may not be initialized or git unavailable in dry-run
  }

  try {
    const pkgRaw = await readFile(path.join(repoPath, "package.json"), "utf8");
    const cappedPkg =
      pkgRaw.length > 4000 ? `${pkgRaw.slice(0, 4000)}\n...[truncated]` : pkgRaw;
    parts.push(`package.json:\n${cappedPkg}`);
  } catch {
    // Optional package.json
  }

  return parts.join("\n\n");
}

export interface AgyPlannerNodeDeps {
  agy: AgyAdapter;
  logger: WorkflowLogger;
  repoContextCollector?: (repoPath: string) => Promise<string>;
}

export function createAgyPlannerNode(deps: AgyPlannerNodeDeps) {
  const collectContext = deps.repoContextCollector ?? collectRepoContext;

  return withStepTelemetry("agy_planner", deps.logger, async (state, config) => {
    const repoContext = await collectContext(state.repoPath);
    const rawPlan = await deps.agy.plan(
      {
        task: state.task,
        repoPath: state.repoPath,
        repoContext,
      },
      config?.signal
    );
    const plan = PlanSchema.parse(rawPlan);

    return {
      update: {
        plan,
        status: "AWAITING_APPROVAL",
      },
      summary: `Planned ${plan.steps.length} step(s) across ${plan.allowedFiles.length} allowed file(s)`,
      routeTo: "human_plan_gate",
    };
  });
}
