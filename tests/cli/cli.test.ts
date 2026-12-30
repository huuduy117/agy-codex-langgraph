import path from "node:path";
import { DeterministicVerifier } from "../../src/verify/verifier.js";
import { loadEnvConfig } from "../../src/config/env.js";
import { describe, expect, it } from "vitest";
import { parseCliArgs, runCli, type CliIO } from "../../src/cli.js";

function createScriptedIO(answers: string[]): {
  io: CliIO;
  stdout: string[];
  stderr: string[];
} {
  const queue = [...answers];
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: {
      ask: async () => {
        const next = queue.shift();
        if (next === undefined) {
          throw new Error("Scripted CLI ran out of answers");
        }
        return next;
      },
      writeOut: (line: string) => {
        stdout.push(line);
      },
      writeErr: (line: string) => {
        stderr.push(line);
      },
    },
  };
}

describe("parseCliArgs", () => {
  it("parses all supported flags and defaults", () => {
    const opts = parseCliArgs([
      "--task",
      "Add health endpoint",
      "--repo",
      "C:\\repo\\app",
      "--dry-run",
      "--dry-run-scenario",
      "escalate",
      "--auto-approve",
      "--max-iterations",
      "4",
      "--thread-id",
      "thread-99",
    ]);

    expect(opts).toEqual({
      task: "Add health endpoint",
      repo: path.resolve("C:\\repo\\app"),
      dryRun: true,
      dryRunScenario: "escalate",
      autoApprove: true,
      maxIterations: 4,
      threadId: "thread-99",
      help: false,
    });
  });

  it("rejects unknown dry-run scenario and non-positive max-iterations", () => {
    expect(() =>
      parseCliArgs(["--dry-run-scenario", "unknown"])
    ).toThrow(/dry-run-scenario/i);
    expect(() => parseCliArgs(["--max-iterations", "0"])).toThrow(
      /max-iterations/i
    );
  });
});

describe("runCli end-to-end", () => {
  it("runs --dry-run --auto-approve approve and revise scenarios cleanly with exit code 0", async () => {
    const approveIo = createScriptedIO([]);
    const codeApprove = await runCli(
      [
        "--dry-run",
        "--auto-approve",
        "--dry-run-scenario",
        "approve",
        "--task",
        "Demo approve",
      ],
      { io: approveIo.io, env: {} }
    );
    expect(codeApprove).toBe(0);
    expect(approveIo.stdout.join("\n")).toContain("status=DONE");

    const reviseIo = createScriptedIO([]);
    const codeRevise = await runCli(
      [
        "--dry-run",
        "--auto-approve",
        "--dry-run-scenario",
        "revise",
        "--task",
        "Demo revise",
      ],
      { io: reviseIo.io, env: {} }
    );
    expect(codeRevise).toBe(0);
    expect(reviseIo.stdout.join("\n")).toContain("iter=2/");
    expect(reviseIo.stdout.join("\n")).toContain("status=DONE");
  });

  it("pre-validates interactive plan_approval and human_escalation inputs so typos re-prompt without losing MemorySaver session", async () => {
    const scripted = createScriptedIO([
      // human_plan_gate attempt 1: choose edit, pass invalid glob allowedFiles -> should re-prompt!
      "edit",
      "src/*.ts",
      "",
      "",
      // human_plan_gate attempt 2: approve valid plan
      "approve",
      // human_escalation attempt 1: choose continue, enter empty instructions -> should re-prompt!
      "continue",
      "   ",
      "1",
      "",
      // human_escalation attempt 2: valid continue with guidance + addAllowedFiles
      "continue",
      "Use helper module and add edge case test",
      "1",
      "src/helper.ts",
    ]);

    const code = await runCli(
      [
        "--dry-run",
        "--dry-run-scenario",
        "escalate",
        "--max-iterations",
        "2",
        "--task",
        "Demo interactive retry",
      ],
      { io: scripted.io, env: {} }
    );

    expect(code).toBe(0);
    const errors = scripted.stderr.join("\n");
    expect(errors).toMatch(/invalid|glob/i);
    expect(errors).toMatch(/invalid|instructions|too small/i);
    expect(scripted.stdout.join("\n")).toContain("status=DONE");
  });
});

it("requests new evidence per revision and recovers from invalid quality input", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdtemp,rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const repo = await mkdtemp(join(tmpdir(),"quality-cli-"));
  try {
    execFileSync("git",["init","-q",repo]);
    const scripted=createScriptedIO(["invalid","confirm"," ","confirm","Evidence A","confirm","Evidence B"]);
    const env={AGY_MODE:"mock",CODEX_MODE:"mock",STUDIO_GATES:JSON.stringify({checks:[{name:"Node",command:"node -v"}],manual:[1]})};
    const code=await runCli(["--repo",repo,"--task","Check","--auto-approve"],{
      io:scripted.io,env,verifier:new DeterministicVerifier(loadEnvConfig(env))
    });
    expect(code).toBe(0);
    expect(scripted.stderr).toHaveLength(2);
    expect(scripted.stdout.join()).toContain("Evidence B");
  } finally { await rm(repo,{recursive:true,force:true}); }
});
