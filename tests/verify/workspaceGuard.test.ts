import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runSubprocess } from "../../src/adapters/subprocess.js";
import {
  DeterministicVerifier,
  readBoundedFilePrefix,
} from "../../src/verify/verifier.js";
import {
  WorkspaceGuard,
  parseGitStatusPorcelainZ,
} from "../../src/verify/workspaceGuard.js";

const tempRepos: string[] = [];

async function git(repo: string, args: string[]): Promise<void> {
  const res = await runSubprocess({
    command: "git",
    args,
    cwd: repo,
    timeoutMs: 15_000,
  });
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  }
}

async function createTempGitRepo(withInitialCommit = true): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "agy-guard-repo-"));
  tempRepos.push(dir);
  await git(dir, ["init"]);
  await git(dir, ["config", "user.email", "test@example.com"]);
  await git(dir, ["config", "user.name", "Test User"]);
  // Prevent git from quoting non-ASCII in other commands; status -z never quotes anyway
  await git(dir, ["config", "core.quotepath", "false"]);

  if (withInitialCommit) {
    await writeFile(path.join(dir, "allowed.ts"), "export const v = 1;\n", "utf8");
    await writeFile(path.join(dir, "outside.txt"), "initial outside\n", "utf8");
    await git(dir, ["add", "."]);
    await git(dir, ["commit", "-m", "initial commit"]);
  }

  return dir;
}

afterEach(async () => {
  while (tempRepos.length > 0) {
    const dir = tempRepos.pop()!;
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

describe("parseGitStatusPorcelainZ", () => {
  it("parses standard and 2-path rename/copy NUL-delimited records accurately", () => {
    const raw =
      " M src/a.ts\0R  src/new name.ts\0src/old name.ts\0?? thư mục/tệp mẫu.ts\0";
    const parsed = parseGitStatusPorcelainZ(raw);
    expect(parsed).toEqual([
      { statusCode: " M", path: "src/a.ts" },
      { statusCode: "R ", path: "src/new name.ts", origPath: "src/old name.ts" },
      { statusCode: "??", path: "thư mục/tệp mẫu.ts" },
    ]);
  });
});

describe("WorkspaceGuard on real Git repositories", () => {
  const guard = new WorkspaceGuard();

  it("handles Unicode and space paths accurately via -z", async () => {
    const repo = await createTempGitRepo();
    const baseline = await guard.captureBaseline(repo);

    const unicodeRel = "thư mục/tệp mẫu.ts";
    await mkdir(path.join(repo, "thư mục"), { recursive: true });
    await writeFile(path.join(repo, unicodeRel), "export const ok = true;\n", "utf8");

    const inspection = await guard.inspectChanges(repo, baseline, [unicodeRel]);
    expect(inspection.changedFiles).toEqual([unicodeRel]);
    expect(inspection.outOfScopeFiles).toEqual([]);
    expect(inspection.headChanged).toBe(false);
  });

  it("passes when a pre-existing dirty file outside allowedFiles is untouched", async () => {
    const repo = await createTempGitRepo();
    await writeFile(path.join(repo, "outside.txt"), "dirty before workflow\n", "utf8");

    const baseline = await guard.captureBaseline(repo);

    await writeFile(path.join(repo, "allowed.ts"), "export const v = 2;\n", "utf8");

    const inspection = await guard.inspectChanges(repo, baseline, ["allowed.ts"]);
    expect(inspection.changedFiles).toEqual(["allowed.ts"]);
    expect(inspection.outOfScopeFiles).toEqual([]);
  });

  it("fails when Codex overwrites a pre-existing dirty file outside allowedFiles (SHA-256 detection)", async () => {
    const repo = await createTempGitRepo();
    await writeFile(path.join(repo, "outside.txt"), "dirty v1\n", "utf8");

    const baseline = await guard.captureBaseline(repo);

    // Codex mutates the already-dirty outside file!
    await writeFile(path.join(repo, "outside.txt"), "dirty v2 overwritten!\n", "utf8");

    const inspection = await guard.inspectChanges(repo, baseline, ["allowed.ts"]);
    expect(inspection.outOfScopeFiles).toContain("outside.txt");
  });

  it("fails on untracked file and on git rename (R) touching a path outside allowedFiles", async () => {
    const repo = await createTempGitRepo();
    const baseline = await guard.captureBaseline(repo);

    await writeFile(path.join(repo, "sneaky.ts"), "bad\n", "utf8");
    const untrackedInspection = await guard.inspectChanges(repo, baseline, [
      "allowed.ts",
    ]);
    expect(untrackedInspection.outOfScopeFiles).toContain("sneaky.ts");

    await rm(path.join(repo, "sneaky.ts"), { force: true });
    await git(repo, ["mv", "outside.txt", "renamed-allowed.ts"]);

    const renameInspection = await guard.inspectChanges(repo, baseline, [
      "allowed.ts",
      "renamed-allowed.ts",
    ]);
    expect(renameInspection.outOfScopeFiles).toContain("outside.txt");
  });

  it("handles unborn Git repository (0 commits) without crashing", async () => {
    const repo = await createTempGitRepo(false);
    const baseline = await guard.captureBaseline(repo);
    expect(baseline.headCommit).toBeNull();

    await writeFile(path.join(repo, "first.ts"), "export const x = 1;\n", "utf8");
    const verifier = new DeterministicVerifier({
      verifyCommands: [`"${process.execPath}" -e "process.exit(0)"`],
      verifyTimeoutMs: 10_000,
      maxDiffChars: 24_000,
      maxErrorTailChars: 8_000,
    });

    const outcome = await verifier.verify({
      repoPath: repo,
      plan: {
        steps: ["Create first.ts"],
        allowedFiles: ["first.ts"],
        acceptanceCriteria: ["Passes"],
      },
      baseline,
      iteration: 1,
    });

    expect(outcome.verifyResult.passed).toBe(true);
    expect(outcome.diff).toContain("first.ts");
  });
});

describe("DeterministicVerifier diff scoping, truncation, and fail-fast", () => {
  it("scopes git diff strictly to changedFiles so huge pre-existing dirty files are excluded", async () => {
    const repo = await createTempGitRepo();
    const hugeMarker = "HUGE_PREEXISTING_DIRTY_LINE_";
    await writeFile(
      path.join(repo, "outside.txt"),
      Array.from({ length: 500 }, (_, i) => `${hugeMarker}${i}`).join("\n") + "\n",
      "utf8"
    );

    const verifier = new DeterministicVerifier({
      verifyCommands: [`"${process.execPath}" -e "process.exit(0)"`],
      verifyTimeoutMs: 10_000,
      maxDiffChars: 24_000,
      maxErrorTailChars: 8_000,
    });

    const baseline = await verifier.captureBaseline(repo);
    await writeFile(path.join(repo, "allowed.ts"), "export const v = 999;\n", "utf8");

    const outcome = await verifier.verify({
      repoPath: repo,
      plan: {
        steps: ["Edit allowed.ts"],
        allowedFiles: ["allowed.ts"],
        acceptanceCriteria: ["Passes"],
      },
      baseline,
      iteration: 1,
    });

    expect(outcome.verifyResult.passed).toBe(true);
    expect(outcome.diff).toContain("export const v = 999;");
    expect(outcome.diff).not.toContain(hugeMarker);
  });

  it("truncates diff at maxDiffChars, keeps error tail at maxErrorTailChars, and skips commands on guardrail violation", async () => {
    const repo = await createTempGitRepo();

    const verifier = new DeterministicVerifier({
      verifyCommands: [
        `"${process.execPath}" -e "console.error('HEAD_NOISE_' + 'x'.repeat(500) + 'TAIL_CRITICAL_ERROR'); process.exit(1)"`,
      ],
      verifyTimeoutMs: 10_000,
      maxDiffChars: 200,
      maxErrorTailChars: 80,
    });

    const baseline = await verifier.captureBaseline(repo);
    await writeFile(
      path.join(repo, "allowed.ts"),
      `export const big = "${"Z".repeat(600)}";\n`,
      "utf8"
    );

    const failedCheck = await verifier.verify({
      repoPath: repo,
      plan: {
        steps: ["Edit allowed.ts"],
        allowedFiles: ["allowed.ts"],
        acceptanceCriteria: ["Passes"],
      },
      baseline,
      iteration: 1,
    });

    expect(failedCheck.verifyResult.passed).toBe(false);
    expect(failedCheck.verifyResult.exitCode).toBe(1);
    expect(failedCheck.diff).toContain("diff truncated");
    expect(failedCheck.verifyResult.rawErrorTail).toContain("TAIL_CRITICAL_ERROR");
    expect(failedCheck.verifyResult.rawErrorTail).not.toContain("HEAD_NOISE_");

    // Guardrail violation skips verify commands and returns exitCode 2
    await writeFile(path.join(repo, "outside.txt"), "unauthorized edit\n", "utf8");
    const guardrailFail = await verifier.verify({
      repoPath: repo,
      plan: {
        steps: ["Edit allowed.ts"],
        allowedFiles: ["allowed.ts"],
        acceptanceCriteria: ["Passes"],
      },
      baseline,
      iteration: 2,
    });

    expect(guardrailFail.verifyResult.passed).toBe(false);
    expect(guardrailFail.verifyResult.exitCode).toBe(2);
    expect(guardrailFail.verifyResult.outOfScopeFiles).toContain("outside.txt");
    expect(guardrailFail.verifyResult.rawErrorTail).not.toContain("TAIL_CRITICAL_ERROR");
  });

  it("resolves Git worktree root (--show-toplevel) when repoPath is a subdirectory and detects SHA-256 overwrite + untracked preview", async () => {
    const repo = await createTempGitRepo();
    const subDir = path.join(repo, "packages", "app");
    await mkdir(subDir, { recursive: true });
    await writeFile(path.join(repo, "outside.txt"), "dirty v1\n", "utf8");

    const verifier = new DeterministicVerifier({
      verifyCommands: [`"${process.execPath}" -e "process.exit(0)"`],
      verifyTimeoutMs: 10_000,
      maxDiffChars: 24_000,
      maxErrorTailChars: 8_000,
    });

    const baseline = await verifier.captureBaseline(subDir);
    expect(baseline.entries["outside.txt"]?.exists).toBe(true);
    expect(baseline.entries["outside.txt"]?.workingSha256).toBeTruthy();

    // Create a new untracked file inside packages/app and also overwrite outside.txt
    await writeFile(path.join(subDir, "new.ts"), "export const sub = 1;\n", "utf8");
    await writeFile(path.join(repo, "outside.txt"), "dirty v2 overwritten\n", "utf8");

    const outcome = await verifier.verify({
      repoPath: subDir,
      plan: {
        steps: ["Create packages/app/new.ts"],
        allowedFiles: ["packages/app/new.ts"],
        acceptanceCriteria: ["Passes"],
      },
      baseline,
      iteration: 1,
    });

    expect(outcome.verifyResult.passed).toBe(false);
    expect(outcome.verifyResult.outOfScopeFiles).toContain("outside.txt");
    expect(outcome.diff).toContain("export const sub = 1;");
    expect(outcome.diff).not.toContain("dirty v2 overwritten");
  });

  it("reads only bounded prefix bytes of huge untracked files without buffering the whole file", async () => {
    const repo = await createTempGitRepo();
    const verifier = new DeterministicVerifier({
      verifyCommands: [`"${process.execPath}" -e "process.exit(0)"`],
      verifyTimeoutMs: 10_000,
      maxDiffChars: 24_000,
      maxErrorTailChars: 8_000,
    });

    const baseline = await verifier.captureBaseline(repo);
    const largeContent = "LINE_PREFIX\n" + "A".repeat(64 * 1024) + "\nEND_MARKER";
    await writeFile(path.join(repo, "big-untracked.txt"), largeContent, "utf8");

    const outcome = await verifier.verify({
      repoPath: repo,
      plan: {
        steps: ["Create big-untracked.txt"],
        allowedFiles: ["big-untracked.txt"],
        acceptanceCriteria: ["Passes"],
      },
      baseline,
      iteration: 1,
    });

    expect(outcome.verifyResult.passed).toBe(true);
    expect(outcome.diff).toContain("LINE_PREFIX");
    expect(outcome.diff).toContain("untracked file preview truncated at 8192 bytes");
    expect(outcome.diff).not.toContain("END_MARKER");

    const bounded = await readBoundedFilePrefix(
      path.join(repo, "big-untracked.txt"),
      64
    );
    expect(bounded.buffer.length).toBe(64);
    expect(bounded.totalSize).toBe(Buffer.byteLength(largeContent, "utf8"));
  });
});

it("detects HEAD changes and differentiates new edits to an already dirty file", async () => {
  const repo = await createTempGitRepo();
  const guard = new WorkspaceGuard();
  await writeFile(path.join(repo,"allowed.ts"),"earlier edits");
  const before = await guard.captureBaseline(repo);
  await writeFile(path.join(repo,"allowed.ts"),"new edits");
  const changed = await guard.inspectChanges(repo,before,["allowed.ts"]);
  expect(changed.current.entries["allowed.ts"]?.workingSha256).not.toBe(before.entries["allowed.ts"]?.workingSha256);
  await git(repo,["commit","--allow-empty","-m","new HEAD"]);
  expect((await guard.inspectChanges(repo,before,["allowed.ts"])).headChanged).toBe(true);
});
