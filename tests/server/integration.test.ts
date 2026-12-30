import { afterEach, it, expect, vi } from "vitest";
import { mkdtemp, rm, writeFile, unlink, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RunningWorkflowServer } from "../../src/server.js";
import { runCli } from "../../src/cli.js";
import { DeterministicVerifier } from "../../src/verify/verifier.js";
import { loadEnvConfig } from "../../src/config/env.js";
import { MockCodexAdapter } from "../../src/adapters/mockAdapters.js";
import { failCandidate, integrationFixture } from "./integrationFixture.js";
let dir: string, server: RunningWorkflowServer | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await server?.close();
  server = undefined;
  if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
});
async function start(command?: string) {
  dir = await mkdtemp(path.join(tmpdir(), "integrate-"));
  const f = await integrationFixture(dir, command);
  server = await f.start();
  const run = await f.launch(server.baseUrl);
  expect(run.pendingInterrupt.type).toBe("final");
  const post = (version = run.pendingInterrupt.version) =>
    fetch(server!.baseUrl + "/api/runs/" + run.threadId + "/resume", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "integrate", version }),
    });
  return { ...f, post, run };
}
it("5B rejects stale, dirty and changed candidates without modifying either workspace", async () => {
  const { run, git, base, post, root } = await start();
  expect((await post("old")).status).toBe(409);
  const file = path.join(root, "user.txt");
  await writeFile(file, "keep");
  expect((await post()).status).toBe(409);
  expect(await readFile(file, "utf8")).toBe("keep");
  await unlink(file);
  await writeFile(path.join(run.state.integration.dir, "a.ts"), "tampered");
  const response = await post();
  expect(response.status).toBe(409);
  expect(await response.text()).toMatch(/candidate changed/i);
  expect(git("rev-parse", "HEAD")).toBe(base);
}, 90000);
it("5D blocks a failing candidate through REST and CLI", async () => {
  const { run, git, base, post, root, env } = await start(failCandidate);
  expect(run.state.integration.checks.evidence.checks[0].status).toBe("failed");
  expect((await post()).status).toBe(409);
  vi.spyOn(MockCodexAdapter.prototype, "execute").mockImplementation(
    async (input) => {
      await writeFile(path.join(input.repoPath, "a.ts"), "CLI update");
      return { status: "COMPLETED", summary: "ready", modifiedFiles: ["a.ts"] };
    },
  );
  const { MockAgyAdapter } = await import("../../src/adapters/mockAdapters.js");
  vi.spyOn(MockAgyAdapter.prototype, "plan").mockResolvedValue({
    allowedFiles: ["a.ts"],
    steps: ["edit"],
    acceptanceCriteria: ["contract"],
  });
  const answers = ["integrate", "reject"];
  const logs: string[] = [];
  expect(
    await runCli(
      [
        "--repo",
        root,
        "--task",
        "Update a.ts",
        "--dry-run-scenario",
        "approve",
        "--auto-approve",
      ],
      {
        env: { ...env, AGY_MODE: "mock", CODEX_MODE: "mock" },
        verifier: new DeterministicVerifier(loadEnvConfig(env)),
        io: {
          ask: async () => answers.shift() || "reject",
          writeOut: (l) => logs.push(l),
          writeErr: (l) => logs.push(l),
        },
      },
    ),
  ).toBe(1);
  expect(logs.join()).toContain("Cannot integrate blocked checks.");
  expect(git("rev-parse", "HEAD")).toBe(base);
}, 120000);
