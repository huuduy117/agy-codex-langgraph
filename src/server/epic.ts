import { z } from "zod";
import { createHash, randomUUID } from "node:crypto";
import { TaskTierSchema, type TaskTier } from "../config/modelTiers.js";
import type { RunSnapshot } from "../server.js";
import { AllowedFilePathSchema, type Plan } from "../state/schemas.js";

const key = z.string().regex(/^[\w-]{1,64}$/);
const text = z.string().trim().min(1).max(4000);
export const EpicSchema = z
  .object({
    id: key,
    parent:z.object({threadId:z.string().uuid(),revision:z.number().int().positive()}).strict().optional(),
    slots: z.union([z.literal(1), z.literal(2)]).default(1),
    criteria: z.array(text).min(1).max(100),
    tasks: z
      .array(
        z
          .object({
            key,
            task: text,
            depends: z.array(key).max(50),
            files: z.array(AllowedFilePathSchema).min(1).max(200),
            resources: z.array(text).max(50).default([]),
            criteria: z.array(z.number().int().positive()).min(1),
            tier: TaskTierSchema.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(50),
  })
  .strict()
  .superRefine(({ tasks, criteria, slots }, ctx) => {
    const keys = new Set(tasks.map((t) => t.key));
    const issue = (message: string) =>
      ctx.addIssue({ code: "custom", message });
    if (keys.size !== tasks.length) issue("Duplicate task key");
    const assigned = new Set(tasks.flatMap((t) => t.criteria));
    if (
      criteria.some((_, i) => !assigned.has(i + 1)) ||
      [...assigned].some((i) => i > criteria.length)
    )
      issue("Assign every Epic criterion by number");
    if (slots === 2) {
      for (const task of tasks) {
        if (
          task.criteria.every((i) =>
            /^\[manual\](?:\s|$|:)/i.test(criteria[i - 1] ?? ""),
          )
        ) {
          issue(
            "Parallel slots (slots: 2) require automated verification; manual-only tasks must run with slots: 1",
          );
          break;
        }
      }
    }
    const remaining = new Set(keys);
    for (const task of tasks)
      if (
        task.depends.some((d) => !keys.has(d)) ||
        new Set(task.depends).size !== task.depends.length
      )
        issue("Unknown or repeated dependency");
    while (remaining.size) {
      const prev = remaining.size;
      for (const task of tasks)
        if (task.depends.every((d) => !remaining.has(d)))
          remaining.delete(task.key);
      if (remaining.size === prev) {
        issue("Cyclic dependency");
        break;
      }
    }
  });
type Epic = z.infer<typeof EpicSchema>;
export interface Membership extends Omit<
  Epic["tasks"][number],
  "task" | "criteria"
> {
  id: string;
  parent?:Epic["parent"];
  title: string;
  target: string;
  version: string;
  slots: 1 | 2;
  criteria: string[];
  tier?: TaskTier;
  replaces?: string;
  replacedBy?: string;
  overall?: { sha: string; passed: boolean; summary: string };
}
export function draftEpic(plan: Plan): Epic {
  return EpicSchema.parse({
    id: randomUUID(),
    criteria: plan.acceptanceCriteria,
    tasks: plan.steps.map((step, i) => ({
      key: "T" + (i + 1),
      task: step,
      depends: i ? ["T" + i] : [],
      files: plan.allowedFiles,
      criteria: plan.acceptanceCriteria.map((_, n) => n + 1),
    })),
  });
}
export function expandEpic(
  seed: RunSnapshot,
  plan: Epic,
  target: string,
  resolveTaskConfigs?: (tier?: TaskTier) => RunSnapshot["agentConfigs"],
) {
  const version = createHash("sha256")
    .update(
      JSON.stringify([
        seed.queueId,
        seed.task,
        plan,
        target,
        seed.maxIterations,
        seed.autoApprovePlan,
        seed.agentConfigs,
      ]),
    )
    .digest("hex");
  const ids = new Map(plan.tasks.map((task) => [task.key, randomUUID()]));
  return plan.tasks.map(
    ({ key, task, files, resources, criteria, depends, tier }): RunSnapshot => {
      const acceptance = criteria.map((i) => plan.criteria[i - 1]!);
      const description = [
        task,
        "Allowed files: " + files.join(", "),
        ...acceptance,
      ].join("\n");
      const effectiveTier = tier ?? seed.tier;
      return {
        ...seed,
        threadId: ids.get(key)!,
        task: description,
        tier: effectiveTier,
        agentConfigs:
          resolveTaskConfigs && tier ? resolveTaskConfigs(tier) : seed.agentConfigs,
        state: { ...seed.state, task: description },
        visitedEdges: [],
        visitedNodes: [],
        logs: [],
        epic: {
          id: plan.id,
          parent:plan.parent,
          key,
          title: seed.task,
          slots: plan.slots,
          target,
          version,
          files,
          resources,
          criteria: acceptance,
          ...(tier ? { tier } : {}),
          depends: depends.map((k) => ids.get(k)!),
        },
      };
    },
  );
}
export function replacement(
  run: RunSnapshot,
  task: string,
  all: RunSnapshot[],
) {
  const m = run.epic;
  if (run.retired || !m || m.replacedBy || !["failed", "stopped"].includes(run.runStatus))
    throw Error("Only a failed or stopped Epic task can be replaced");
  const affected = all.filter(
    (r) => r.epic?.depends.includes(run.threadId) && !r.epic.replacedBy,
  );
  if (affected.some((r) => r.runStatus !== "queued"))
    throw Error("A dependent task already started. Review the Epic again.");
  const threadId = randomUUID(),
    now = new Date().toISOString();
  const description = [
    task,
    "Allowed files: " + m.files.join(", "),
    ...m.criteria,
  ].join("\n");
  const next: RunSnapshot = {
    ...run,
    threadId,
    createdAt: now,
    updatedAt: now,
    task: description,
    worktree: undefined,
    metrics:undefined,
    childPid: undefined,
    logs: [],
    runStatus: "queued",
    queuePaused: false,
    queueHold: false,
    activeNode: null,
    errorMessage: null,
    visitedNodes: [],
    visitedEdges: [],
    pendingInterrupt: null,
    epic: { ...m, replaces: run.threadId },
    state: {
      task: description,
      repoPath: run.repoPath,
      autoApprovePlan: run.autoApprovePlan,
      iteration: 0,
      maxIterations: run.maxIterations,
      status: "PLANNING",
      history: [],
    },
  };
  const changes = [
    { ...run, updatedAt: now, epic: { ...m, replacedBy: threadId } },
    ...affected.map((r) => ({
      ...r,
      updatedAt: now,
      epic: {
        ...r.epic!,
        depends: r.epic!.depends.map((id) =>
          id === run.threadId ? threadId : id,
        ),
      },
    })),
  ];
  return { next, changes };
}
export function integrated(run?: RunSnapshot) {
  const c = run?.state.integration;
  return run?.runStatus === "done" && !!c?.integrated && c.integrated === c.sha;
}
