import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export async function withTempRunDir<T>(
  prefix: string,
  fn: (dir: string) => Promise<T>
): Promise<T> {
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, "_");
  const dir = path.join(
    os.tmpdir(),
    `agy-codex-${safePrefix}-${randomUUID()}`
  );
  await mkdir(dir, { recursive: true });
  try {
    return await fn(dir);
  } finally {
    await rm(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
}
