import { spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { splitArgsString } from "../config/env.js";

export interface ResolvedCommand {
  executable: string;
  prefixArgs: string[];
}

export interface SubprocessOptions {
  command: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  stdin?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxOutputBytes?: number;
  onSpawn?: (pid: number) => void;
}

export interface SubprocessResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  durationMs: number;
}

export class UnsupportedWindowsShimError extends Error {
  readonly shimPath: string;

  constructor(shimPath: string, reason?: string) {
    super(
      `Unsupported Windows batch/cmd shim "${shimPath}" under shell:false policy.${reason ? ` ${reason}` : ""} Set AGY_BIN / CODEX_BIN to the native .exe binary instead.`
    );
    this.name = "UnsupportedWindowsShimError";
    this.shimPath = shimPath;
  }
}

export class SubprocessExecutionError extends Error {
  readonly command: string;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly stderr: string;

  constructor(
    message: string,
    details: {
      command: string;
      exitCode: number | null;
      timedOut: boolean;
      aborted: boolean;
      stderr: string;
    }
  ) {
    super(message);
    this.name = "SubprocessExecutionError";
    this.command = details.command;
    this.exitCode = details.exitCode;
    this.timedOut = details.timedOut;
    this.aborted = details.aborted;
    this.stderr = details.stderr;
  }
}

export function tokenizeCommand(commandLine: string): string[] {
  return splitArgsString(commandLine);
}

async function isRegularFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return false;
    if (process.platform !== "win32") {
      await access(filePath, fsConstants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function getEnvPath(env: NodeJS.ProcessEnv): string {
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === "path" && typeof value === "string") {
      return value;
    }
  }
  return "";
}

function getWindowsPathExts(env: NodeJS.ProcessEnv): string[] {
  let raw = ".EXE;.COM;.CMD;.BAT";
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === "pathext" && typeof value === "string" && value.trim()) {
      raw = value;
      break;
    }
  }
  const exts = raw
    .split(";")
    .map((ext) => ext.trim())
    .filter((ext) => ext.length > 0);
  // Prefer native executables (.EXE/.COM) before .CMD/.BAT shims
  const nativeExts = exts.filter((e) => /^\.(exe|com)$/i.test(e));
  const otherExts = exts.filter((e) => !/^\.(exe|com)$/i.test(e));
  return [...nativeExts, ...otherExts];
}

async function resolveNodeCmdShim(cmdPath: string): Promise<ResolvedCommand> {
  const content = await readFile(cmdPath, "utf8");
  const cmdDir = path.dirname(cmdPath);
  const lines = content.split(/\r?\n/);

  // Collect simple SET "VAR=VALUE" assignments referencing %~dp0 or %dp0%
  const vars = new Map<string, string>();
  for (const line of lines) {
    const setMatch = /^\s*SET\s+"?([A-Za-z0-9_]+)=(.+?)"?\s*$/i.exec(line);
    if (setMatch && setMatch[1] && setMatch[2]) {
      const varName = setMatch[1].toUpperCase();
      const varVal = setMatch[2].replace(/^"|"$/g, "");
      if (/%~?dp0%?/i.test(varVal)) {
        vars.set(varName, varVal);
      }
    }
  }

  const expandVars = (line: string): string =>
    line.replace(/%([A-Za-z0-9_]+)%/g, (full, name: string) => {
      const replacement = vars.get(name.toUpperCase());
      return replacement ?? full;
    });

  // Prefer the final invocation line forwarding %* (e.g. `"%NODE_EXE%" "%NPM_CLI_JS%" %*`)
  const invocationLines = lines
    .filter((line) => /%\*\s*$/.test(line))
    .reverse();

  const patterns = [
    /"?%(?:~?dp0)%?[\\/]([^"\r\n]+\.(?:js|cjs|mjs))"?/gi,
  ];

  const candidates: string[] = [];
  for (const rawLine of invocationLines) {
    const expanded = expandVars(rawLine);
    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(expanded)) !== null) {
        const rel = match[1]?.trim();
        if (rel) {
          candidates.push(path.resolve(cmdDir, rel));
        }
      }
    }
  }

  for (const candidate of candidates) {
    try {
      const info = await stat(candidate);
      if (info.isFile()) {
        return {
          executable: process.execPath,
          prefixArgs: [candidate],
        };
      }
    } catch {
      // Try next candidate
    }
  }

  throw new UnsupportedWindowsShimError(
    cmdPath,
    "No valid Node.js entrypoint script was found inside this .cmd/.bat file."
  );
}

async function findExecutableOnDisk(
  command: string,
  env: NodeJS.ProcessEnv
): Promise<string> {
  const hasSeparator =
    command.includes("/") ||
    command.includes("\\") ||
    /^[A-Za-z]:/.test(command);

  const isWin = process.platform === "win32";
  const pathExts = isWin ? getWindowsPathExts(env) : [""];
  const hasExt = path.extname(command).length > 0;

  const checkCandidatesInDir = async (
    basePath: string
  ): Promise<string | null> => {
    if (hasExt) {
      return (await isRegularFile(basePath)) ? basePath : null;
    }
    if (!isWin) {
      return (await isRegularFile(basePath)) ? basePath : null;
    }
    for (const ext of pathExts) {
      const candidate = `${basePath}${ext}`;
      if (await isRegularFile(candidate)) {
        return candidate;
      }
    }
    return null;
  };

  if (hasSeparator) {
    const abs = path.resolve(command);
    const found = await checkCandidatesInDir(abs);
    if (found) return found;
    throw new SubprocessExecutionError(`Executable not found: "${command}"`, {
      command,
      exitCode: null,
      timedOut: false,
      aborted: false,
      stderr: "",
    });
  }

  const dirs = getEnvPath(env)
    .split(path.delimiter)
    .map((d) => d.trim().replace(/^"(.*)"$/, "$1"))
    .filter((d) => d.length > 0);

  for (const dir of dirs) {
    const found = await checkCandidatesInDir(path.join(dir, command));
    if (found) return found;
  }

  throw new SubprocessExecutionError(
    `Executable "${command}" not found in PATH.`,
    {
      command,
      exitCode: null,
      timedOut: false,
      aborted: false,
      stderr: "",
    }
  );
}

export async function resolveExecutable(
  command: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<ResolvedCommand> {
  const resolvedPath = await findExecutableOnDisk(command, env);

  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(resolvedPath)) {
    return resolveNodeCmdShim(resolvedPath);
  }

  return {
    executable: resolvedPath,
    prefixArgs: [],
  };
}

async function killProcessTree(pid: number): Promise<void> {
  if (process.platform === "win32") {
    await new Promise<void>((resolve) => {
      const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
        shell: false,
        windowsHide: true,
        stdio: "ignore",
      });
      killer.on("error", () => resolve());
      killer.on("close", () => resolve());
    });
    return;
  }

  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      return;
    }
  }

  await new Promise((r) => setTimeout(r, 1500));

  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already exited
    }
  }
}

export async function runSubprocess(
  options: SubprocessOptions
): Promise<SubprocessResult> {
  const startedAt = performance.now();
  const env = options.env ?? process.env;
  const resolved = await resolveExecutable(options.command, env);
  options.signal?.throwIfAborted();
  const maxOutputBytes = options.maxOutputBytes ?? 2 * 1024 * 1024;

  return new Promise<SubprocessResult>((resolve, reject) => {
    const child = spawn(
      resolved.executable,
      [...resolved.prefixArgs, ...options.args],
      {
        cwd: options.cwd,
        env,
        shell: false,
        windowsHide: true,
        detached: process.platform !== "win32",
        stdio:
          options.stdin !== undefined
            ? ["pipe", "pipe", "pipe"]
            : ["ignore", "pipe", "pipe"],
      }
    );

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let forceCloseTimer: NodeJS.Timeout | undefined;
    let timeoutTimer: NodeJS.Timeout | undefined;

    const finalize = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (forceCloseTimer) clearTimeout(forceCloseTimer);
      if (options.signal) {
        options.signal.removeEventListener("abort", onAbort);
      }
      resolve({
        exitCode,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        timedOut,
        aborted,
        durationMs: Math.round(performance.now() - startedAt),
      });
    };

    const triggerTerminate = () => {
      if (child.pid !== undefined) {
        void killProcessTree(child.pid).finally(() => {
          if (settled || options.onSpawn) return;
          forceCloseTimer = setTimeout(() => finalize(null), 3000);
          forceCloseTimer.unref();
        });
      } else {
        finalize(null);
      }
    };

    const onAbort = () => {
      if (settled) return;
      aborted = true;
      triggerTerminate();
    };

    if (options.signal) {
      if (options.signal.aborted) {
        aborted = true;
        triggerTerminate();
      } else {
        options.signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        triggerTerminate();
      }, options.timeoutMs);
      timeoutTimer.unref();
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdoutBytes >= maxOutputBytes) return;
      const remaining = maxOutputBytes - stdoutBytes;
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      stdoutChunks.push(slice);
      stdoutBytes += slice.length;
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrBytes >= maxOutputBytes) return;
      const remaining = maxOutputBytes - stderrBytes;
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      stderrChunks.push(slice);
      stderrBytes += slice.length;
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (forceCloseTimer) clearTimeout(forceCloseTimer);
      if (options.signal) {
        options.signal.removeEventListener("abort", onAbort);
      }
      reject(
        new SubprocessExecutionError(
          `Failed to spawn "${options.command}": ${err.message}`,
          {
            command: options.command,
            exitCode: null,
            timedOut,
            aborted,
            stderr: Buffer.concat(stderrChunks).toString("utf8"),
          }
        )
      );
    });

    child.on("close", (code) => {
      finalize(code);
    });

    if (child.pid && options.onSpawn) {
      try {
        options.onSpawn(child.pid);
      } catch (err) {
        triggerTerminate();
        child.once("exit", () => reject(err));
        return;
      }
    }

    if (options.stdin !== undefined && child.stdin) {
      // Absorb EPIPE / broken pipe when the child exits before reading all of stdin
      child.stdin.on("error", () => {});
      child.stdin.end(options.stdin, "utf8");
    }
  });
}
