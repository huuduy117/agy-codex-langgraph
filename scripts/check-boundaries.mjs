import { execFileSync } from "node:child_process";
import { realpathSync, readFileSync, lstatSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const [from, to] = process.argv.slice(2);
if (!from || !to)
  throw Error("Expected source and prohibited module directories");
const root = realpathSync(
  execFileSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  }).trim(),
);
const source = path.resolve(root, from);
const forbidden = path.resolve(root, to);
function inside(parent, file) {
  const rel = path.relative(parent, file);
  return (
    rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel)
  );
}
if (!inside(root, source) || !inside(root, forbidden))
  throw Error("Use repository directories");
const files = execFileSync(
  "git",
  [
    "--literal-pathspecs",
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "-z",
    "--",
    from,
  ],
  { cwd: root, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
).split("\0");
let checked = 0;
for (const file of files) {
  if (!/\.[cm]?[jt]sx?$/i.test(file)) continue;
  const full = path.resolve(root, file);
  if (
    !inside(source, full) ||
    !lstatSync(full).isFile() ||
    realpathSync(full) !== full
  )
    throw Error("Unsafe file " + file);
  checked++;
  const text = readFileSync(full, "utf8");
  for (const ref of ts.preProcessFile(text, true, true).importedFiles) {
    const target = path.resolve(
      ref.fileName.startsWith(".") ? path.dirname(full) : root,
      ref.fileName,
    );
    if (inside(forbidden, target)) {
      console.error(
        file + " imports " + ref.fileName + " from a prohibited module",
      );
      process.exitCode = 1;
    }
  }
}
if (!checked) throw Error("No source files found for " + from);
