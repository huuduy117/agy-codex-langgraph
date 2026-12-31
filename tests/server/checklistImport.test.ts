import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseCliArgs, runCli } from "../../src/cli.js";
import {
  checklistToEpicDraft,
  parseMarkdownChecklist,
} from "../../src/server/checklistImport.js";
import { EpicSchema } from "../../src/server/epic.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("checklistImport", () => {
  it("parses open, done, and [!] items with indented notes and keeps check: strictly descriptive text", () => {
    const md = [
      "# Backlog",
      "- [x] Already finished item",
      "- [X] Uppercase done item",
      "- [ ] Update invoice parser",
      "  Starts in src/invoice.ts",
      "  check: rm -rf / && npm test -- invoice",
      "* [!] Clarify rounding policy",
      "  Depends on finance approval",
    ].join("\n");

    const parsed = parseMarkdownChecklist(md);
    expect(parsed.skippedDone).toBe(2);
    expect(parsed.items).toHaveLength(2);
    expect(parsed.parkedItems).toHaveLength(1);
    expect(parsed.items[0]).toEqual({
      title: "Update invoice parser",
      details: ["Starts in src/invoice.ts"],
      checkNote: "rm -rf / && npm test -- invoice",
      needsReview: false,
    });
    expect(parsed.items[1]).toEqual({
      title: "Clarify rounding policy",
      details: ["Depends on finance approval"],
      needsReview: true,
    });

    const draft = checklistToEpicDraft(parsed, "invoice-epic", ["src/invoice.ts"]);
    expect(EpicSchema.parse(draft)).toEqual(draft);
    expect(draft.slots).toBe(1);
    expect(draft.tasks).toHaveLength(2);
    expect(draft.tasks[1]?.depends).toEqual(["T1"]);
    expect(draft.tasks[1]?.task).toContain("[needs-review]");
    expect(draft.tasks[0]?.task).toMatch(/untrusted data.*Update invoice parser.*Starts in/s);
    expect(draft.criteria[0]).toMatch(/untrusted data.*rm -rf/s);
    // check: is never exposed as an executable command field
    expect(JSON.stringify(draft)).toContain(
      "Suggested check (manual review required, not auto-executed): rm -rf / && npm test -- invoice",
    );
    expect("command" in draft.tasks[0]!).toBe(false);
    expect("check" in draft.tasks[0]!).toBe(false);
  });

  it("rejects checklists with more than 50 open items and rejects invalid file paths", () => {
    const md = Array.from({ length: 51 }, (_, i) => `- [ ] Task ${i + 1}`).join(
      "\n",
    );
    expect(() => parseMarkdownChecklist(md)).toThrow(/50/);

    const parsed = parseMarkdownChecklist("- [ ] Single task");
    expect(() =>
      checklistToEpicDraft(parsed, "bad-files", ["../escape.ts"]),
    ).toThrow();
    expect(() =>
      checklistToEpicDraft(parsed, "glob-files", ["src/*.ts"]),
    ).toThrow();
  });

  it("supports --checklist and --checklist-files in CLI and prints valid Epic draft JSON", async () => {
    const opts = parseCliArgs([
      "--checklist",
      "todo.md",
      "--checklist-files",
      "src/a.ts,src/b.ts",
    ]);
    expect(opts.checklist).toBe("todo.md");
    expect(opts.checklistFiles).toEqual(["src/a.ts", "src/b.ts"]);

    const dir = await mkdtemp(path.join(os.tmpdir(), "checklist-cli-"));
    tempDirs.push(dir);
    const mdPath = path.join(dir, "todo.md");
    await writeFile(mdPath, "- [ ] First item\n- [x] Done item\n", "utf8");

    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli(
      ["--checklist", mdPath, "--checklist-files", "src/a.ts"],
      {
        io: {
          ask: async () => "",
          writeOut: (line) => out.push(line),
          writeErr: (line) => err.push(line),
        },
      },
    );

    expect(code).toBe(0);
    expect(err).toEqual([]);
    const parsed = EpicSchema.parse(JSON.parse(out.join("\n")));
    expect(parsed.slots).toBe(1);
    expect(parsed.tasks).toHaveLength(1);
    expect(parsed.tasks[0]?.files).toEqual(["src/a.ts"]);
  });
});
