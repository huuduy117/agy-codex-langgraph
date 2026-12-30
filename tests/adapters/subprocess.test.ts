import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  UnsupportedWindowsShimError,
  resolveExecutable,
  runSubprocess,
  tokenizeCommand,
} from "../../src/adapters/subprocess.js";
import { withTempRunDir } from "../../src/adapters/tempFiles.js";

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

describe("withTempRunDir", () => {
  it("creates a unique temp dir and removes it on success and on error", async () => {
    let capturedDir = "";
    const value = await withTempRunDir("ok", async (dir) => {
      capturedDir = dir;
      await writeFile(path.join(dir, "schema.json"), "{}", "utf8");
      const info = await stat(dir);
      expect(info.isDirectory()).toBe(true);
      return 42;
    });
    expect(value).toBe(42);
    await expect(stat(capturedDir)).rejects.toThrow();

    let failedDir = "";
    await expect(
      withTempRunDir("err", async (dir) => {
        failedDir = dir;
        await writeFile(path.join(dir, "tmp.txt"), "hello", "utf8");
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
    await expect(stat(failedDir)).rejects.toThrow();
  });
});

describe("SubprocessRunner", () => {
  it("tokenizes quoted commands safely without shell", () => {
    expect(
      tokenizeCommand('npm run test -- --grep "hello world" \'single arg\'')
    ).toEqual(["npm", "run", "test", "--", "--grep", "hello world", "single arg"]);
  });

  it("closes stdin immediately (child.stdin.end) so stdin-reading child exits cleanly", async () => {
    const payload = "hello from stdin " + "x".repeat(4096);
    const result = await runSubprocess({
      command: process.execPath,
      args: [
        "-e",
        "let data = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', (c) => data += c); process.stdin.on('end', () => process.stdout.write(String(data.length)));",
      ],
      stdin: payload,
      timeoutMs: 10_000,
    });
    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(result.stdout.trim()).toBe(String(payload.length));
  });

  it("handles EPIPE cleanly when child exits immediately before stdin finishes", async () => {
    const hugePayload = "A".repeat(512 * 1024);
    const result = await runSubprocess({
      command: process.execPath,
      args: ["-e", "process.stderr.write('early exit'); process.exit(3);"],
      stdin: hugePayload,
      timeoutMs: 10_000,
    });
    expect(result.exitCode).toBe(3);
    expect(result.stderr).toContain("early exit");
  });

  it("kills full process tree on timeout so grandchild does not survive", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "tree-kill-test-"));
    const pidFile = path.join(tmpDir, "grandchild.pid");
    try {
      const childScript = `
        const { spawn } = require("node:child_process");
        const fs = require("node:fs");
        const grand = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
        fs.writeFileSync(${JSON.stringify(pidFile)}, String(grand.pid), "utf8");
        setInterval(() => {}, 1000);
      `;

      const result = await runSubprocess({
        command: process.execPath,
        args: ["-e", childScript],
        timeoutMs: 800,
      });

      expect(result.timedOut).toBe(true);
      const rawPid = (await readFile(pidFile, "utf8")).trim();
      const grandchildPid = Number(rawPid);
      expect(Number.isInteger(grandchildPid) && grandchildPid > 0).toBe(true);

      // Give OS a brief moment to reap killed process table entry
      await new Promise((r) => setTimeout(r, 250));
      expect(isPidAlive(grandchildPid)).toBe(false);
    } finally {
      await rm(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  });

  it("resolves npm.cmd to node.exe without shell:true and rejects non-node .cmd files on Windows", async () => {
    if (process.platform !== "win32") {
      return;
    }

    const resolvedNpm = await resolveExecutable("npm");
    expect(resolvedNpm.executable.toLowerCase()).toBe(process.execPath.toLowerCase());
    expect(resolvedNpm.prefixArgs[0]).toMatch(/npm-cli\.js$/i);

    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "bad-cmd-test-"));
    const badCmd = path.join(tmpDir, "evil.cmd");
    try {
      await writeFile(badCmd, "@echo off\r\necho arbitrary batch\r\n", "utf8");
      await expect(resolveExecutable(badCmd)).rejects.toThrow(
        UnsupportedWindowsShimError
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});

it("does not launch a new worker after cancellation", async () => {
  let started = false;
  const signal = AbortSignal.abort(new Error("cancelled before spawn"));
  await expect(runSubprocess({
    command: process.execPath, args:["-v"], signal, onSpawn: () => { started = true; }
  })).rejects.toThrow("cancelled before spawn");
  expect(started).toBe(false);
});
