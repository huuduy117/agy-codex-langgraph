import { describe, expect, it } from "vitest";
import { loadEnvConfig, parseVerifyCommands } from "../../src/config/env.js";

describe("env config", () => {
  it("loads spec defaults when env is empty", () => {
    const cfg = loadEnvConfig({});
    expect(cfg.agyMode).toBe("cli");
    expect(cfg.codexMode).toBe("cli");
    expect(cfg.agyBin).toBe("agy");
    expect(cfg.codexBin).toBe("codex");
    expect(cfg.codexSandbox).toBe("workspace-write");
    expect(cfg.codexApproveForMe).toBe(false);
    expect(cfg.codexEffort).toBeUndefined();
    expect(cfg.agyModel).toBeUndefined();
    expect(cfg.agyEffort).toBeUndefined();
    expect(cfg.codexModel).toBeUndefined();
    expect(cfg.agentTimeoutMs).toBe(180_000);
    expect(cfg.verifyTimeoutMs).toBe(120_000);
    expect(cfg.maxIterations).toBe(3);
    expect(cfg.maxHistoryEntries).toBe(20);
    expect(cfg.maxDiffChars).toBe(24_000);
    expect(cfg.maxErrorTailChars).toBe(8_000);
    expect(cfg.checkpointerProvider).toBe("memory");
    expect(cfg.logFormat).toBe("pretty");
    expect(cfg.verifyCommands).toEqual([]);
  });

  it("parses CODEX_EFFORT, AGY_BIN, CODEX_BIN, extra args and JSON array VERIFY_COMMANDS", () => {
    const cfg = loadEnvConfig({
      AGY_BIN: "C:\\tools\\agy.EXE",
      CODEX_BIN: "C:\\tools\\codex.exe",
      CODEX_EFFORT: "high",
      CODEX_APPROVE_FOR_ME: "true",
      AGY_EXTRA_ARGS: "--sandbox --no-server",
      CODEX_EXTRA_ARGS: '--approvals-reviewer "auto_review"',
      VERIFY_COMMANDS: '["npm run lint", "npm test -- --run"]',
    });
    expect(cfg.agyBin).toBe("C:\\tools\\agy.EXE");
    expect(cfg.codexBin).toBe("C:\\tools\\codex.exe");
    expect(cfg.codexEffort).toBe("high");
    expect(cfg.codexApproveForMe).toBe(true);
    expect(cfg.agyExtraArgs).toEqual(["--sandbox", "--no-server"]);
    expect(cfg.codexExtraArgs).toEqual(["--approvals-reviewer", "auto_review"]);
    expect(cfg.verifyCommands).toEqual(["npm run lint", "npm test -- --run"]);
  });

  it("splits && outside quotes without breaking quoted arguments", () => {
    expect(parseVerifyCommands('node -e "console.log(\'a && b\')" && npm test')).toEqual([
      'node -e "console.log(\'a && b\')"',
      "npm test",
    ]);
  });

  it("treats empty optional env vars as undefined", () => {
    const cfg = loadEnvConfig({
      AGY_MODEL: "   ",
      AGY_EFFORT: "",
      CODEX_MODEL: "",
      CODEX_EFFORT: "  ",
    });
    expect(cfg.agyModel).toBeUndefined();
    expect(cfg.agyEffort).toBeUndefined();
    expect(cfg.codexModel).toBeUndefined();
    expect(cfg.codexEffort).toBeUndefined();
  });

  it("parses valid STUDIO_MODEL_TIERS JSON and rejects unknown tier keys", () => {
    const cfg = loadEnvConfig({
      STUDIO_MODEL_TIERS: JSON.stringify({
        mechanical: { codexWorker: { model: "gpt-5-codex", effort: "low" } },
      }),
    });
    expect(cfg.modelTiers).toEqual({
      mechanical: { codexWorker: { model: "gpt-5-codex", effort: "low" } },
    });

    expect(() =>
      loadEnvConfig({
        STUDIO_MODEL_TIERS: JSON.stringify({
          ultra: { codexWorker: { model: "x" } },
        }),
      })
    ).toThrow();
  });

  it("loads WORKER_RUNTIME, REVIEWER_RUNTIME, and CLAUDE_* defaults and validates overrides", () => {
    const defaults = loadEnvConfig({});
    expect(defaults.workerRuntime).toBe("codex");
    expect(defaults.reviewerRuntime).toBe("agy");
    expect(defaults.claudeBin).toBe("claude");
    expect(defaults.claudeExtraArgs).toEqual([]);

    const custom = loadEnvConfig({
      WORKER_RUNTIME: "claude",
      REVIEWER_RUNTIME: "codex",
      CLAUDE_BIN: "C:\\tools\\claude.exe",
      CLAUDE_MODEL: "opus",
      CLAUDE_EFFORT: "high",
      CLAUDE_EXTRA_ARGS: "--verbose --max-turns 5",
    });
    expect(custom.workerRuntime).toBe("claude");
    expect(custom.reviewerRuntime).toBe("codex");
    expect(custom.claudeBin).toBe("C:\\tools\\claude.exe");
    expect(custom.claudeModel).toBe("opus");
    expect(custom.claudeEffort).toBe("high");
    expect(custom.claudeExtraArgs).toEqual(["--verbose", "--max-turns", "5"]);

    expect(() => loadEnvConfig({ WORKER_RUNTIME: "unknown" })).toThrow();
    expect(() => loadEnvConfig({ REVIEWER_RUNTIME: "unknown" })).toThrow();
  });
});
