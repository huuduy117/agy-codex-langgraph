import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import type { SubprocessRunnerFn } from "../adapters/types.js";
import { runSubprocess } from "../adapters/subprocess.js";

export interface Impact {
  files: { path: string; reason: string }[];
  warnings: string[];
  requiresReview: boolean;
}
const excluded =
  /(^|\/)(node_modules|vendor|coverage|dist|build|generated|\.git|\.next|\.env[^/]*|[^/]*(?:secret|credentials|private[-_]?key|\.min\.|\.generated\.)[^/]*|[^/]*\.(?:pem|pfx|key|p12|map|lock))($|\/)/i;
const source = /\.[cm]?[jt]sx?$/i;
const test = /(^|\/)(__tests__|tests?|specs?)\/|\.(spec|test)\./i;
const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function formatImpact(impact: Impact) {
  return [
    ...impact.warnings.map((w) => "Warning: " + w),
    ...impact.files.map((f) => f.path + " — " + f.reason),
  ].join("\n");
}

// Only metadata leaves the collector. Never copy file bodies or package scripts into prompts.
export async function analyzeImpact(
  repo: string,
  task: string,
  runner: SubprocessRunnerFn = runSubprocess,
  budget = 8 * 1024 * 1024,
  signal?: AbortSignal,
): Promise<Impact> {
  const warnings = new Set<string>();
  const missing = new Set(
    task
      .replaceAll("\\", "/")
      .match(
        /[\p{L}\d_@.-]+(?:\/[\p{L}\d_@.-]+)*\.(?:[cm]?[jt]sx?|json|py|go|rs|java|vue|css|html|md|txt)\b/giu,
      ) ?? [],
  );
  const unavailable = () => ({
    files: [],
    warnings: ["Git index unavailable"],
    requiresReview: missing.size > 0,
  });
  const result = await runner({
    command: "git",
    args: ["ls-files", "-z", "--cached"],
    cwd: repo,
    maxOutputBytes: 8 * 1024 * 1024,
    timeoutMs: 10000,
    signal,
  }).catch(() => null);
  signal?.throwIfAborted();
  if (!result || result.exitCode !== 0 || result.timedOut || result.aborted)
    return unavailable();
  const root = await realpath(repo);
  const paths = result.stdout.split("\0");
  let requiresReview =
    !!paths.pop() || Buffer.byteLength(result.stdout) >= 8 * 1024 * 1024;
  if (requiresReview) warnings.add("Git index truncated");
  const words = new Set(
    task
      .toLowerCase()
      .match(/[\p{L}\d_$]{3,}/gu)
      ?.filter(
        (w) =>
          ![
            "the",
            "test",
            "tests",
            "src",
            "fix",
            "add",
            "update",
            "json",
            "and",
            "for",
          ].includes(w),
      ) ?? [],
  );
  const weights = new Map<string, number>();
  const files = new Set<string>();
  for (const file of paths) {
    if (
      !file ||
      excluded.test(file) ||
      /[\x00-\x1f]/.test(file) ||
      file.length > 400
    )
      continue;
    const name = path.posix.basename(file);
    const explicit = missing.has(file) || missing.has(name);
    const matches = name
      .toLowerCase()
      .split(/[._-]/)
      .some((w) => words.has(w));
    weights.set(file, explicit ? 4 : matches ? 3 : test.test(file) ? 1 : 0);
    files.add(file);
  }
  const ranked = [...files].sort(
    (a, b) => weights.get(b)! - weights.get(a)! || byName(a, b),
  );
  const touched = new Map<string, string>();
  const links = new Map<string, Map<string, string>>();
  const unresolved = new Set<string>();
  const ts = await import("typescript");
  let remaining = budget;
  async function read(file: string) {
    const full = path.resolve(root, file);
    if (!full.startsWith(path.join(root, path.sep))) return;
    const info = await lstat(full);
    if (
      !info.isFile() ||
      info.isSymbolicLink() ||
      (await realpath(full)) !== full
    )
      return;
    if (info.size > 128 * 1024 || info.size > remaining) return;
    const handle = await open(full, "r");
    try {
      const data = Buffer.alloc(info.size);
      const { bytesRead } = await handle.read(data);
      remaining -= info.size;
      if (bytesRead === info.size && !data.includes(0))
        return data.toString("utf8");
    } finally {
      await handle.close();
    }
  }
  const aliases = new Map<string, string[]>();
  if (files.has("tsconfig.json")) {
    const cfg = await read("tsconfig.json").catch(() => undefined);
    const opts =
      cfg &&
      ts.parseConfigFileTextToJson("tsconfig.json", cfg).config
        ?.compilerOptions;
    for (const [alias, patterns] of Object.entries(opts?.paths ?? {})) {
      if (Array.isArray(patterns))
        aliases.set(
          alias,
          patterns
            .filter((p) => typeof p === "string")
            .map((p) =>
              path.posix.join(
                typeof opts.baseUrl === "string" ? opts.baseUrl : ".",
                p,
              ),
            ),
        );
    }
  }
  function link(from: string, to: string, reason: string) {
    if (!links.has(from)) links.set(from, new Map());
    links.get(from)!.set(to, reason);
  }
  function record(file: string, spec: string) {
    const candidates: string[] = [];
    if (spec.startsWith("."))
      candidates.push(path.posix.join(path.posix.dirname(file), spec));
    for (const [pattern, replacements] of aliases) {
      const [start = "", end = ""] = pattern.split("*");
      if (
        pattern === spec ||
        (pattern.includes("*") && spec.startsWith(start) && spec.endsWith(end))
      ) {
        for (const p of replacements)
          candidates.push(
            p.replace("*", spec.slice(start.length, spec.length - end.length)),
          );
      }
    }
    if (!candidates.length && !spec.startsWith("@/")) return;
    for (const p of candidates) {
      const base = p.replace(/\.[mc]?js$/, "");
      const dep = [
        p,
        ...[
          ".ts",
          ".tsx",
          ".js",
          ".jsx",
          ".mts",
          ".cts",
          "/index.ts",
          "/index.tsx",
          "/index.js",
        ].map((ext) => base + ext),
      ].find((f) => files.has(f));
      if (dep) {
        link(file, dep, "import from " + file);
        link(dep, file, (test.test(file) ? "test of " : "caller of ") + dep);
        return;
      }
    }
    unresolved.add(file);
  }

  let skipped = 0,
    scanned = 0;
  for (const file of ranked) {
    signal?.throwIfAborted();
    const weight = weights.get(file)!;
    if (weight >= 3) touched.set(file, weight === 4 ? "task path" : "filename");
    if (!source.test(file)) continue;
    if (++scanned > 4000 || remaining <= 0) {
      skipped++;
      continue;
    }
    const body = await read(file).catch(() => undefined);
    if (body === undefined) {
      skipped++;
      continue;
    }
    if (!touched.has(file) && words.size) {
      const scanner = ts.createScanner(
        ts.ScriptTarget.Latest,
        true,
        ts.LanguageVariant.Standard,
        body,
      );
      for (
        let token = scanner.scan();
        token !== ts.SyntaxKind.EndOfFileToken;
        token = scanner.scan()
      ) {
        if (
          token === ts.SyntaxKind.Identifier &&
          words.has(scanner.getTokenText().toLowerCase())
        ) {
          touched.set(
            file,
            test.test(file) ? "test reference" : "symbol reference",
          );
          break;
        }
      }
    }
    for (const ref of ts.preProcessFile(body, true, true).importedFiles)
      record(file, ref.fileName);
    missing.delete(file);
    missing.delete(path.posix.basename(file));
  }
  for (const name of missing) {
    if (!source.test(name) && files.has(name)) {
      warnings.add("Non-JS/TS path requires manual impact review");
    } else warnings.add("Requested path missing, excluded or unreadable");
    requiresReview = true;
  }
  if (skipped) {
    warnings.add(
      skipped + " source files skipped (size, scan limit or unsafe path)",
    );
    requiresReview = true;
  }
  let frontier = [...touched.keys()];
  for (let depth = 0; depth < 3; depth++) {
    const next: string[] = [];
    for (const f of frontier)
      for (const [other, reason] of links.get(f) ?? []) {
        if (!touched.has(other)) {
          touched.set(other, reason);
          next.push(other);
        }
      }
    frontier = next;
  }
  if (
    frontier.some((f) =>
      [...(links.get(f)?.keys() ?? [])].some((k) => !touched.has(k)),
    )
  ) {
    warnings.add("Dependency depth limit reached");
    requiresReview = true;
  }
  if ([...touched.keys()].some((f) => unresolved.has(f))) {
    warnings.add("Unresolved local dependency in impacted module");
    requiresReview = true;
  }
  if (!touched.size)
    warnings.add("No direct match. Showing a sample of tracked paths");
  const selected = touched.size
    ? [...touched.keys()]
    : [...files].sort(byName).slice(0, 20);
  const entries: Impact["files"] = [];
  let size = 0;
  for (const file of selected) {
    const reason = touched.get(file) ?? "sample";
    size += file.length + reason.length + 5;
    if (size > 14000 || entries.length >= 120) {
      warnings.add("Related file list truncated");
      requiresReview = true;
      break;
    }
    entries.push({ path: file, reason });
  }
  return { files: entries, warnings: [...warnings], requiresReview };
}
