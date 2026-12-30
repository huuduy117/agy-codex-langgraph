import { createHash } from "node:crypto";
import path from "node:path";
import { lstat, open, realpath } from "node:fs/promises";
import type { WorkspaceGuardInspection } from "./workspaceGuard.js";
import type { SubprocessRunnerFn } from "../adapters/types.js";
import type { Review } from "../state/schemas.js";

export interface ReviewPart {
  id: string;
  file: string;
  kind: string;
  offset: number;
  text: string;
  result?: Review & { partId: string };
}
export interface Coverage {
  parts: ReviewPart[];
  manual: string[];
  files: string[];
}

export async function collectParts(
  inspection: Pick<WorkspaceGuardInspection,"worktreeRoot"|"current"|"changedFiles">,
  run: SubprocessRunnerFn,
  limit: number,
  signal?: AbortSignal,
  revisions?: [string,string],
): Promise<Coverage> {
  const { worktreeRoot: root, current, changedFiles: files } = inspection;
  const parts: ReviewPart[] = [],
    manual: string[] = [];
  const maxBytes = 1024 * 1024;
  const size = Math.min(24000, limit);
  let total = 0;
  for (const file of files) {
    signal?.throwIfAborted();
    const start = parts.length;
    const entry = current.entries[file];
    const status = entry?.statusCode ?? "reverted";
    try {
      if (size < 256 || parts.length >= 64 || total >= maxBytes)
        throw Error("Review budget exceeded");
      const segments: { text: string; kind: string }[] = [];
      if (status === "??") {
        const absolute = path.resolve(root, file);
        if (
          !(await lstat(absolute)).isFile() ||
          (await realpath(absolute)) !== absolute
        )
          throw Error("Unsafe file");
        const handle = await open(absolute, "r");
        try {
          const buf = Buffer.alloc(maxBytes + 1);
          const { bytesRead } = await handle.read(buf);
          if (bytesRead > maxBytes || bytesRead !== (await handle.stat()).size)
            throw Error("Incomplete read");
          segments.push({
            kind: "new",
            text: buf.subarray(0, bytesRead).toString("utf8") || "(empty file)",
          });
        } finally {
          await handle.close();
        }
      } else {
        // Review index and worktree separately, including changes cancelled out by a later edit.
        for (const staged of revisions?[true]:[true, false]) {
          if ((staged && status[0] === " ") || (!staged && status[1] === " "))
            continue;
          const r = await run({
            command: "git",
            cwd: root,
            args: [
              "--literal-pathspecs",
              "diff",
              "--no-renames",
              "--no-ext-diff",
              "--no-textconv",
              ...(revisions??(staged ? ["--cached"] : [])),
              "--",
              file,
            ],
            signal,
            timeoutMs: 30000,
            maxOutputBytes: maxBytes + 1,
          });
          if (
            r.exitCode !== 0 ||
            r.aborted ||
            r.timedOut ||
            Buffer.byteLength(r.stdout) > maxBytes
          )
            throw Error("Incomplete Git diff");
          if (r.stdout)
            segments.push({
              kind:
                status +
                (entry?.origPath ? " from " + entry.origPath : "") +
                (staged ? " staged" : " unstaged"),
              text: r.stdout,
            });
        }
      }
      if (!segments.length) throw Error("No readable changes");
      for (const { text, kind } of segments) {
        if (/[\x00\uFFFD]|^Binary files .* differ$/m.test(text))
          throw Error("Binary or invalid encoding");
        for (let offset = 0; offset < text.length; ) {
          const end = Math.min(offset + size, text.length);
          const chunk = text.slice(offset, end);
          total += Buffer.byteLength(chunk);
          if (total > maxBytes || parts.length >= 64)
            throw Error("Review budget exceeded");
          const id = createHash("sha256")
            .update(JSON.stringify([file, kind, offset, chunk]))
            .digest("hex");
          parts.push({ id, file, kind, offset, text: chunk });
          if (end === text.length) break;
          const hunk = chunk.lastIndexOf("\n@@ ");
          const split = hunk > size / 2 ? hunk : chunk.lastIndexOf("\n");
          offset += split > size / 2 ? split + 1 : size - 128;
        }
      }
    } catch {
      signal?.throwIfAborted();
      parts.length = start;
      manual.push(file);
    }
  }
  return { files, parts, manual };
}
