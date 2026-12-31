import { it, expect } from "vitest";
import { nextTask } from "../../src/server/runQueue.js";
import type { RunSnapshot } from "../../src/server.js";

function job(
  key: string,
  depends: string[] = [],
  files = [key + ".ts"],
  resources = [key],
  queueId = "ws",
) {
  return {
    snapshot: {
      threadId: key,
      queueId,
      queuePaused: false,
      runStatus: "queued",
      isolate: true,
      finalReview: true,
      state: {},
      epic: {
        id: "billing",
        key,
        depends,
        files,
        resources,
        slots: 2,
        version: "v1",
      },
    } as RunSnapshot,
  };
}
it("6A–D only admits integrated dependencies, preserves FIFO and isolates conflicts", () => {
  const a = job("A"),
    b = job("B", ["A"]),
    c = job("C", ["A"]),
    d = job("D", ["B", "C"]),
    z = job("Z", [], ["z"], ["z"], "other");
  const jobs = [d, a, b, c, z];
  const next = () => nextTask(jobs, "ws");
  expect(next()).toBe(a);
  a.snapshot.runStatus = "done";
  expect(next()).toBeUndefined();
  a.snapshot.state.integration = { integrated: "sha", sha: "sha" } as any;
  expect(next()).toBe(b);
  b.snapshot.runStatus = "running";
  expect(next()).toBe(c);
  c.snapshot.epic!.files = ["B.ts"];
  expect(next()).toBeUndefined();
  c.snapshot.epic!.files = ["C.ts"];
  c.snapshot.epic!.resources = ["B"];
  expect(next()).toBeUndefined();
  c.snapshot.epic!.resources = ["C"];
  c.snapshot.runStatus = "running";
  b.snapshot.runStatus = "failed";
  b.snapshot.queuePaused = true;
  expect(next()).toBeUndefined();
  expect(nextTask(jobs, "other")).toBe(z);
  b.snapshot.queuePaused = false;
  c.snapshot.runStatus = "done";
  c.snapshot.state.integration = { integrated: "2", sha: "2" } as any;
  expect(next()).toBeUndefined();
});

import {
  EpicSchema,
  expandEpic,
  replacement,
  draftEpic,
} from "../../src/server/epic.js";
import { RunStore } from "../../src/persistence/runStore.js";
const diamond = {
  id: "test",
  slots: 2,
  criteria: ["contract"],
  tasks: ["A", "B", "C", "D"].map((key, i) => ({
    key,
    task: key,
    depends: [[], ["A"], ["A"], ["B", "C"]][i],
    files: [key + ".ts"],
    resources: [key],
    criteria: [1],
  })),
};
it("6A rejects malformed, cyclic, duplicate and uncovered plans before creating any rows", () => {
  for (const patch of [
    { key: "B" },
    { depends: ["A"] },
    { depends: ["D"] },
    { depends: ["missing"] },
    { criteria: [2] },
  ]) {
    const copy = structuredClone(diamond);
    Object.assign(copy.tasks[0], patch);
    expect(EpicSchema.safeParse(copy).success).toBe(false);
  }
  expect(
    draftEpic({
      steps: ["edit", "check"],
      allowedFiles: ["a.ts"],
      acceptanceCriteria: ["ok"],
    }).tasks[1]?.depends,
  ).toEqual(["T1"]);
});
it("6B–C replacement rebinds only queued dependents and restart admits D exactly once", () => {
  const store = new RunStore(":memory:");
  try {
    const runs = expandEpic(
      job("seed").snapshot,
      EpicSchema.parse(diamond),
      "main",
    );
    runs[0]!.runStatus = runs[2]!.runStatus = "done";
    runs[0]!.state.integration = runs[2]!.state.integration = {
      sha: "1",
      integrated: "1",
    } as any;
    runs[1]!.runStatus = "failed";
    store.saveAll(runs);
    const { next, changes } = replacement(runs[1]!, "correct B", runs);
    expect(next.epic?.replaces).toBe(runs[1]!.threadId);
    expect(changes[1]?.epic?.depends).toContain(next.threadId);
    store.saveAll([next, ...changes]);
    const load = () => store.load().map((snapshot) => ({ snapshot }));
    expect(nextTask(load(), "ws")?.snapshot.threadId).toBe(next.threadId);
    next.runStatus = "done";
    next.state.integration = { sha: "2", integrated: "2" } as any;
    store.save(next);
    const chosen = nextTask(load(), "ws")!.snapshot;
    expect(chosen.epic?.key).toBe("D");
    chosen.runStatus = "running";
    store.save(chosen);
    expect(nextTask(load(), "ws")).toBeUndefined();
  } finally {
    store.saver.db.close();
  }
});

it("restricts slots: 2 to tasks with automated verification and preserves optional tier", () => {
  const manualDraft = draftEpic({
    steps: ["Check layout", "Confirm copy"],
    allowedFiles: ["web/src/App.tsx"],
    acceptanceCriteria: ["[manual] Visually verify spacing"],
  });
  expect(manualDraft.slots).toBe(1);
  expect(manualDraft.tasks[1]?.depends).toEqual(["T1"]);

  const parallelManual = {
    id: "manual-parallel",
    slots: 2,
    criteria: ["[MANUAL] inspect UI", "Unit tests pass"],
    tasks: [
      {
        key: "A",
        task: "Inspect UI",
        depends: [],
        files: ["a.ts"],
        resources: ["ui"],
        criteria: [1],
      },
      {
        key: "B",
        task: "Update logic",
        depends: [],
        files: ["b.ts"],
        resources: ["core"],
        criteria: [2],
      },
    ],
  };
  expect(EpicSchema.safeParse(parallelManual).success).toBe(false);

  const parallelMixed = {
    ...parallelManual,
    id: "mixed-parallel",
    tasks: [
      { ...parallelManual.tasks[0]!, criteria: [1, 2] },
      parallelManual.tasks[1]!,
    ],
  };
  expect(EpicSchema.safeParse(parallelMixed).success).toBe(true);

  const sequentialManual = { ...parallelManual, id: "seq-manual", slots: 1 };
  expect(EpicSchema.safeParse(sequentialManual).success).toBe(true);

  const tiered = EpicSchema.parse({
    id: "tiered",
    slots: 1,
    criteria: ["Passes"],
    tasks: [
      {
        key: "T1",
        task: "Rename symbol",
        depends: [],
        files: ["a.ts"],
        criteria: [1],
        tier: "mechanical",
      },
      {
        key: "T2",
        task: "Legacy task without tier",
        depends: ["T1"],
        files: ["b.ts"],
        criteria: [1],
      },
    ],
  });
  const expanded = expandEpic(
    job("seed").snapshot,
    tiered,
    "main",
    (tier) =>
      ({
        agyPlanner: { model: `planner-${tier ?? "default"}`, effort: null },
        codexWorker: { model: `worker-${tier ?? "default"}`, effort: null },
        agyReviewer: { model: `reviewer-${tier ?? "default"}`, effort: null },
      }) as RunSnapshot["agentConfigs"],
  );
  expect(expanded[0]?.epic?.tier).toBe("mechanical");
  expect(expanded[0]?.tier).toBe("mechanical");
  expect(expanded[0]?.agentConfigs.codexWorker.model).toBe("worker-mechanical");
  expect(expanded[1]?.epic?.tier).toBeUndefined();
  expect(expanded[1]?.tier).toBeUndefined();
  expect(expanded[1]?.agentConfigs).toEqual(job("seed").snapshot.agentConfigs);
});

it("allows parked isolated tasks to unblock independent isolated work while preserving conflicts and unpark priority", () => {
  const parked = job("parked");
  parked.snapshot.runStatus = "paused";
  parked.snapshot.parked = true;
  const first = job("first"), second = job("second");
  first.snapshot.runStatus = second.snapshot.runStatus = "running";
  expect(nextTask([parked, first, second], "ws", parked)).toBeUndefined();
  expect(nextTask([parked, first], "ws", parked)).toBe(parked);
  first.snapshot.epic!.files = ["PARKED.ts"];
  expect(nextTask([parked, first], "ws", parked)).toBeUndefined();
  expect(parked.snapshot.parked).toBe(true);

  // Case 1: independent isolated paused+parked A (even with slots: 1) does not block isolated queued B
  const a = job("A");
  a.snapshot.epic!.slots = 1;
  a.snapshot.runStatus = "paused";
  a.snapshot.parked = true;
  const b = job("B");
  b.snapshot.epic!.slots = 1;
  expect(nextTask([a, b], "ws")).toBe(b);

  // Case 2a: dependent queued B stays blocked
  const bDep = job("B", ["A"]);
  bDep.snapshot.epic!.slots = 1;
  expect(nextTask([a, bDep], "ws")).toBeUndefined();

  // Case 2b: overlapping files or resources (case-insensitive) stays blocked
  const bFile = job("B", [], ["a.TS"], ["B"]);
  bFile.snapshot.epic!.slots = 1;
  expect(nextTask([a, bFile], "ws")).toBeUndefined();
  const bRes = job("B", [], ["B.ts"], ["a"]);
  bRes.snapshot.epic!.slots = 1;
  expect(nextTask([a, bRes], "ws")).toBeUndefined();

  // Case 2c: non-isolated A or B never jumps the queue
  const aShared = job("A");
  aShared.snapshot.epic!.slots = 1;
  aShared.snapshot.runStatus = "paused";
  aShared.snapshot.parked = true;
  aShared.snapshot.isolate = false;
  expect(nextTask([aShared, b], "ws")).toBeUndefined();
  const bShared = job("B");
  bShared.snapshot.epic!.slots = 1;
  bShared.snapshot.isolate = false;
  expect(nextTask([a, bShared], "ws")).toBeUndefined();

  // Case 3: unparked queued C gets priority over earlier queued D
  const d = job("D");
  const c = job("C");
  c.snapshot.unparkedAt = "2026-12-31T00:00:01.000Z";
  expect(nextTask([d, c], "ws")).toBe(c);

  // Case 4: legacy paused snapshot without parked fields still blocks queue (slots: 1)
  const legacy = job("L");
  legacy.snapshot.epic!.slots = 1;
  legacy.snapshot.runStatus = "paused";
  expect(nextTask([legacy, b], "ws")).toBeUndefined();
});
