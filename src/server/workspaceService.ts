import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { runSubprocess } from "../adapters/subprocess.js";
import type { SubprocessRunnerFn } from "../adapters/types.js";
import { parseGitStatusPorcelainZ } from "../verify/workspaceGuard.js";

export class FsPathError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "FsPathError";
    this.statusCode = statusCode;
  }
}

export interface DirectoryEntryInfo {
  name: string;
  path: string;
  isGitRepo: boolean;
}

export interface FsListResult {
  currentPath: string;
  parentPath: string | null;
  drives: string[];
  entries: DirectoryEntryInfo[];
}

export interface WorkspaceInspection {
  path: string;
  name: string;
  exists: boolean;
  isDirectory: boolean;
  isGitRepo: boolean;
  gitRoot: string | null;
  branch: string | null;
  dirtyCount: number;
  packageScripts: string[];
  suggestedVerifyCommands: string[];
  error?: string;
}

async function detectAvailableDrives(): Promise<string[]> {
  if (process.platform !== "win32") {
    return ["/"];
  }

  const letters = "CDEFGHIJKLMNOPQRSTUVWXYZAB".split("");
  const checks = await Promise.all(
    letters.map(async (letter) => {
      const root = `${letter}:\\`;
      try {
        const info = await stat(root);
        return info.isDirectory() ? root : null;
      } catch {
        return null;
      }
    })
  );

  return checks.filter((drive): drive is string => drive !== null);
}

async function hasGitMarker(dirPath: string): Promise<boolean> {
  try {
    await stat(path.join(dirPath, ".git"));
    return true;
  } catch {
    return false;
  }
}

function cleanUserPathInput(raw?: string): string {
  let trimmed = raw?.trim() ?? "";
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export async function listDirectoryEntries(
  targetPath?: string
): Promise<FsListResult> {
  const raw = cleanUserPathInput(targetPath);
  const resolved = path.resolve(raw.length > 0 ? raw : process.cwd());

  let info;
  try {
    info = await stat(resolved);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new FsPathError(`Directory not found: ${resolved}`, 404);
    }
    throw new FsPathError(
      `Cannot access directory "${resolved}": ${err instanceof Error ? err.message : String(err)}`,
      400
    );
  }

  if (!info.isDirectory()) {
    throw new FsPathError(`Path is not a directory: ${resolved}`, 400);
  }

  let dirents;
  try {
    dirents = await readdir(resolved, { withFileTypes: true });
  } catch (err) {
    throw new FsPathError(
      `Cannot list directory "${resolved}": ${err instanceof Error ? err.message : String(err)}`,
      400
    );
  }

  const dirCandidates: Array<{ name: string; fullPath: string }> = [];
  for (const dirent of dirents) {
    if (dirent.name === ".git") {
      continue;
    }
    const fullPath = path.join(resolved, dirent.name);
    if (dirent.isDirectory()) {
      dirCandidates.push({ name: dirent.name, fullPath });
    } else if (dirent.isSymbolicLink()) {
      try {
        const linked = await stat(fullPath);
        if (linked.isDirectory()) {
          dirCandidates.push({ name: dirent.name, fullPath });
        }
      } catch {
        // Ignore broken or inaccessible symlinks
      }
    }
  }

  const entries = await Promise.all(
    dirCandidates.map(async (item): Promise<DirectoryEntryInfo> => ({
      name: item.name,
      path: item.fullPath,
      isGitRepo: await hasGitMarker(item.fullPath),
    }))
  );

  entries.sort((a, b) => {
    if (a.isGitRepo !== b.isGitRepo) {
      return a.isGitRepo ? -1 : 1;
    }
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  });

  const parentCandidate = path.dirname(resolved);
  const parentPath = parentCandidate !== resolved ? parentCandidate : null;
  const drives = await detectAvailableDrives();

  return {
    currentPath: resolved,
    parentPath,
    drives,
    entries,
  };
}

async function detectPackageScripts(
  dirPath: string
): Promise<{ packageScripts: string[]; suggestedVerifyCommands: string[] }> {
  try {
    const raw = await readFile(path.join(dirPath, "package.json"), "utf8");
    const parsed = JSON.parse(raw) as { scripts?: Record<string, unknown> };
    const scriptsObj = parsed.scripts;
    if (!scriptsObj || typeof scriptsObj !== "object") {
      return { packageScripts: [], suggestedVerifyCommands: [] };
    }

    const scriptNames = Object.keys(scriptsObj).filter(
      (key) => typeof scriptsObj[key] === "string"
    );

    const suggested: string[] = [];
    if (scriptNames.includes("typecheck")) {
      suggested.push("npm run typecheck");
    }
    if (scriptNames.includes("lint")) {
      suggested.push("npm run lint");
    }
    if (scriptNames.includes("test")) {
      suggested.push("npm test");
    }
    if (suggested.length === 0 && scriptNames.includes("build")) {
      suggested.push("npm run build");
    }

    return {
      packageScripts: scriptNames,
      suggestedVerifyCommands: suggested,
    };
  } catch {
    return { packageScripts: [], suggestedVerifyCommands: [] };
  }
}

export async function inspectWorkspace(
  targetPath: string,
  runner: SubprocessRunnerFn = runSubprocess
): Promise<WorkspaceInspection> {
  const trimmed = cleanUserPathInput(targetPath);
  if (!trimmed) {
    return {
      path: "",
      name: "",
      exists: false,
      isDirectory: false,
      isGitRepo: false,
      gitRoot: null,
      branch: null,
      dirtyCount: 0,
      packageScripts: [],
      suggestedVerifyCommands: [],
      error: "Workspace path is required.",
    };
  }

  const resolved = path.resolve(trimmed);
  const name = path.basename(resolved) || resolved;

  let info;
  try {
    info = await stat(resolved);
  } catch {
    return {
      path: resolved,
      name,
      exists: false,
      isDirectory: false,
      isGitRepo: false,
      gitRoot: null,
      branch: null,
      dirtyCount: 0,
      packageScripts: [],
      suggestedVerifyCommands: [],
      error: `Directory does not exist: ${resolved}`,
    };
  }

  if (!info.isDirectory()) {
    return {
      path: resolved,
      name,
      exists: true,
      isDirectory: false,
      isGitRepo: false,
      gitRoot: null,
      branch: null,
      dirtyCount: 0,
      packageScripts: [],
      suggestedVerifyCommands: [],
      error: `Path is not a directory: ${resolved}`,
    };
  }

  const { packageScripts, suggestedVerifyCommands } =
    await detectPackageScripts(resolved);

  let isGitRepo = false;
  let gitRoot: string | null = null;
  let branch: string | null = null;
  let dirtyCount = 0;

  try {
    const insideRes = await runner({
      command: "git",
      args: ["rev-parse", "--is-inside-work-tree"],
      cwd: resolved,
      timeoutMs: 5_000,
    });

    if (
      insideRes.exitCode === 0 &&
      insideRes.stdout.trim().toLowerCase() === "true"
    ) {
      isGitRepo = true;

      const [topRes, symRes, statusRes] = await Promise.all([
        runner({
          command: "git",
          args: ["rev-parse", "--show-toplevel"],
          cwd: resolved,
          timeoutMs: 5_000,
        }),
        runner({
          command: "git",
          args: ["symbolic-ref", "--short", "HEAD"],
          cwd: resolved,
          timeoutMs: 5_000,
        }),
        runner({
          command: "git",
          args: ["status", "--porcelain=v1", "-uall", "-z"],
          cwd: resolved,
          timeoutMs: 5_000,
        }),
      ]);

      if (topRes.exitCode === 0 && topRes.stdout.trim()) {
        gitRoot = path.resolve(topRes.stdout.trim());
      }

      if (symRes.exitCode === 0 && symRes.stdout.trim()) {
        branch = symRes.stdout.trim();
      } else {
        const abbrevRes = await runner({
          command: "git",
          args: ["rev-parse", "--abbrev-ref", "HEAD"],
          cwd: resolved,
          timeoutMs: 5_000,
        });
        if (abbrevRes.exitCode === 0 && abbrevRes.stdout.trim()) {
          branch = abbrevRes.stdout.trim();
        }
      }

      if (statusRes.exitCode === 0) {
        dirtyCount = parseGitStatusPorcelainZ(statusRes.stdout).length;
      }
    }
  } catch {
    // Non-fatal: git binary may be unavailable or folder inaccessible
  }

  return {
    path: resolved,
    name,
    exists: true,
    isDirectory: true,
    isGitRepo,
    gitRoot,
    branch,
    dirtyCount,
    packageScripts,
    suggestedVerifyCommands,
  };
}
