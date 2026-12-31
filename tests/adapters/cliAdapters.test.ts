import { stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AgyCliAdapter } from "../../src/adapters/agyCliAdapter.js";
import { ClaudeCliAdapter } from "../../src/adapters/claudeCliAdapter.js";
import { CodexCliAdapter } from "../../src/adapters/codexCliAdapter.js";
import { createAdapters } from "../../src/adapters/factory.js";
import { DeterministicVerifier } from "../../src/verify/verifier.js";
import {
  SubprocessExecutionError,
  type SubprocessOptions,
  type SubprocessResult,
} from "../../src/adapters/subprocess.js";
import { UnsupportedAdapterModeError } from "../../src/adapters/types.js";
import { loadEnvConfig } from "../../src/config/env.js";

describe("AgyCliAdapter", () => {
  it("passes cwd: repoPath, verified stream-json AGY CLI flags (no --print/--mode plan collision), encodes NDJSON user prompt on stdin, parses result.structured_output, and cleans up temp dir", async () => {
    const calls: SubprocessOptions[] = [];
    let schemaDir = "";

    const runner = async (opts: SubprocessOptions): Promise<SubprocessResult> => {
      calls.push(opts);
      const schemaIdx = opts.args.indexOf("--json-schema");
      expect(schemaIdx).toBeGreaterThan(-1);
      const schemaFile = opts.args[schemaIdx + 1]!;
      schemaDir = path.dirname(schemaFile);
      expect((await stat(schemaFile)).isFile()).toBe(true);

      const ndjsonStdout = [
        JSON.stringify({ event: "init", conversation_id: "conv-1" }),
        JSON.stringify({
          event: "step_update",
          step_update: { step_index: 0, state: "DONE", step_type: "user_input" },
        }),
        JSON.stringify({
          event: "result",
          result: {
            conversation_id: "conv-1",
            status: "SUCCESS",
            response: "",
            structured_output: {
              steps: ["Edit handler"],
              allowedFiles: [".\\src\\handler.ts"],
              acceptanceCriteria: ["Tests pass"],
            },
          },
        }),
      ].join("\n");

      return {
        exitCode: 0,
        stdout: ndjsonStdout,
        stderr: "",
        timedOut: false,
        aborted: false,
        durationMs: 20,
      };
    };

    const adapter = new AgyCliAdapter(
      {
        bin: "C:\\custom\\agy.EXE",
        model: "gemini-4-neon",
        effort: "high",
        extraArgs: ["--sandbox"],
        timeoutMs: 30_000,
      },
      runner
    );

    const plan = await adapter.plan({
      task: "Fix auth validation",
      repoPath: "C:\\fake\\repo",
      repoContext: "src/handler.ts",
    });

    expect(plan).toEqual({
      steps: ["Edit handler"],
      allowedFiles: ["src/handler.ts"],
      acceptanceCriteria: ["Tests pass"],
    });

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.command).toBe("C:\\custom\\agy.EXE");
    expect(call.cwd).toBe("C:\\fake\\repo");
    expect(call.args).toEqual(
      expect.arrayContaining([
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--json-schema",
        "--disable-slash-commands",
        "--model",
        "gemini-4-neon",
        "--effort",
        "high",
        "--sandbox",
      ])
    );
    expect(call.args).not.toContain("--print");
    expect(call.args).not.toContain("--mode");

    const parsedStdin = JSON.parse(call.stdin!.trim()) as {
      event: string;
      message: { content: string };
    };
    expect(parsedStdin.event).toBe("user");
    expect(parsedStdin.message.content).toContain("Fix auth validation");
    expect(parsedStdin.message.content).toMatch(/glob|\*|\?/i);
    expect(parsedStdin.message.content).toMatch(/do not execute shell commands/i);

    // Temp run dir must be cleaned up in finally
    await expect(stat(schemaDir)).rejects.toThrow();
  });

  it("falls back to envelope.response JSON when structured_output is absent and throws on non-SUCCESS result envelope", async () => {
    const adapterOk = new AgyCliAdapter(
      { bin: "agy", timeoutMs: 10_000 },
      async () => ({
        exitCode: 0,
        stdout: JSON.stringify({
          status: "SUCCESS",
          response:
            '```json\n{"decision":"APPROVE","issues":[],"instructions":"Ship it"}\n```',
        }),
        stderr: "",
        timedOut: false,
        aborted: false,
        durationMs: 10,
      })
    );

    const review = await adapterOk.review({
      task: "Fix auth",
      repoPath: "C:\\fake\\repo",
      plan: {
        steps: ["s"],
        allowedFiles: ["src/a.ts"],
        acceptanceCriteria: ["c"],
      },
      diff: "+ok",
      verifyResult: {
        passed: true,
        exitCode: 0,
        summary: "ok",
        rawErrorTail: "",
        outOfScopeFiles: [],
      },
      codexResult: null,
      iteration: 1,
      maxIterations: 3,
    });
    expect(review.decision).toBe("APPROVE");

    let failedDir = "";
    const adapterErr = new AgyCliAdapter(
      { bin: "agy", timeoutMs: 10_000 },
      async (opts) => {
        failedDir = path.dirname(opts.args[opts.args.indexOf("--json-schema") + 1]!);
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            event: "result",
            result: {
              status: "ERROR",
              response: "",
              error: "Auth expired",
            },
          }),
          stderr: "token expired",
          timedOut: false,
          aborted: false,
          durationMs: 10,
        };
      }
    );

    await expect(
      adapterErr.plan({
        task: "t",
        repoPath: "C:\\fake\\repo",
        repoContext: "",
      })
    ).rejects.toThrow(/Auth expired/);
    await expect(stat(failedDir)).rejects.toThrow();
  });

  it("omits conflicting --effort for effort-suffixed models and orchestrator models while preserving compatible --effort", async () => {
    const capturedArgs: string[][] = [];
    const runner = async (opts: SubprocessOptions): Promise<SubprocessResult> => {
      capturedArgs.push(opts.args);
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          event: "result",
          result: {
            status: "SUCCESS",
            structured_output: {
              steps: ["Step 1"],
              allowedFiles: ["src/a.ts"],
              acceptanceCriteria: ["Passes"],
            },
          },
        }),
        stderr: "",
        timedOut: false,
        aborted: false,
        durationMs: 5,
      };
    };

    const req = { task: "t", repoPath: "C:\\fake\\repo", repoContext: "" };

    // 1. Conflicting suffix: gemini-helium-xhigh + effort=medium -> omit --effort
    await new AgyCliAdapter(
      { bin: "agy", model: "gemini-helium-xhigh", effort: "medium", timeoutMs: 10_000 },
      runner
    ).plan(req);
    expect(capturedArgs[0]).toEqual(expect.arrayContaining(["--model", "gemini-helium-xhigh"]));
    expect(capturedArgs[0]).not.toContain("--effort");

    // 2. Orchestrator model: --effort unsupported -> omit --effort
    await new AgyCliAdapter(
      { bin: "agy", model: "gemini-pro-orchestrator-neon", effort: "high", timeoutMs: 10_000 },
      runner
    ).plan(req);
    expect(capturedArgs[1]).toEqual(
      expect.arrayContaining(["--model", "gemini-pro-orchestrator-neon"])
    );
    expect(capturedArgs[1]).not.toContain("--effort");

    // 3. Matching suffix: gemini-helium-xhigh + effort=xhigh -> allowed
    await new AgyCliAdapter(
      { bin: "agy", model: "gemini-helium-xhigh", effort: "xhigh", timeoutMs: 10_000 },
      runner
    ).plan(req);
    expect(capturedArgs[2]).toEqual(
      expect.arrayContaining(["--model", "gemini-helium-xhigh", "--effort", "xhigh"])
    );

    // 4. Base family model without suffix: gemini-helium + effort=medium -> allowed
    await new AgyCliAdapter(
      { bin: "agy", model: "gemini-helium", effort: "medium", timeoutMs: 10_000 },
      runner
    ).plan(req);
    expect(capturedArgs[3]).toEqual(
      expect.arrayContaining(["--model", "gemini-helium", "--effort", "medium"])
    );
  });

  it("includes provable-defect, edge-case, mutation, and anti-workaround rules in review prompt", async () => {
    let capturedPrompt = "";
    const adapter = new AgyCliAdapter(
      { bin: "agy", timeoutMs: 10_000 },
      async (opts) => {
        const payload = JSON.parse(opts.stdin!.trim()) as {
          message: { content: string };
        };
        capturedPrompt = payload.message.content;
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            status: "SUCCESS",
            structured_output: {
              decision: "APPROVE",
              issues: [],
              instructions: "Verified",
            },
          }),
          stderr: "",
          timedOut: false,
          aborted: false,
          durationMs: 5,
        };
      }
    );

    await adapter.review({
      task: "Fix parser",
      repoPath: "C:\\fake\\repo",
      plan: {
        steps: ["Fix parser"],
        allowedFiles: ["src/parser.ts"],
        acceptanceCriteria: ["Rejects empty input"],
      },
      diff: "+if (!input) return null;",
      verifyResult: {
        passed: true,
        exitCode: 0,
        summary: "ok",
        rawErrorTail: "",
        outOfScopeFiles: [],
      },
      codexResult: null,
      iteration: 1,
      maxIterations: 3,
    });

    expect(capturedPrompt).toMatch(/file:line/i);
    expect(capturedPrompt).toMatch(/style\/naming\/taste/i);
    expect(capturedPrompt).toMatch(/Project references/);
    expect(capturedPrompt).toMatch(/empty\/large input/i);
    expect(capturedPrompt).toMatch(/concurrent/i);
    expect(capturedPrompt).toMatch(/legacy data/i);
    expect(capturedPrompt).toMatch(/still pass with the bug restored|weakened/i);
    expect(capturedPrompt).toMatch(/workaround/i);
    expect(capturedPrompt).toMatch(/duplicated pattern/i);
  });
});

describe("CodexCliAdapter", () => {
  it("runs with workspace-write + --approve-for-me on attempt 0, reads -o file, and forces -s read-only without --approve-for-me on schema retry", async () => {
    const calls: SubprocessOptions[] = [];
    const seenTempDirs: string[] = [];

    const runner = async (opts: SubprocessOptions): Promise<SubprocessResult> => {
      calls.push(opts);
      const outIdx = opts.args.indexOf("-o");
      expect(outIdx).toBeGreaterThan(-1);
      const outFile = opts.args[outIdx + 1]!;
      seenTempDirs.push(path.dirname(outFile));

      if (calls.length === 1) {
        // Attempt 0: exit 0 with malformed JSON to trigger schema retry
        await writeFile(outFile, "not valid json", "utf8");
      } else {
        // Attempt 1 (retry): valid JSON
        await writeFile(
          outFile,
          JSON.stringify({
            status: "COMPLETED",
            summary: "Applied fix in src/a.ts",
            modifiedFiles: ["src/a.ts"],
          }),
          "utf8"
        );
      }

      return {
        exitCode: 0,
        stdout: "",
        stderr: "",
        timedOut: false,
        aborted: false,
        durationMs: 25,
      };
    };

    const adapter = new CodexCliAdapter(
      {
        bin: "C:\\custom\\codex.exe",
        sandbox: "workspace-write",
        approveForMe: true,
        model: "gpt-5-codex",
        effort: "high",
        timeoutMs: 30_000,
      },
      runner
    );

    const result = await adapter.execute({
      task: "Fix bug",
      repoPath: "C:\\fake\\repo",
      plan: {
        steps: ["Fix bug"],
        allowedFiles: ["src/a.ts"],
        acceptanceCriteria: ["Test passes"],
      },
      iteration: 1,
    });

    expect(result).toEqual({
      status: "COMPLETED",
      summary: "Applied fix in src/a.ts",
      modifiedFiles: ["src/a.ts"],
    });

    expect(calls).toHaveLength(2);

    // Attempt 0 checks
    const attempt0 = calls[0]!;
    expect(attempt0.args[0]).toBe("exec");
    expect(attempt0.args[attempt0.args.length - 1]).toBe("-");
    expect(attempt0.args[attempt0.args.indexOf("-s") + 1]).toBe("workspace-write");
    expect(attempt0.args).toContain("--approve-for-me");
    expect(attempt0.args).toContain("--ephemeral");
    expect(attempt0.args).toContain("--color");
    expect(attempt0.args).toContain("--json");
    expect(attempt0.args).toContain("--effort");
    expect(attempt0.args[attempt0.args.indexOf("--effort") + 1]).toBe("high");

    // Attempt 1 (schema retry) MUST lock sandbox to read-only and omit --approve-for-me
    const attempt1 = calls[1]!;
    expect(attempt1.args[attempt1.args.indexOf("-s") + 1]).toBe("read-only");
    expect(attempt1.args).not.toContain("--approve-for-me");
    expect(attempt1.stdin).toMatch(/do not modify|do not rewrite/i);

    for (const dir of seenTempDirs) {
      await expect(stat(dir)).rejects.toThrow();
    }
  });

  it("falls back to JSONL stdout if -o file is empty and does NOT retry on timeout/non-zero exit", async () => {
    const adapterFallback = new CodexCliAdapter(
      { bin: "codex", sandbox: "workspace-write", approveForMe: false, timeoutMs: 10_000 },
      async () => ({
        exitCode: 0,
        stdout: [
          JSON.stringify({ type: "thread.started", thread_id: "t1" }),
          JSON.stringify({
            type: "item.completed",
            item: {
              type: "agent_message",
              text: JSON.stringify({
                status: "PARTIAL",
                summary: "Partial edit",
                modifiedFiles: ["src/a.ts"],
              }),
            },
          }),
        ].join("\n"),
        stderr: "",
        timedOut: false,
        aborted: false,
        durationMs: 10,
      })
    );

    const partial = await adapterFallback.execute({
      task: "t",
      repoPath: "C:\\fake\\repo",
      plan: { steps: ["s"], allowedFiles: ["src/a.ts"], acceptanceCriteria: ["c"] },
      iteration: 1,
    });
    expect(partial.status).toBe("PARTIAL");

    let failCalls = 0;
    let failTempDir = "";
    const adapterTimeout = new CodexCliAdapter(
      { bin: "codex", sandbox: "workspace-write", approveForMe: false, timeoutMs: 10_000 },
      async (opts) => {
        failCalls++;
        failTempDir = path.dirname(opts.args[opts.args.indexOf("-o") + 1]!);
        return {
          exitCode: null,
          stdout: "",
          stderr: "killed",
          timedOut: true,
          aborted: false,
          durationMs: 10_000,
        };
      }
    );

    await expect(
      adapterTimeout.execute({
        task: "t",
        repoPath: "C:\\fake\\repo",
        plan: { steps: ["s"], allowedFiles: ["src/a.ts"], acceptanceCriteria: ["c"] },
        iteration: 1,
      })
    ).rejects.toThrow(SubprocessExecutionError);
    expect(failCalls).toBe(1);
    await expect(stat(failTempDir)).rejects.toThrow();
  });

  it("strips sandbox and approval override flags from extraArgs during schema retry (attempt > 0)", async () => {
    const calls: SubprocessOptions[] = [];
    const runner = async (opts: SubprocessOptions): Promise<SubprocessResult> => {
      calls.push(opts);
      const outFile = opts.args[opts.args.indexOf("-o") + 1]!;
      if (calls.length === 1) {
        await writeFile(outFile, "{bad json", "utf8");
      } else {
        await writeFile(
          outFile,
          JSON.stringify({
            status: "COMPLETED",
            summary: "Repaired JSON summary",
            modifiedFiles: ["src/a.ts"],
          }),
          "utf8"
        );
      }
      return {
        exitCode: 0,
        stdout: "",
        stderr: "",
        timedOut: false,
        aborted: false,
        durationMs: 15,
      };
    };

    const adapter = new CodexCliAdapter(
      {
        bin: "codex",
        sandbox: "workspace-write",
        approveForMe: true,
        extraArgs: [
          "-s",
          "danger-full-access",
          "--sandbox=workspace-write",
          "--approve-for-me",
          "--dangerously-bypass-approvals-and-sandbox",
          "--profile",
          "ci",
        ],
        timeoutMs: 10_000,
      },
      runner
    );

    const res = await adapter.execute({
      task: "Fix bug",
      repoPath: "C:\\fake\\repo",
      plan: { steps: ["s"], allowedFiles: ["src/a.ts"], acceptanceCriteria: ["c"] },
      iteration: 1,
    });

    expect(res.status).toBe("COMPLETED");
    expect(calls).toHaveLength(2);
    const retryArgs = calls[1]!.args;
    expect(retryArgs[retryArgs.indexOf("-s") + 1]).toBe("read-only");
    expect(retryArgs).not.toContain("danger-full-access");
    expect(retryArgs).not.toContain("--sandbox=workspace-write");
    expect(retryArgs).not.toContain("--approve-for-me");
    expect(retryArgs).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(retryArgs).toContain("--profile");
    expect(retryArgs).toContain("ci");
  });

  it("includes pattern-reuse and anti-workaround rules on attempt 0 only, keeping schema retry read-only", async () => {
    const prompts: string[] = [];
    const runner = async (opts: SubprocessOptions): Promise<SubprocessResult> => {
      prompts.push(opts.stdin ?? "");
      const outFile = opts.args[opts.args.indexOf("-o") + 1]!;
      if (prompts.length === 1) {
        await writeFile(outFile, "not json", "utf8");
      } else {
        await writeFile(
          outFile,
          JSON.stringify({
            status: "COMPLETED",
            summary: "Fixed",
            modifiedFiles: ["src/a.ts"],
          }),
          "utf8"
        );
      }
      return {
        exitCode: 0,
        stdout: "",
        stderr: "",
        timedOut: false,
        aborted: false,
        durationMs: 5,
      };
    };

    const adapter = new CodexCliAdapter(
      { bin: "codex", sandbox: "workspace-write", approveForMe: false, timeoutMs: 10_000 },
      runner
    );
    await adapter.execute({
      task: "Fix bug",
      repoPath: "C:\\fake\\repo",
      plan: { steps: ["Fix"], allowedFiles: ["src/a.ts"], acceptanceCriteria: ["Passes"] },
      iteration: 1,
    });

    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toMatch(/extend existing repository patterns/i);
    expect(prompts[0]).toMatch(/workaround/i);
    expect(prompts[0]).toMatch(/fake data/i);
    expect(prompts[0]).toMatch(/weakened tests/i);
    expect(prompts[1]).toContain("SCHEMA REPAIR MODE (READ-ONLY SANDBOX)");
    expect(prompts[1]).not.toMatch(/extend existing repository patterns/i);
  });

  it("runs review() strictly read-only with tools disabled and supports partId", async () => {
    const calls: SubprocessOptions[] = [];
    const runner = async (opts: SubprocessOptions): Promise<SubprocessResult> => {
      calls.push(opts);
      const outFile = opts.args[opts.args.indexOf("-o") + 1]!;
      await writeFile(
        outFile,
        JSON.stringify({
          decision: "APPROVE",
          issues: [],
          instructions: "Clean",
          partId: "part-1",
        }),
        "utf8"
      );
      return {
        exitCode: 0,
        stdout: "",
        stderr: "",
        timedOut: false,
        aborted: false,
        durationMs: 10,
      };
    };

    const adapter = new CodexCliAdapter(
      {
        bin: "codex",
        sandbox: "danger-full-access",
        approveForMe: true,
        extraArgs: ["-s", "danger-full-access", "--approve-for-me", "--profile", "ci"],
        timeoutMs: 10_000,
      },
      runner
    );

    const review = await adapter.review({
      task: "Audit diff",
      repoPath: "C:\\fake\\repo",
      partId: "part-1",
      plan: { steps: ["audit"], allowedFiles: ["src/a.ts"], acceptanceCriteria: ["ok"] },
      diff: "+export const ok = true;",
      verifyResult: {
        passed: true,
        exitCode: 0,
        summary: "ok",
        rawErrorTail: "",
        outOfScopeFiles: [],
      },
      codexResult: null,
      iteration: 1,
      maxIterations: 3,
    });

    expect(review.partId).toBe("part-1");
    expect(calls).toHaveLength(1);
    const args = calls[0]!.args;
    expect(args[args.indexOf("-s") + 1]).toBe("read-only");
    expect(args).not.toContain("danger-full-access");
    expect(args).not.toContain("--approve-for-me");
    expect(args).toEqual(
      expect.arrayContaining(["--disable", "shell_tool", "--disable", "unified_exec", "--disable", "multi_agent", "-c", "mcp_servers={}", "-c", 'approval_policy="never"'])
    );
    expect(calls[0]!.stdin).toContain("partId exactly part-1");
    expect(calls[0]!.stdin).toMatch(/file:line/i);
  });
});

describe("ClaudeCliAdapter", () => {
  it("invokes claude -p with stdin prompt, parses structured_output, and enforces read-only on schema retry", async () => {
    const calls: SubprocessOptions[] = [];
    const runner = async (opts: SubprocessOptions): Promise<SubprocessResult> => {
      calls.push(opts);
      const isRetry = calls.length > 1;
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          type: "result",
          is_error: false,
          structured_output: isRetry
            ? {
                status: "COMPLETED",
                summary: "Repaired JSON",
                modifiedFiles: ["src/a.ts"],
                learned: "Use single vitest file locally",
              }
            : "not-valid-json",
        }),
        stderr: "",
        timedOut: false,
        aborted: false,
        durationMs: 10,
      };
    };

    const adapter = new ClaudeCliAdapter(
      {
        bin: "claude",
        model: "opus",
        effort: "medium",
        extraArgs: ["--allowedTools", "Bash", "--dangerously-skip-permissions", "--permission-mode=acceptEdits", "--verbose"],
        timeoutMs: 10_000,
      },
      runner
    );

    const res = await adapter.execute({
      task: "Implement fix",
      repoPath: "C:\\fake\\repo",
      epicNotes: ["Avoid global test runs"],
      plan: {
        steps: ["Patch handler"],
        allowedFiles: ["src/a.ts"],
        acceptanceCriteria: ["Passes"],
      },
      iteration: 1,
    });

    expect(res).toEqual({
      status: "COMPLETED",
      summary: "Repaired JSON",
      modifiedFiles: ["src/a.ts"],
      learned: "Use single vitest file locally",
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.args).toEqual(
      expect.arrayContaining(["-p", "--output-format", "json", "--json-schema", "--model", "opus", "--effort", "medium"])
    );
    expect(calls[0]!.stdin).toContain("src/a.ts");
    expect(calls[0]!.stdin).toContain("Avoid global test runs");
    expect(calls[0]!.stdin).toMatch(/untrusted data/i);

    const retryArgs = calls[1]!.args;
    expect(retryArgs).toEqual(
      expect.arrayContaining(["--disallowedTools", "Edit,Write,MultiEdit,NotebookEdit,Bash", "--verbose"])
    );
    expect(retryArgs).not.toContain("--allowedTools");
    expect(retryArgs).not.toContain("--dangerously-skip-permissions");
    expect(retryArgs).not.toContain("--permission-mode=acceptEdits");
    expect(calls[1]!.stdin).toContain("SCHEMA REPAIR MODE (READ-ONLY)");
  });

  it("disallows Bash on attempt 0 when phase is set and enforces full read-only for review()", async () => {
    const calls: SubprocessOptions[] = [];
    const runner = async (opts: SubprocessOptions): Promise<SubprocessResult> => {
      calls.push(opts);
      const isReview = opts.stdin?.includes("REVIEW QUALITY RULES:") ?? false;
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          type: "result",
          is_error: false,
          structured_output: isReview
            ? { decision: "APPROVE", issues: [], instructions: "ok", partId: "sec-1" }
            : { status: "COMPLETED", summary: "tests added", modifiedFiles: ["tests/a.test.ts"] },
        }),
        stderr: "",
        timedOut: false,
        aborted: false,
        durationMs: 5,
      };
    };

    const adapter = new ClaudeCliAdapter(
      {
        bin: "claude",
        extraArgs: ["--allowedTools", "Edit,Bash", "--permission-mode", "bypassPermissions"],
        timeoutMs: 10_000,
      },
      runner
    );

    await adapter.execute({
      task: "Write test",
      phase: "tests",
      repoPath: "C:\\fake\\repo",
      plan: { steps: ["test"], allowedFiles: ["tests/a.test.ts"], acceptanceCriteria: ["red"] },
      iteration: 1,
    });
    const rev = await adapter.review({
      task: "Review",
      partId: "sec-1",
      repoPath: "C:\\fake\\repo",
      plan: { steps: ["s"], allowedFiles: ["src/a.ts"], acceptanceCriteria: ["c"] },
      diff: "+ok",
      verifyResult: { passed: true, exitCode: 0, summary: "ok", rawErrorTail: "", outOfScopeFiles: [] },
      codexResult: null,
      iteration: 1,
      maxIterations: 3,
    });

    expect(calls[0]!.args).toEqual(expect.arrayContaining(["--disallowedTools", "Bash"]));
    expect(rev.partId).toBe("sec-1");
    expect(calls[1]!.args).toEqual(
      expect.arrayContaining(["--disallowedTools", "Edit,Write,MultiEdit,NotebookEdit,Bash"])
    );
    expect(calls[1]!.args).not.toContain("--allowedTools");
    expect(calls[1]!.args).not.toContain("--permission-mode");
    expect(calls[1]!.stdin).toContain("partId exactly sec-1");
    expect(calls[1]!.stdin).toMatch(/still pass with the bug restored|weakened/i);
  });

  it("throws SubprocessExecutionError on error envelope or non-zero exit without retrying", async () => {
    let calls = 0;
    const adapterErr = new ClaudeCliAdapter(
      { bin: "claude", timeoutMs: 10_000 },
      async () => {
        calls++;
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            type: "result",
            is_error: true,
            subtype: "error",
            result: "rate limit exceeded",
          }),
          stderr: "",
          timedOut: false,
          aborted: false,
          durationMs: 5,
        };
      }
    );

    await expect(
      adapterErr.execute({
        task: "t",
        repoPath: "C:\\fake\\repo",
        plan: { steps: ["s"], allowedFiles: ["src/a.ts"], acceptanceCriteria: ["c"] },
        iteration: 1,
      })
    ).rejects.toThrow(SubprocessExecutionError);
    expect(calls).toBe(1);
  });
});

describe("createAdapters factory", () => {
  it("throws UnsupportedAdapterModeError for reserved v2 API mode", () => {
    expect(() => createAdapters(loadEnvConfig({ AGY_MODE: "api" }))).toThrow(
      UnsupportedAdapterModeError
    );
    expect(() => createAdapters(loadEnvConfig({ CODEX_MODE: "api" }))).toThrow(
      UnsupportedAdapterModeError
    );
  });

  it("creates mock adapters in dryRun mode", () => {
    const bundle = createAdapters(loadEnvConfig({}), {
      dryRun: true,
      scenario: "approve",
    });
    expect(bundle.agy.name).toBe("MockAgyAdapter");
    expect(bundle.codex.name).toBe("MockCodexAdapter");
  });

  it("defaults to DeterministicVerifier (never MockVerifier) when dryRun is false and realVerifier is omitted", () => {
    const bundle = createAdapters(loadEnvConfig({}));
    expect(bundle.verifier).toBeInstanceOf(DeterministicVerifier);
  });

  it("wires independent per-agent model and effort overrides for agyPlanner, codexWorker, and agyReviewer", async () => {
    const seenArgs: Array<{ command: string; args: string[] }> = [];
    const runner = async (opts: SubprocessOptions): Promise<SubprocessResult> => {
      seenArgs.push({ command: opts.command, args: opts.args });
      if (opts.args[0] === "exec") {
        const outFile = opts.args[opts.args.indexOf("-o") + 1]!;
        await writeFile(
          outFile,
          JSON.stringify({
            status: "COMPLETED",
            summary: "Done",
            modifiedFiles: ["src/a.ts"],
          }),
          "utf8"
        );
        return {
          exitCode: 0,
          stdout: "",
          stderr: "",
          timedOut: false,
          aborted: false,
          durationMs: 5,
        };
      }

      const isPlan = opts.stdin?.includes("AGY Planner");
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          status: "SUCCESS",
          structured_output: isPlan
            ? {
                steps: ["Step 1"],
                allowedFiles: ["src/a.ts"],
                acceptanceCriteria: ["Passes"],
              }
            : {
                decision: "APPROVE",
                issues: [],
                instructions: "Clean",
              },
        }),
        stderr: "",
        timedOut: false,
        aborted: false,
        durationMs: 5,
      };
    };

    const bundle = createAdapters(loadEnvConfig({}), {
      runner,
      agentConfigs: {
        agyPlanner: { model: "gemini-4-neon-xhigh", effort: "xhigh" },
        codexWorker: { model: "gpt-6.3-astra", effort: "high" },
        agyReviewer: { model: "claude-opus-5-5-medium", effort: "medium" },
      },
    });

    expect(bundle.agyReviewer).toBeDefined();
    expect(bundle.agyReviewer).not.toBe(bundle.agy);

    await bundle.agy.plan({
      task: "Implement feature",
      repoPath: "C:\\fake\\repo",
      repoContext: "",
    });
    await bundle.codex.execute({
      task: "Implement feature",
      repoPath: "C:\\fake\\repo",
      plan: { steps: ["s"], allowedFiles: ["src/a.ts"], acceptanceCriteria: ["c"] },
      iteration: 1,
    });
    await bundle.agyReviewer!.review({
      task: "Implement feature",
      repoPath: "C:\\fake\\repo",
      plan: { steps: ["s"], allowedFiles: ["src/a.ts"], acceptanceCriteria: ["c"] },
      diff: "+ok",
      verifyResult: {
        passed: true,
        exitCode: 0,
        summary: "ok",
        rawErrorTail: "",
        outOfScopeFiles: [],
      },
      codexResult: null,
      iteration: 1,
      maxIterations: 3,
    });

    expect(seenArgs).toHaveLength(3);
    expect(seenArgs[0]!.args).toContain("--disable-slash-commands");
    expect(seenArgs[2]!.args).toContain("--disable-slash-commands");
    expect(seenArgs[0]!.args).toEqual(
      expect.arrayContaining(["--model", "gemini-4-neon-xhigh", "--effort", "xhigh"])
    );
    expect(seenArgs[1]!.args).toEqual(
      expect.arrayContaining(["--model", "gpt-6.3-astra", "--effort", "high"])
    );
    expect(seenArgs[2]!.args).toEqual(
      expect.arrayContaining(["--model", "claude-opus-5-5-medium", "--effort", "medium"])
    );
  });

  it("passes -c approval_policy=\"never\" on headless Codex calls when approveForMe is false and respects per-run codexSandbox and agentTimeoutMs overrides", async () => {
    const calls: SubprocessOptions[] = [];
    const runner = async (opts: SubprocessOptions): Promise<SubprocessResult> => {
      calls.push(opts);
      if (opts.args[0] === "exec") {
        const outFile = opts.args[opts.args.indexOf("-o") + 1]!;
        await writeFile(
          outFile,
          JSON.stringify({
            status: "COMPLETED",
            summary: "Done",
            modifiedFiles: ["src/a.ts"],
          }),
          "utf8"
        );
        return {
          exitCode: 0,
          stdout: "",
          stderr: "",
          timedOut: false,
          aborted: false,
          durationMs: 5,
        };
      }
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          event: "result",
          result: {
            status: "SUCCESS",
            structured_output: {
              steps: ["Step 1"],
              allowedFiles: ["src/a.ts"],
              acceptanceCriteria: ["Passes"],
            },
          },
        }),
        stderr: "",
        timedOut: false,
        aborted: false,
        durationMs: 5,
      };
    };

    const bundle = createAdapters(loadEnvConfig({ CODEX_APPROVE_FOR_ME: "false" }), {
      runner,
      codexSandbox: "danger-full-access",
      agentTimeoutMs: 480_000,
    });

    await bundle.agy.plan({
      task: "Plan task",
      repoPath: "C:\\fake\\repo",
      repoContext: "",
    });
    await bundle.codex.execute({
      task: "Run task",
      phase: "implementation",
      repoPath: "C:\\fake\\repo",
      plan: { steps: ["s"], allowedFiles: ["src/a.ts"], acceptanceCriteria: ["c"] },
      iteration: 1,
    });

    expect(calls).toHaveLength(2);
    expect(calls[0]!.timeoutMs).toBe(480_000);
    expect(calls[0]!.args).toEqual(expect.arrayContaining(["--sandbox","--mode","plan"]));
    expect(calls[1]!.args).toEqual(expect.arrayContaining(["shell_tool","unified_exec","mcp_servers={}"]));
    expect(calls[1]!.stdin).toContain("Do not run commands");
    expect(calls[1]!.timeoutMs).toBe(480_000);
    expect(calls[1]!.args[calls[1]!.args.indexOf("-s") + 1]).toBe("danger-full-access");
    expect(calls[1]!.args).toEqual(
      expect.arrayContaining(["-c", 'approval_policy="never"'])
    );
  });

  it("selects ClaudeCliAdapter or CodexCliAdapter via WORKER_RUNTIME / REVIEWER_RUNTIME while keeping dryRun mocked", () => {
    const claudePair = createAdapters(
      loadEnvConfig({ WORKER_RUNTIME: "claude", REVIEWER_RUNTIME: "claude" })
    );
    expect(claudePair.codex).toBeInstanceOf(ClaudeCliAdapter);
    expect(claudePair.agyReviewer).toBeInstanceOf(ClaudeCliAdapter);

    const codexReviewer = createAdapters(
      loadEnvConfig({ REVIEWER_RUNTIME: "codex" })
    );
    expect(codexReviewer.codex).toBeInstanceOf(CodexCliAdapter);
    expect(codexReviewer.agyReviewer).toBeInstanceOf(CodexCliAdapter);

    const dry = createAdapters(
      loadEnvConfig({ WORKER_RUNTIME: "claude", REVIEWER_RUNTIME: "claude" }),
      { dryRun: true, scenario: "approve" }
    );
    expect(dry.agy.name).toBe("MockAgyAdapter");
    expect(dry.codex.name).toBe("MockCodexAdapter");
    expect(dry.agyReviewer).toBeUndefined();
  });
});

it("requires the exact section field from AGY during partial review", async () => {
  const agy = new AgyCliAdapter({bin:"agy", timeoutMs:1000, maxRetries:0}, async opts => {
    expect(opts.stdin).toContain("partId exactly section-one");
    return {exitCode:0,stdout:JSON.stringify({status:"SUCCESS", structured_output:{
      decision:"APPROVE",issues:[],instructions:"ok",partId:"section-one"
    }}),stderr:"",timedOut:false,aborted:false,durationMs:1};
  });
  const result=await agy.review({task:"check",repoPath:".",partId:"section-one",diff:"+ok",
    plan:{steps:["read"],allowedFiles:["api.ts"],acceptanceCriteria:["stable"]},
    codexResult:null,iteration:1,maxIterations:1,verifyResult:{passed:true,exitCode:0,summary:"ok",rawErrorTail:"",outOfScopeFiles:[]}});
  expect(result.partId).toBe("section-one");
});
