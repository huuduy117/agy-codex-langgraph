import { createHash } from "node:crypto";
import { lstat, readFile, readlink } from "node:fs/promises";
import path from "node:path";
import {
  SubprocessExecutionError,
  runSubprocess,
} from "../adapters/subprocess.js";
import type { SubprocessRunnerFn } from "../adapters/types.js";
import {
  normalizeRelativeRepoPath,
  type WorkspaceFileEntry,
  type WorkspaceSnapshot,
} from "../state/schemas.js";

export interface ParsedGitStatusEntry {
  statusCode: string;
  path: string;
  origPath?: string;
}

export interface WorkspaceGuardInspection {
  current: WorkspaceSnapshot;
  worktreeRoot: string;
  changedFiles: string[];
  outOfScopeFiles: string[];
  untrackedChangedFiles: string[];
  headChanged: boolean;
  currentHead: string | null;
}

function normalizeGitPath(rawPath: string): string {
  let normalized = rawPath.replace(/\\/g, "/").replace(/\/+/g, "/");
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  return normalized;
}

function pathMatchKey(normalizedPath: string): string {
  return process.platform === "win32"
    ? normalizedPath.toLowerCase()
    : normalizedPath;
}

export function parseGitStatusPorcelainZ(stdout: string): ParsedGitStatusEntry[] {
  if (!stdout) return [];
  const tokens = stdout.split("\0");
  const entries: ParsedGitStatusEntry[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.length === 0) {
      continue;
    }
    if (token.length < 4) {
      continue;
    }

    const statusCode = token.slice(0, 2);
    const filePath = normalizeGitPath(token.slice(3));
    const isRenameOrCopy =
      statusCode[0] === "R" ||
      statusCode[0] === "C" ||
      statusCode[1] === "R" ||
      statusCode[1] === "C";

    if (isRenameOrCopy && i + 1 < tokens.length) {
      const origRaw = tokens[i + 1]!;
      i++;
      entries.push({
        statusCode,
        path: filePath,
        origPath: normalizeGitPath(origRaw),
      });
    } else {
      entries.push({
        statusCode,
        path: filePath,
      });
    }
  }

  return entries;
}

function parseGitLsFilesStagedZ(stdout: string): Map<string, string> {
  const staged = new Map<string, string>();
  if (!stdout) return staged;

  for (const token of stdout.split("\0")) {
    if (!token) continue;
    const tabIdx = token.indexOf("\t");
    if (tabIdx === -1) continue;
    const meta = token.slice(0, tabIdx).trim().split(/\s+/);
    const filePath = normalizeGitPath(token.slice(tabIdx + 1));
    const blobHash = meta[1];
    if (blobHash && filePath) {
      staged.set(filePath, blobHash);
    }
  }

  return staged;
}

async function hashWorkingFile(
  repoPath: string,
  relPath: string
): Promise<{ exists: boolean; workingSha256: string | null }> {
  const absPath = path.resolve(repoPath, relPath);
  try {
    const info = await lstat(absPath);
    if (info.isSymbolicLink()) {
      const target = await readlink(absPath);
      const digest = createHash("sha256")
        .update(`symlink:${target}`, "utf8")
        .digest("hex");
      return { exists: true, workingSha256: digest };
    }
    if (info.isFile()) {
      const bytes = await readFile(absPath);
      const digest = createHash("sha256").update(bytes).digest("hex");
      return { exists: true, workingSha256: digest };
    }
    return { exists: true, workingSha256: "dir" };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { exists: false, workingSha256: null };
    }
    throw err;
  }
}

function entriesEqual(a: WorkspaceFileEntry, b: WorkspaceFileEntry): boolean {
  return (
    a.statusCode === b.statusCode && a.origPath === b.origPath &&
    a.exists === b.exists &&
    a.workingSha256 === b.workingSha256 &&
    a.stagedBlobHash === b.stagedBlobHash
  );
}

export class WorkspaceGuard {
  constructor(
    private readonly runner: SubprocessRunnerFn = runSubprocess,
    private readonly gitTimeoutMs = 30_000
  ) {}

  private async runGit(
    repoPath: string,
    args: string[],
    allowFailure = false
  ) {
    const res = await this.runner({
      command: "git",
      args,
      cwd: repoPath,
      timeoutMs: this.gitTimeoutMs,
    });

    if(Buffer.byteLength(res.stdout)>=2*1024*1024)throw Error("Git inventory incomplete. Split the workspace before verification.");
    if (!allowFailure && (res.timedOut || res.aborted || res.exitCode !== 0)) {
      throw new SubprocessExecutionError(
        `git ${args.join(" ")} failed (exit=${String(res.exitCode)}): ${res.stderr.trim() || res.stdout.trim()}`,
        {
          command: "git",
          exitCode: res.exitCode,
          timedOut: res.timedOut,
          aborted: res.aborted,
          stderr: res.stderr,
        }
      );
    }

    return res;
  }

  async resolveWorktreeRoot(repoPath: string): Promise<string> {
    const res = await this.runGit(
      repoPath,
      ["rev-parse", "--show-toplevel"],
      true
    );
    if (res.exitCode === 0 && res.stdout.trim().length > 0) {
      return path.resolve(res.stdout.trim());
    }
    return path.resolve(repoPath);
  }

  async captureBaseline(repoPath: string): Promise<WorkspaceSnapshot> {
    const worktreeRoot = await this.resolveWorktreeRoot(repoPath);
    const headRes = await this.runGit(
      worktreeRoot,
      ["rev-parse", "--verify", "HEAD"],
      true
    );
    const headCommit =
      headRes.exitCode === 0 && headRes.stdout.trim().length > 0
        ? headRes.stdout.trim()
        : null;

    const statusRes = await this.runGit(worktreeRoot, [
      "status",
      "--porcelain=v1",
      "-uall",
      "-z",
    ]);
    const statusEntries = parseGitStatusPorcelainZ(statusRes.stdout);

    const stagedHashes = new Map<string, string>();
    const paths = statusEntries.filter(e=>e.statusCode!=="??").flatMap(e => e.origPath ? [e.path,e.origPath] : [e.path]);
    for (let i = 0; i < paths.length;) {
      const batch: string[] = [];
      let length = 0;
      while (i < paths.length && batch.length < 50 && length < 16000) {
        const file = paths[i++]!;
        batch.push(file);
        length += file.length + 3;
      }
      const result = await this.runGit(worktreeRoot, ["--literal-pathspecs","ls-files","-s","-z","--",...batch]);
      for (const [name, hash] of parseGitLsFilesStagedZ(result.stdout)) stagedHashes.set(name,hash);
    }

    const entries: Record<string, WorkspaceFileEntry> = {};

    const recordPath = async (relPath: string, statusCode: string) => {
      const { exists, workingSha256 } = await hashWorkingFile(
        worktreeRoot,
        relPath
      );
      entries[relPath] = {
        statusCode,
        exists,
        workingSha256,
        stagedBlobHash: stagedHashes.get(relPath) ?? null,
      };
    };

    for (const item of statusEntries) {
      await recordPath(item.path, item.statusCode);
      if (item.origPath) {
        entries[item.path]!.origPath = item.origPath;
        await recordPath(item.origPath, `${item.statusCode}:orig`);
      }
    }

    return {
      headCommit,
      entries,
    };
  }

  async inspectChanges(
    repoPath: string,
    baseline: WorkspaceSnapshot | null,
    allowedFiles: readonly string[]
  ): Promise<WorkspaceGuardInspection> {
    const worktreeRoot = await this.resolveWorktreeRoot(repoPath);
    const current = await this.captureBaseline(worktreeRoot);
    const base: WorkspaceSnapshot = baseline ?? {
      headCommit: current.headCommit,
      entries: {},
    };

    const headChanged = current.headCommit !== base.headCommit;
    const changedSet = new Set<string>();
    const untrackedChangedFiles: string[] = [];

    // 1. Check files currently dirty/untracked/renamed
    for (const [relPath, currentEntry] of Object.entries(current.entries)) {
      const baseEntry = base.entries[relPath];
      if (!baseEntry || !entriesEqual(baseEntry, currentEntry)) {
        changedSet.add(relPath);
        if (currentEntry.statusCode === "??") {
          untrackedChangedFiles.push(relPath);
        }
      }
    }

    // 2. Check files that were dirty at baseline but disappeared (reverted/deleted/committed)
    for (const relPath of Object.keys(base.entries)) {
      if (!(relPath in current.entries)) {
        changedSet.add(relPath);
      }
    }

    const allowedKeys = new Set(
      allowedFiles.map((file) => pathMatchKey(normalizeRelativeRepoPath(file)))
    );

    const changedFiles = Array.from(changedSet).sort();
    const outOfScopeFiles = changedFiles.filter(
      (file) => !allowedKeys.has(pathMatchKey(file))
    );

    return {
      worktreeRoot,
      current,
      changedFiles,
      outOfScopeFiles,
      untrackedChangedFiles: untrackedChangedFiles.sort(),
      headChanged,
      currentHead: current.headCommit,
    };
  }
}
