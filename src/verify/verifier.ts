import {collectParts} from "./coverage.js";
import { createHash } from "node:crypto";
import type { Evidence, Gates } from "../state/schemas.js";
import { lstat, open } from "node:fs/promises";
import path from "node:path";
import { runSubprocess, tokenizeCommand } from "../adapters/subprocess.js";
import type {
  SubprocessRunnerFn,
  Verifier,
  VerifyOutcome,
  VerifyRequest,
} from "../adapters/types.js";
import type { WorkspaceSnapshot } from "../state/schemas.js";
import { WorkspaceGuard } from "./workspaceGuard.js";

export interface DeterministicVerifierOptions {
  offload?:boolean;
  gates?: Gates;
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
  maxBytes: number,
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
  maxBytes = 8192,
): Promise<string> {
  try {
    if (!(await lstat(path.resolve(worktreeRoot, relPath))).isFile()) {
      return `${relPath}: non-regular file, preview unavailable`;
    }
    const { buffer: slice, totalSize } = await readBoundedFilePrefix(
      path.resolve(worktreeRoot, relPath),
      maxBytes,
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
    private readonly runner: SubprocessRunnerFn = runSubprocess,
  ) {
    this.guard = new WorkspaceGuard(runner);
  }

  async captureBaseline(repoPath: string): Promise<WorkspaceSnapshot> {
    return this.guard.captureBaseline(repoPath);
  }

  async collectScopedDiff(
    repoPath: string,
    headCommit: string | null,
    changedFiles: readonly string[],
    untrackedChangedFiles: readonly string[],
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
            "--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv",
            "HEAD",
            "--",
            ...trackedFiles,
          ],
          cwd: repoPath,
          timeoutMs: 30_000,
        });
        if (diffRes.exitCode !== 0 || diffRes.timedOut || diffRes.aborted) {
          throw new Error("Could not read the Git diff.");
        }
        if (diffRes.stdout.trim().length > 0) {
          parts.push(diffRes.stdout.trimEnd());
        }
      } else {
        // Unborn repository (0 commits): combine unstaged + staged diff on changedFiles
        const unstaged = await this.runner({
          command: "git",
          args: ["-c", "core.quotepath=false", "--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--", ...trackedFiles],
          cwd: repoPath,
          timeoutMs: 30_000,
        });
        if (unstaged.exitCode !== 0 || unstaged.timedOut || unstaged.aborted) {
          throw new Error("Could not read the Git diff.");
        }
        const staged = await this.runner({
          command: "git",
          args: [
            "-c",
            "core.quotepath=false",
            "--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv",
            "--cached",
            "--",
            ...trackedFiles,
          ],
          cwd: repoPath,
          timeoutMs: 30_000,
        });
        if (staged.exitCode !== 0 || staged.timedOut || staged.aborted) {
          throw new Error("Could not read the Git diff.");
        }
        if (unstaged.stdout.trim().length > 0) {
          parts.push(unstaged.stdout.trimEnd());
        }
        if (staged.stdout.trim().length > 0) {
          parts.push(staged.stdout.trimEnd());
        }
      }
    }

    for (const file of changedFiles) {
      if (untrackedSet.has(file))
        parts.push(await buildUntrackedPreview(repoPath, file));
    }

    return truncateStart(parts.join("\n\n"), this.options.maxDiffChars);
  }

  private async verifyGates(
    input: VerifyRequest,
    gates: Gates,
    signal?: AbortSignal,
  ): Promise<VerifyOutcome> {
    const { repoPath, plan, baseline } = input;
    const inspect = () =>
      this.guard.inspectChanges(repoPath, baseline, plan.allowedFiles);
    const start = await inspect();
    const version = JSON.stringify(start.current);
    const evidence: Evidence = {
      workspace: createHash("sha256").update(version).digest("hex"),
      version: createHash("sha256")
        .update(JSON.stringify([start.current, plan, gates, input.iteration]))
        .digest("hex"),
      criteria: plan.acceptanceCriteria.map((text, i) => ({
        id: "AC-" + (i + 1),
        text,
        manual: gates.manual.includes(i + 1) || /^\[manual\]/i.test(text),
        checks: [],
      })),
      checks: gates.checks.map((check) => ({
        name: check.name,
        status: "pending",
        durationMs: 0,
        detail: "",
      })),
    };
    const blocked = (reason: string, files: string[] = []) => {
      evidence.block = reason;
      return {
        diff: "",
        verifyResult: {
          passed: false,
          exitCode: 2,
          summary: reason,
          rawErrorTail: "",
          outOfScopeFiles: files,
          evidence,
        },
      };
    };
    if (!baseline || start.headChanged || start.outOfScopeFiles.length)
      return blocked(
        "Check HEAD, baseline and allowed files",
        start.outOfScopeFiles,
      );
    const touched = [...start.changedFiles, ...plan.allowedFiles];
    for (const [i, gate] of gates.checks.entries()) {
      const entry = evidence.checks[i]!;
      if (
        gate.paths?.length &&
        start.changedFiles.length &&
        !gate.paths.some((prefix) =>
          touched.some((file) => file.startsWith(prefix)),
        )
      ) {
        entry.status = "not applicable";
        entry.detail = "Outside configured paths: " + gate.paths.join(", ");
        continue;
      }
      if (gate.criteria?.some((n) => !evidence.criteria[n - 1]))
        return blocked("Unknown acceptance criterion: " + gate.name);
      for (const [index, c] of evidence.criteria.entries())
        if (!gate.criteria || gate.criteria.includes(index + 1))
          c.checks.push(gate.name);
    }
    if (
      gates.manual.some((n) => !evidence.criteria[n - 1]) ||
      !evidence.checks.some((c) => c.status === "pending") ||
      evidence.criteria.some((c) => !c.manual && !c.checks.length)
    )
      return blocked("Missing required checks or acceptance criteria");
    const diff = await this.collectScopedDiff(
      start.worktreeRoot,
      baseline.headCommit,
      start.changedFiles,
      start.untrackedChangedFiles,
    );
    for (const [i, entry] of evidence.checks.entries()) {
      if (entry.status !== "pending") continue;
      if(this.options.offload){
        entry.status="passed";
        entry.detail="Git HEAD and allowed files only. CI is pending.";
        continue;
      }
      let result;
      const begin = Date.now();
      try {
        const [command, ...args] = tokenizeCommand(gates.checks[i]!.command);
        if (!command) return blocked("Missing command for " + entry.name);
        result = await this.runner({
          command,
          args,
          cwd: repoPath,
          signal,
          timeoutMs: this.options.verifyTimeoutMs,
        });
      } catch {
        entry.status = "failed";
        entry.durationMs = Date.now() - begin;
        return blocked("Unable to start check: " + entry.name);
      }
      entry.durationMs = result.durationMs;
      const pass = result.exitCode === 0 && !result.aborted && !result.timedOut;
      entry.status = pass ? "passed" : "failed";
      entry.detail = result.timedOut
        ? "Timeout"
        : result.aborted
          ? "Aborted"
          : "Exit " + result.exitCode;
      const after = await inspect();
      if (JSON.stringify(after.current) !== version)
        return blocked(
          "Workspace changed during " + entry.name,
          after.outOfScopeFiles,
        );
      if (!pass)
        return {
          diff,
          verifyResult: {
            passed: false,
            exitCode: result.exitCode || 1,
            summary: entry.name + " failed. " + entry.detail,
            rawErrorTail: truncateTail(
              result.stderr + "\n" + result.stdout,
              this.options.maxErrorTailChars,
            ),
            outOfScopeFiles: [],
            evidence,
          },
        };
    }
    const coverage=await collectParts(start,this.runner,this.options.maxDiffChars,signal);
    for(const file of coverage.manual) evidence.criteria.push({id:"File "+file,text:"Manual review required (binary, unreadable or over budget)",manual:true,checks:[]});
    const manual = evidence.criteria.some((c) => c.manual);
    return {
      coverage,
      diff,
      verifyResult: {
        passed: !manual,
        exitCode: 0,
        summary: manual
          ? "Manual acceptance required"
          : this.options.offload?"Workspace scope passed. CI pending.":"All required checks passed",
        rawErrorTail: "",
        outOfScopeFiles: [],
        evidence,
      },
    };
  }

  async verify(
    input: VerifyRequest,
    signal?: AbortSignal,
  ): Promise<VerifyOutcome> {
    if(this.options.offload)return this.verifyGates(input,{
      checks:[{name:"Git workspace scope",command:""}],manual:this.options.gates?.manual??[]
    },signal);
    if (this.options.gates)
      return this.verifyGates(input, this.options.gates, signal);
    const inspection = await this.guard.inspectChanges(
      input.repoPath,
      input.baseline,
      input.plan.allowedFiles,
    );

    const diff = await this.collectScopedDiff(
      inspection.worktreeRoot,
      input.baseline ? input.baseline.headCommit : inspection.currentHead,
      inspection.changedFiles.filter(
        (file) => !inspection.outOfScopeFiles.includes(file),
      ),
      inspection.untrackedChangedFiles,
    );

    if (inspection.headChanged || inspection.outOfScopeFiles.length > 0) {
      const reasons: string[] = [];
      if (inspection.headChanged) {
        reasons.push(
          `Git HEAD changed during codex_worker execution (baseline=${String(input.baseline?.headCommit)}, current=${String(inspection.currentHead)}).`,
        );
      }
      if (inspection.outOfScopeFiles.length > 0) {
        reasons.push(
          `Modified files outside plan.allowedFiles: ${inspection.outOfScopeFiles.join(", ")}`,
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
              this.options.maxErrorTailChars,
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
