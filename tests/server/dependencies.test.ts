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
