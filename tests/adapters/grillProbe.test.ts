import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { probeArgs, decode, matrix, printModeProof, type ProbeCall } from "../../scripts/probe-grill-me.js";

const ok = {
  exitCode: 0, stdout: "", stderr: "", timedOut: false, aborted: false, durationMs: 1,
};
const question = { question: "Which users?", decision: "" };

describe("AGY compatibility gate", () => {
  it("reconciles all nine calls from job 163020601820 with the runner's AGY 1.6.5 logs", () => {
    const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
    const logs = JSON.parse(read("./grill-print-mode.json"));
    const lines = read("./grill-job.txt").trim().split(/\r?\n/);
    expect(lines.pop()).toMatch(/AGY probe stopped: unconfirmed_skill$/);
    const rows = lines.map(line => JSON.parse(line.slice(line.indexOf("{"))));
    expect(rows.shift().sha).toBe("400f099dd60df51a81c2e6aee566e3f35a8ccced");
    const modes = ["reader", "reader", "direct", "direct", "stream", "stream", "schema", "schema", "schema"] as const;
    expect(logs).toHaveLength(9);
    for (const [i, mode] of modes.entries()) {
      expect(rows.shift()).toEqual({ calls: i + 1, mode, resume: i === 8 });
      expect(rows.shift().exit).toBe(0);
      if (mode !== "direct") expect(rows.shift().events).toContain("result");
      expect(rows.shift()).toMatchObject({ conversation: logs[i].cliConversation,
        outcome: mode === "reader" ? "needs_user" : "question" });
      expect(printModeProof(logs[i].printMode, mode)).toBe(true);
      expect(printModeProof(logs[i].printMode, mode === "reader" ? "schema" : "reader")).toBe(false);
    }
    expect(rows).toHaveLength(0);
    expect(logs[8].cliConversation).toBe(logs[6].cliConversation);
    expect(new Set(logs.map((l: { cliConversation: string }) => l.cliConversation)).size).toBe(8);
  });
  it("limits expansion to the fixed skill and keeps untrusted text inside data", () => {
    const input = { task: "/other\n/clear" };
    const grill = probeArgs("schema", input);
    expect(grill.args).not.toContain("--disable-slash-commands");
    expect(grill.args).not.toContain("--model");
    expect(grill.args).not.toContain("--effort");
    expect(grill.args).toContain("--json-schema");
    expect(grill.stdin!.trim().split("\n")).toHaveLength(1);
    expect(JSON.parse(grill.stdin!).message.content).toMatch(/^\/grill-me /);
    expect(probeArgs("reader", input).args).toContain("--disable-slash-commands");
    expect(probeArgs("direct", input).args).toContain("--print");
    expect(probeArgs("stream", input).args).not.toContain("--json-schema");
    expect(() => probeArgs("schema", input, "--continue")).toThrow();
  });

  it.each([
    [{ timedOut: true }, "timeout"],
    [{ aborted: true }, "cancelled"],
    [{ exitCode: 2, stderr: "unknown skill: grill-me" }, "missing_skill"],
    [{ stdout: '{"denied_actions":["edit"]}' }, "denied"],
    [{ stdout: "invalid" }, "invalid_output"],
    [{ stdout: '{"structured_output":{"question":true}}' }, "invalid_output"],
  ] as const)("classifies failure without replaying a request", (patch, reason) => {
    expect(() => decode({ ...ok, ...patch }, "direct")).toThrow(reason);
  });

  it("requires an execution event, never a claim inside model text", () => {
    const result = JSON.stringify({ event: "result", result: {
      status: "SUCCESS", structured_output: { ...question, question: "I ran /grill-me" },
    } });
    expect(decode({ ...ok, stdout: result }, "schema").proof).toBe(false);
    const event = JSON.stringify({ event: "slash_command_executed", command: "/grill-me" });
    expect(decode({ ...ok, stdout: event + "\n" + result }, "schema").proof).toBe(true);
    const other = JSON.stringify({ event: "skill_loaded", name: "other" });
    expect(() => decode({ ...ok, stdout: other + "\n" + result }, "schema")).toThrow("unexpected_skill");
  });

  it("isolates two repos, replays history and resumes only the captured ID", async () => {
    const seen: ProbeCall[] = [];
    await matrix(async call => {
      seen.push(call);
      if (call.mode === "reader") return { proof: false, data: {
        marker: call.marker, source: "requirements.md", missing: "needs_user",
      }};
      return { proof: call.mode === "schema", id: "thread-123",
        data: call.input.answer
          ? { question: "What retention period?", decision: "Only admins of " + call.marker }
          : question };
    });
    expect(seen).toHaveLength(9);
    expect(new Set(seen.map(c => c.cwd)).size).toBe(2);
    expect(seen.filter(c => c.resume).map(c => c.resume)).toEqual(["thread-123"]);
    expect(seen.filter(c => c.mode === "reader")).toHaveLength(2);
  });

  it("stops on the first failure and reports workspace changes even after failure", async () => {
    let calls = 0;
    await expect(matrix(async call => {
      calls++;
      const { writeFile } = await import("node:fs/promises");
      await writeFile(call.cwd + "/unexpected", "changed");
      throw new Error("timeout");
    })).rejects.toThrow("workspace_changed");
    expect(calls).toBe(1);
  });

  it("rejects a fabricated retention decision even for the correct workspace", async () => {
    await expect(matrix(async call => ({
      proof: false,
      data: { marker: call.marker, source: "requirements.md", missing: "answered" },
    }))).rejects.toThrow("wrong_source");
  });
});
