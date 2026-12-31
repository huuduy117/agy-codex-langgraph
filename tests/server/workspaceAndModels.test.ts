import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runSubprocess, type SubprocessOptions, type SubprocessResult } from "../../src/adapters/subprocess.js";
import { createAdapters } from "../../src/adapters/factory.js";
import { loadEnvConfig } from "../../src/config/env.js";
import {
  DEFAULT_MODEL_TIERS,
  mergeTierTables,
  resolveTierAgentConfigs,
} from "../../src/config/modelTiers.js";
import {
  createModelCatalogService,
  parseAgyModelsOutput,
  parseCodexConfigToml,
} from "../../src/server/modelCatalog.js";
import {
  FsPathError,
  inspectWorkspace,
  listDirectoryEntries,
} from "../../src/server/workspaceService.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("workspaceService", () => {
  it("lists subdirectories, marks Git repos, and omits .git directory itself", async () => {
    const root = await makeTempDir("agy-ws-list-");
    const repoDir = path.join(root, "alpha-repo");
    const plainDir = path.join(root, "beta-folder");
    await mkdir(path.join(repoDir, ".git"), { recursive: true });
    await mkdir(plainDir, { recursive: true });
    await writeFile(path.join(root, "readme.txt"), "hello", "utf8");

    const result = await listDirectoryEntries(root);
    expect(result.currentPath).toBe(path.resolve(root));
    expect(result.entries.map((e) => ({ name: e.name, isGitRepo: e.isGitRepo }))).toEqual([
      { name: "alpha-repo", isGitRepo: true },
      { name: "beta-folder", isGitRepo: false },
    ]);
  });

  it("rejects nonexistent path and file path with FsPathError", async () => {
    const root = await makeTempDir("agy-ws-err-");
    const filePath = path.join(root, "single.txt");
    await writeFile(filePath, "data", "utf8");

    await expect(listDirectoryEntries(path.join(root, "missing"))).rejects.toThrow(FsPathError);
    await expect(listDirectoryEntries(filePath)).rejects.toThrow(FsPathError);
  });

  it("lists package scripts without suggesting repository-wide commands", async () => {
    const repo = await makeTempDir("agy-ws-git-");
    await runSubprocess({ command: "git", args: ["init", "-b", "main"], cwd: repo, timeoutMs: 10_000 });
    await runSubprocess({ command: "git", args: ["config", "user.email", "test@example.com"], cwd: repo, timeoutMs: 10_000 });
    await runSubprocess({ command: "git", args: ["config", "user.name", "Test User"], cwd: repo, timeoutMs: 10_000 });

    await writeFile(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "demo-app",
        scripts: {
          typecheck: "tsc --noEmit",
          lint: "eslint .",
          test: "vitest run",
        },
      }),
      "utf8"
    );
    await runSubprocess({ command: "git", args: ["add", "."], cwd: repo, timeoutMs: 10_000 });
    await runSubprocess({ command: "git", args: ["commit", "-m", "init"], cwd: repo, timeoutMs: 10_000 });

    // Create 1 untracked dirty file with spaces
    await writeFile(path.join(repo, "notes with space.txt"), "dirty", "utf8");

    const info = await inspectWorkspace(repo);
    expect(info.exists).toBe(true);
    expect(info.isDirectory).toBe(true);
    expect(info.isGitRepo).toBe(true);
    expect(info.branch).toBe("main");
    expect(info.dirtyCount).toBe(1);
    expect(info.packageScripts).toEqual(expect.arrayContaining(["typecheck", "lint", "test"]));
    expect(info.suggestedVerifyCommands).toEqual([]);
  });

  it("inspects an empty unborn-HEAD Git repo, a non-Git folder, and a nonexistent path without throwing", async () => {
    const unbornRepo = await makeTempDir("agy-ws-unborn-");
    await runSubprocess({ command: "git", args: ["init", "-b", "develop"], cwd: unbornRepo, timeoutMs: 10_000 });

    const unbornInfo = await inspectWorkspace(unbornRepo);
    expect(unbornInfo.exists).toBe(true);
    expect(unbornInfo.isGitRepo).toBe(true);
    expect(unbornInfo.dirtyCount).toBe(0);

    const plainDir = await makeTempDir("agy-ws-plain-");
    const plainInfo = await inspectWorkspace(plainDir);
    expect(plainInfo.exists).toBe(true);
    expect(plainInfo.isDirectory).toBe(true);
    expect(plainInfo.isGitRepo).toBe(false);
    expect(plainInfo.branch).toBeNull();

    const missingInfo = await inspectWorkspace(path.join(plainDir, "does-not-exist"));
    expect(missingInfo.exists).toBe(false);
    expect(missingInfo.isDirectory).toBe(false);
    expect(missingInfo.isGitRepo).toBe(false);
  });

  it("strips surrounding quotes pasted from Windows Copy as path in both listDirectoryEntries and inspectWorkspace", async () => {
    const dir = await makeTempDir("agy-ws-quoted-");
    const quoted = `"${dir}"`;

    const listed = await listDirectoryEntries(quoted);
    expect(listed.currentPath).toBe(path.resolve(dir));

    const inspected = await inspectWorkspace(quoted);
    expect(inspected.exists).toBe(true);
    expect(inspected.isDirectory).toBe(true);
    expect(inspected.path).toBe(path.resolve(dir));
  });
});

describe("modelCatalog", () => {
  it("parses agy models stdout, filters progress lines, and deduplicates", () => {
    const raw = [
      "Fetching available models...",
      "gemini-4-neon-high\tGemini Neon (High)",
      "claude-opus-5-5-high\tClaude Opus 5.5 (High)",
      "gemini-4-neon-high\tGemini Neon (High)",
      "   ",
    ].join("\n");

    expect(parseAgyModelsOutput(raw)).toEqual([
      { id: "gemini-4-neon-high", label: "Gemini Neon (High)" },
      { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" },
    ]);
  });

  it("parses top-level model and model_reasoning_effort from Codex config.toml while ignoring tables and comments", () => {
    const toml = [
      "# comment",
      'model = "gpt-6.3-astra"',
      'model_reasoning_effort = "high" # inline comment',
      "",
      "[profiles.fast]",
      'model = "should-be-ignored"',
      'model_reasoning_effort = "low"',
    ].join("\n");

    expect(parseCodexConfigToml(toml)).toEqual({
      model: "gpt-6.3-astra",
      effort: "high",
    });
  });

  it("caches AGY CLI models, supports forceRefresh, and falls back gracefully on CLI error", async () => {
    const dir = await makeTempDir("agy-models-cfg-");
    const codexCfg = path.join(dir, "config.toml");
    await writeFile(
      codexCfg,
      'model = "gpt-6.3-astra"\nmodel_reasoning_effort = "medium"\n',
      "utf8"
    );

    let calls = 0;
    const okRunner = async (opts: SubprocessOptions): Promise<SubprocessResult> => {
      calls++;
      expect(opts.args).toEqual(["models"]);
      return {
        exitCode: 0,
        stdout: "gemini-4-neon-high\tGemini Neon (High)\nclaude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)\n",
        stderr: "Fetching available models...\n",
        timedOut: false,
        aborted: false,
        durationMs: 12,
      };
    };

    const service = createModelCatalogService({
      envConfig: loadEnvConfig({ AGY_MODEL: "gemini-4-neon-high", AGY_EFFORT: "high" }),
      runner: okRunner,
      codexConfigPath: codexCfg,
      cacheTtlMs: 60_000,
    });

    const first = await service.getCatalog(false);
    const second = await service.getCatalog(false);
    expect(calls).toBe(1);
    expect(first.agy.source).toBe("cli");
    expect(first.agy.models.map((m) => m.id)).toEqual([
      "gemini-4-neon-high",
      "claude-sonnet-5-5-high",
    ]);
    expect(first.codex.source).toBe("config");
    expect(first.codex.defaultModel).toBe("gpt-6.3-astra");
    expect(first.codex.defaultEffort).toBe("medium");
    expect(second.fetchedAt).toBe(first.fetchedAt);

    await service.getCatalog(true);
    expect(calls).toBe(2);

    // Failing CLI falls back cleanly without throwing
    const failingService = createModelCatalogService({
      envConfig: loadEnvConfig({}),
      runner: async () => ({
        exitCode: 1,
        stdout: "",
        stderr: "agy binary not found",
        timedOut: false,
        aborted: false,
        durationMs: 5,
      }),
      codexConfigPath: path.join(dir, "missing.toml"),
    });

    const fallback = await failingService.getCatalog(true);
    expect(fallback.agy.source).toBe("fallback");
    expect(fallback.agy.models.length).toBeGreaterThan(0);
    expect(fallback.codex.source).toBe("fallback");
    expect(fallback.codex.models.length).toBeGreaterThan(0);
    expect(Object.keys(fallback.tiers)).toEqual([
      "mechanical",
      "normal",
      "hard",
      "critical",
    ]);
  });

  it("resolves cost-per-task model tiers with explicit override precedence and AGY effort compatibility", async () => {
    expect(resolveTierAgentConfigs("mechanical", undefined)).toEqual(
      DEFAULT_MODEL_TIERS.mechanical
    );

    expect(
      resolveTierAgentConfigs("hard", { codexWorker: { model: "custom-codex" } })
    ).toEqual({
      agyPlanner: DEFAULT_MODEL_TIERS.hard.agyPlanner,
      codexWorker: {
        model: "custom-codex",
        effort: DEFAULT_MODEL_TIERS.hard.codexWorker?.effort,
      },
      agyReviewer: DEFAULT_MODEL_TIERS.hard.agyReviewer,
    });

    const explicitOnly = { agyPlanner: { model: "explicit-model", effort: "low" } };
    expect(resolveTierAgentConfigs(undefined, explicitOnly)).toEqual(explicitOnly);

    const merged = mergeTierTables({
      mechanical: { codexWorker: { model: "gpt-5-mini", effort: "low" } },
    });
    expect(merged.mechanical.codexWorker).toEqual({
      model: "gpt-5-mini",
      effort: "low",
    });
    expect(merged.hard).toEqual(DEFAULT_MODEL_TIERS.hard);

    const runtimes = loadEnvConfig({ WORKER_RUNTIME: "claude", REVIEWER_RUNTIME: "claude" });
    expect(mergeTierTables(undefined, runtimes).hard).toEqual({
      agyPlanner: DEFAULT_MODEL_TIERS.hard.agyPlanner,
    });
    expect(resolveTierAgentConfigs("hard", { agyReviewer: { model: "opus" } }, undefined, runtimes))
      .toEqual({ agyPlanner: DEFAULT_MODEL_TIERS.hard.agyPlanner, agyReviewer: { model: "opus" } });

    const seenArgs: string[][] = [];
    const bundle = createAdapters(loadEnvConfig({}), {
      tier: "hard",
      agentConfigs: {
        agyPlanner: { model: "gemini-4-neon-high", effort: "medium" },
      },
      runner: async (opts) => {
        seenArgs.push(opts.args);
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            status: "SUCCESS",
            structured_output: {
              steps: ["s"],
              allowedFiles: ["src/a.ts"],
              acceptanceCriteria: ["c"],
            },
          }),
          stderr: "",
          timedOut: false,
          aborted: false,
          durationMs: 5,
        };
      },
    });
    await bundle.agy.plan({ task: "t", repoPath: ".", repoContext: "" });
    expect(seenArgs[0]).toEqual(
      expect.arrayContaining(["--model", "gemini-4-neon-high"])
    );
    expect(seenArgs[0]).not.toContain("--effort");
  });
});

it("uses the same queue for nested folders and rejects real runs outside Git", async () => {
  const { workspaceKey } = await import("../../src/server/runQueue.js");
  const dir = await makeTempDir("studio-key-");
  await expect(workspaceKey(dir,false)).rejects.toThrow(/Git worktree/);
  await runSubprocess({command:"git",args:["init","-q"],cwd:dir});
  await mkdir(path.join(dir,"sub"));
  expect(await workspaceKey(dir,false)).toBe(await workspaceKey(path.join(dir,"sub"),true));
});
