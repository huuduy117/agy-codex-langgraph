import { open } from "node:fs/promises";
import path from "node:path";
import {
  runSubprocess,
  tokenizeCommand,
} from "../adapters/subprocess.js";
import type {
  SubprocessRunnerFn,
  Verifier,
  VerifyOutcome,
  VerifyRequest,
} from "../adapters/types.js";
import type { WorkspaceSnapshot } from "../state/schemas.js";
import { WorkspaceGuard } from "./workspaceGuard.js";

export interface DeterministicVerifierOptions {
  verifyCommands: string[];
  verifyTimeoutMs: number;
  maxDiffChars: number;
  maxErrorTailChars: number;
}

export function truncateStart(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const omitted = text.length - maxChars;
  return `${text.slice(0, maxChars)}\n[...diff truncated: ${omitted} chars omitted]`;
}

export function truncateTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const omitted = text.length - maxChars;
  return `[...${omitted} leading chars omitted]\n${text.slice(-maxChars)}`;
}

export async function readBoundedFilePrefix(
  filePath: string,
  maxBytes: number
): Promise<{ buffer: Buffer; totalSize: number }> {
  const handle = await open(filePath, "r");
  try {
    const info = await handle.stat();
    const toRead = Math.max(0, Math.min(info.size, maxBytes));
    const buffer = Buffer.alloc(toRead);
    if (toRead > 0) {
      const { bytesRead } = await handle.read(buffer, 0, toRead, 0);
      return {
        buffer: bytesRead < toRead ? buffer.subarray(0, bytesRead) : buffer,
        totalSize: info.size,
      };
    }
    return { buffer, totalSize: info.size };
  } finally {
    await handle.close();
  }
}

async function buildUntrackedPreview(
  worktreeRoot: string,
  relPath: string,
  maxBytes = 8192
): Promise<string> {
  try {
    const { buffer: slice, totalSize } = await readBoundedFilePrefix(
      path.resolve(worktreeRoot, relPath),
      maxBytes
    );
    if (slice.includes(0)) {
      return `diff --git a/${relPath} b/${relPath}\nnew binary file (${totalSize} bytes)\n`;
    }
    const text = slice.toString("utf8");
    const lines = text.split(/\r?\n/).map((line) => `+${line}`);
    const suffix =
      totalSize > maxBytes
        ? `[...untracked file preview truncated at ${maxBytes} bytes]`
        : "";
    return [
      `diff --git a/${relPath} b/${relPath}`,
      "new file (untracked)",
      "--- /dev/null",
      `+++ b/${relPath}`,
      ...lines,
      suffix,
    ]
      .filter((s) => s.length > 0)
      .join("\n");
  } catch {
    return `diff --git a/${relPath} b/${relPath}\n(new untracked file could not be read)\n`;
  }
}

export class DeterministicVerifier implements Verifier {
  private readonly guard: WorkspaceGuard;

  constructor(
    private readonly options: DeterministicVerifierOptions,
    private readonly runner: SubprocessRunnerFn = runSubprocess
  ) {
    this.guard = new WorkspaceGuard(runner);
  }

  async captureBaseline(repoPath: string): Promise<WorkspaceSnapshot> {
    return this.guard.captureBaseline(repoPath);
  }

  private async collectScopedDiff(
    repoPath: string,
    headCommit: string | null,
    changedFiles: readonly string[],
    untrackedChangedFiles: readonly string[]
  ): Promise<string> {
    if (changedFiles.length === 0) {
      return "";
    }

    const parts: string[] = [];
    const untrackedSet = new Set(untrackedChangedFiles);
    const trackedFiles = changedFiles.filter((f) => !untrackedSet.has(f));

    if (trackedFiles.length > 0) {
      if (headCommit !== null) {
        const diffRes = await this.runner({
          command: "git",
          args: [
            "-c",
            "core.quotepath=false",
            "diff",
            "HEAD",
            "--",
            ...trackedFiles,
          ],
          cwd: repoPath,
          timeoutMs: 30_000,
        });
        if (diffRes.stdout.trim().length > 0) {
          parts.push(diffRes.stdout.trimEnd());
        }
      } else {
        // Unborn repository (0 commits): combine unstaged + staged diff on changedFiles
        const unstaged = await this.runner({
          command: "git",
          args: ["-c", "core.quotepath=false", "diff", "--", ...trackedFiles],
          cwd: repoPath,
          timeoutMs: 30_000,
        });
        const staged = await this.runner({
          command: "git",
          args: [
            "-c",
            "core.quotepath=false",
            "diff",
            "--cached",
            "--",
            ...trackedFiles,
          ],
          cwd: repoPath,
          timeoutMs: 30_000,
        });
        if (unstaged.stdout.trim().length > 0) {
          parts.push(unstaged.stdout.trimEnd());
        }
        if (staged.stdout.trim().length > 0) {
          parts.push(staged.stdout.trimEnd());
        }
      }
    }

    for (const untracked of untrackedChangedFiles) {
      parts.push(await buildUntrackedPreview(repoPath, untracked));
    }

    return truncateStart(parts.join("\n\n"), this.options.maxDiffChars);
  }

  async verify(
    input: VerifyRequest,
    signal?: AbortSignal
  ): Promise<VerifyOutcome> {
    const inspection = await this.guard.inspectChanges(
      input.repoPath,
      input.baseline,
      input.plan.allowedFiles
    );

    const diff = await this.collectScopedDiff(
      inspection.worktreeRoot,
      input.baseline ? input.baseline.headCommit : inspection.currentHead,
      inspection.changedFiles,
      inspection.untrackedChangedFiles
    );

    if (inspection.headChanged || inspection.outOfScopeFiles.length > 0) {
      const reasons: string[] = [];
      if (inspection.headChanged) {
        reasons.push(
          `Git HEAD changed during codex_worker execution (baseline=${String(input.baseline?.headCommit)}, current=${String(inspection.currentHead)}).`
        );
      }
      if (inspection.outOfScopeFiles.length > 0) {
        reasons.push(
          `Modified files outside plan.allowedFiles: ${inspection.outOfScopeFiles.join(", ")}`
        );
      }

      const detail = reasons.join(" ");
      return {
        diff,
        verifyResult: {
          passed: false,
          exitCode: 2,
          summary: `Guardrail violation: ${detail}`,
          rawErrorTail: truncateTail(detail, this.options.maxErrorTailChars),
          outOfScopeFiles: inspection.outOfScopeFiles,
        },
      };
    }

    const passedSummaries: string[] = [];

    for (const commandLine of this.options.verifyCommands) {
      const tokens = tokenizeCommand(commandLine);
      const command = tokens[0];
      if (!command) continue;
      const args = tokens.slice(1);

      const res = await this.runner({
        command,
        args,
        cwd: input.repoPath,
        timeoutMs: this.options.verifyTimeoutMs,
        signal,
      });

      if (res.timedOut || res.aborted || res.exitCode !== 0) {
        const combined = [res.stdout, res.stderr]
          .filter((s) => s.trim().length > 0)
          .join("\n--- STDERR ---\n");
        const reason = res.timedOut
          ? `timed out after ${this.options.verifyTimeoutMs}ms`
          : res.aborted
            ? "aborted"
            : `exited with code ${String(res.exitCode)}`;

        return {
          diff,
          verifyResult: {
            passed: false,
            exitCode: res.exitCode ?? 1,
            summary: `Verify command failed ("${commandLine}"): ${reason}`,
            rawErrorTail: truncateTail(
              combined || reason,
              this.options.maxErrorTailChars
            ),
            outOfScopeFiles: [],
          },
        };
      }

      passedSummaries.push(`${commandLine} (${res.durationMs}ms)`);
    }

    return {
      diff,
      verifyResult: {
        passed: true,
        exitCode: 0,
        summary:
          passedSummaries.length > 0
            ? `All ${passedSummaries.length} verify command(s) passed: ${passedSummaries.join(", ")}`
            : "Guardrail passed (no verify commands configured).",
        rawErrorTail: "",
        outOfScopeFiles: [],
      },
    };
  }
}
