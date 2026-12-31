import { integrated } from "./epic.js";
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { runSubprocess } from "../adapters/subprocess.js";
import type { RunSnapshot } from "../server.js";

export async function workspaceKey(repoPath: string, dryRun: boolean) {
  const cwd = await realpath(repoPath);
  const result = await runSubprocess({
    command: "git",
    args: ["rev-parse", "--show-toplevel"],
    cwd,
    timeoutMs: 5000,
  });
  const root = result.exitCode === 0 ? result.stdout.trim() : "";
  if (!root && !dryRun) throw new Error("Real CLI requires a Git worktree.");
  const dir = root ? await realpath(root) : cwd;
  return createHash("sha256")
    .update(process.platform === "win32" ? dir.toLowerCase() : dir)
    .digest("hex");
}

function isParkedIsolated(run: RunSnapshot): boolean {
  return (
    run.runStatus === "paused" && Boolean(run.parked) && Boolean(run.isolate)
  );
}

function conflictsWithParked(
  candidate: RunSnapshot,
  parkedRun: RunSnapshot,
): boolean {
  if (!candidate.isolate || !parkedRun.isolate) return true;
  if (
    candidate.epic?.depends.includes(parkedRun.threadId) ||
    parkedRun.epic?.depends.includes(candidate.threadId)
  ) {
    return true;
  }
  const parkedKeys = new Set(
    [
      ...(parkedRun.epic?.files ?? []),
      ...(parkedRun.epic?.resources ?? []),
    ].map((v) => v.toLowerCase()),
  );
  const candidateKeys = [
    ...(candidate.epic?.files ?? []),
    ...(candidate.epic?.resources ?? []),
  ];
  if (
    parkedKeys.size === 0 ||
    candidateKeys.length === 0 ||
    candidateKeys.some((v) => parkedKeys.has(v.toLowerCase()))
  ) {
    return true;
  }
  return false;
}

// Map insertion order is restored from SQLite rowid, including after a restart.
export function nextTask<T extends { snapshot: RunSnapshot }>(
  sessions: Iterable<T>,
  queueId: string,
  resume?: T,
) {
  const local = Array.from(sessions).filter(
    (s) => s.snapshot.queueId === queueId,
  );
  if (
    local.some(
      (s) =>
        s.snapshot.queuePaused ||
        s.snapshot.runStatus === "stopping" ||
        s.snapshot.runStatus === "interrupted",
    )
  )
    return;
  const parked = local.filter((s) => s !== resume && isParkedIsolated(s.snapshot));
  const active = local.filter(
    (s) =>
      ["running", "paused", "interrupted", "stopping"].includes(
        s.snapshot.runStatus,
      ) && !isParkedIsolated(s.snapshot),
  );
  if (active.length >= 2) return;
  const byId = new Map(local.map((s) => [s.snapshot.threadId, s.snapshot]));
  const queued = local
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => resume
      ? item === resume && isParkedIsolated(item.snapshot)
      : item.snapshot.runStatus === "queued")
    .sort((a, b) => {
      const aUnpark = a.item.snapshot.unparkedAt;
      const bUnpark = b.item.snapshot.unparkedAt;
      if (aUnpark && bUnpark) {
        return aUnpark < bUnpark ? -1 : aUnpark > bUnpark ? 1 : a.index - b.index;
      }
      if (aUnpark) return -1;
      if (bUnpark) return 1;
      return a.index - b.index;
    });
  for (const { item } of queued) {
    const run = item.snapshot,
      epic = run.epic;
    if (
      epic &&
      !epic.depends.every((id) => {
        const prior = byId.get(id);
        return (
          prior?.epic?.version === epic.version &&
          !prior.epic.replacedBy &&
          integrated(prior)
        );
      })
    )
      continue;
    if (parked.some((p) => conflictsWithParked(run, p.snapshot))) continue;
    if (!active.length) return item;
    const other = active[0]!.snapshot,
      b = other.epic;
    if (
      !run.isolate ||
      !other.isolate ||
      epic?.slots !== 2 ||
      b?.version !== epic.version ||
      !b.resources.length ||
      !epic.resources.length
    )
      continue;
    const keys = new Set(
      [...b.files, ...b.resources].map((v) => v.toLowerCase()),
    );
    if (
      ![...epic.files, ...epic.resources].some((v) => keys.has(v.toLowerCase()))
    )
      return item;
  }
  return undefined;
}
