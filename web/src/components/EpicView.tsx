import { useState } from "react";
import type { RunSnapshot } from "../types";
import { postEpic } from "../api";

function Diagram({
  rows,
  select,
}: {
  rows: RunSnapshot[];
  select: (id: string) => void;
}) {
  if (!rows.length) return <p>Updating dependencies…</p>;
  const positions = new Map<string, { x: number; y: number }>(),
    columns: number[] = [];
  const remaining = new Set(rows);
  while (remaining.size) {
    const size = remaining.size;
    for (const run of remaining) {
      if (!run.epic!.depends.every((id) => positions.has(id))) continue;
      const level = Math.max(
        0,
        ...run.epic!.depends.map((id) => positions.get(id)!.x / 184 + 1),
      );
      positions.set(run.threadId, {
        x: 184 * level,
        y: (columns[level] ?? 0) * 94,
      });
      columns[level] = (columns[level] ?? 0) + 1;
      remaining.delete(run);
    }
    if (size === remaining.size) return <p>Loading dependencies…</p>;
  }
  return (
    <div style={{ overflow: "auto" }}>
      <div
        style={{
          position: "relative",
          width: columns.length * 184,
          height: 94 * Math.max(...columns),
        }}
      >
        <svg width="100%" height="100%" aria-hidden="true">
          {rows.flatMap((run) =>
            run.epic!.depends.map((id) => {
              const from = positions.get(id)!,
                to = positions.get(run.threadId)!;
              return (
                <path
                  key={id + run.threadId}
                  d={`M${from.x + 144} ${from.y + 38} C${from.x + 166} ${from.y + 38}, ${to.x - 22} ${to.y + 38}, ${to.x} ${to.y + 38}`}
                  fill="none"
                  stroke="var(--accent)"
                  strokeWidth="1.6"
                />
              );
            }),
          )}
        </svg>
        {rows.map((r) => {
          const p = positions.get(r.threadId)!;
          const waiting = r
            .epic!.depends.map(
              (id) => rows.find((item) => item.threadId === id)!,
            )
            .filter((job) => job.runStatus !== "done");
          const status = r.parked
            ? "Parked"
            : r.queueHold
              ? "Checkpoint"
              : waiting.length
                ? "Waiting for " + waiting.map((j) => j.epic!.key).join(", ")
                : r.runStatus;
          return (
            <button
              className="btn epic-node"
              key={r.threadId}
              data-testid={"epic-" + r.epic!.key}
              onClick={() => select(r.threadId)}
              title={r.task}
              style={{ left: p.x, top: p.y }}
            >
              <strong>{r.epic!.key}</strong>
              <span className={"status-chip " + r.runStatus}>{status}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function EpicView({
  runs,
  workspace,
  select,
}: {
  runs: RunSnapshot[];
  workspace: string;
  select: (id: string) => void;
}) {
  const [title, setTitle] = useState(""),
    [mode,setMode]=useState("off"),
    [draft, setDraft] = useState(""),
    [checklistMd, setChecklistMd] = useState(""),
    [checklistFiles, setChecklistFiles] = useState(""),
    [checklistInfo, setChecklistInfo] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const groups = new Map<string, RunSnapshot[]>();
  for (const run of runs)
    if (run.epic) {
      if (!groups.has(run.epic.version)) groups.set(run.epic.version, []);
      groups.get(run.epic.version)!.push(run);
    }
  async function send(fn: () => Promise<void>) {
    setError("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="stage-scroll-view">
      <details className="stage-card" open={!groups.size}>
        <summary>New Epic · {workspace}</summary>
        <div className="field-group">
          <input
            aria-label="Epic goal"
            className="field-input"
            placeholder="Describe the outcome"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              setDraft("");
            }}
          />
          <label>Clarification
            <select className="field-input" value={mode} onChange={e=>setMode(e.target.value)}>
              <option value="off">Off</option><option value="auto">Auto</option><option value="always">Always</option>
            </select>
          </label>
          {runs.filter(r=>r.repoPath===workspace&&!r.retired&&r.proposal&&!runs.some(child=>child.epic?.id===r.threadId)).map(r=>
            <button key={r.threadId} className="btn" onClick={()=>{setTitle(r.task);setDraft(JSON.stringify(r.proposal,null,2));}}>Review draft · {r.task}</button>)}
          <button
            className="btn"
            disabled={busy || !title.trim()}
            onClick={() =>
              void send(async () => {
                const response=await postEpic("/api/epics/plan",{task:title,repoPath:workspace,clarificationMode:mode});
                if(typeof response.threadId==="string")select(response.threadId);
                else setDraft(JSON.stringify(response,null,2));
              })
            }
          >
            Propose tasks with AGY
          </button>
          <label>
            Review the plan, dependencies and scopes. Set slots to 2 only for
            independent files and declared test resources. Criteria start at 1.
          </label>
          <details>
            <summary>Import Markdown checklist</summary>
            <div className="field-group">
              <textarea
                className="field-textarea"
                rows={4}
                aria-label="Markdown checklist"
                placeholder={"- [ ] First task\n  check: npm test -- unit\n- [x] Done task (skipped)"}
                value={checklistMd}
                onChange={(e) => setChecklistMd(e.target.value)}
              />
              <input
                className="field-input"
                aria-label="Checklist allowed files"
                placeholder="src/a.ts, src/b.ts"
                value={checklistFiles}
                onChange={(e) => setChecklistFiles(e.target.value)}
              />
              <button
                className="btn"
                type="button"
                disabled={busy || !checklistMd.trim() || !checklistFiles.trim()}
                onClick={() =>
                  void send(async () => {
                    const files = checklistFiles
                      .split(",")
                      .map((f) => f.trim())
                      .filter(Boolean);
                    const result = await postEpic("/api/epics/import-checklist", {
                      markdown: checklistMd,
                      files,
                    });
                    setDraft(JSON.stringify(result.draft, null, 2));
                    setChecklistInfo(
                      `Imported draft · skipped ${String(result.skippedDone)} done · ${String(result.parkedCount)} marked [!] for review`,
                    );
                  })
                }
              >
                Convert checklist to draft
              </button>
              {checklistInfo && <small>{checklistInfo}</small>}
            </div>
          </details>
          <textarea
            className="field-textarea"
            rows={12}
            aria-label="Epic plan JSON"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button
            className="btn btn-coral"
            disabled={busy || !draft.trim() || !title.trim()}
            onClick={() =>
              void send(async () => {
                await postEpic("/api/runs", {
                  repoPath: workspace,
                  task: title,
                  dryRun: false,
                  epic: JSON.parse(draft),
                });
                setTitle("");
                setDraft("");
              })
            }
          >
            Confirm and queue tasks
          </button>
        </div>
      </details>
      {error && (
        <div className="hitl-error" role="alert">
          {error}
        </div>
      )}
      {[...groups].map(([version, items]) => {
        const rows = items.filter((r) => !r.epic!.replacedBy);
        const first = items[0]!.epic!,
          result = rows.find((r) => r.epic!.overall)?.epic?.overall;
        return (
          <div className="stage-card" key={version}>
            <div className="stage-card-header">
              <strong>
                {first.title} · {first.target}
              </strong>
              <span className="tag-pill">
                {result
                  ? result.passed
                    ? "Epic DONE"
                    : "Overall checks failed"
                  : items.some((r) => r.queuePaused)
                    ? "Queue paused"
                    : "In progress"}
              </span>
            </div>
            <small>
              {items[0]!.repoPath} · {version.slice(0, 8)} · {first.slots}{" "}
              slot(s)
            </small>
            {items[0]?.retired?<p>Archived · pending tasks cancelled</p>:first.parent&&
              <button className="btn" disabled={busy} onClick={()=>void send(async()=>{
                if(!window.confirm("Archive this Epic and cancel all queued children? Integrated changes stay in Git. Review and approve a new draft to continue."))return;
                await postEpic("/api/runs/"+first.id+"/retire",{});
                setTitle(first.title);setDraft("");
              })}>Revise Epic and cancel queued tasks</button>}
            {result && (
              <p>
                {result.sha.slice(0, 10)} · {result.summary}
              </p>
            )}
            <Diagram rows={rows} select={select} />
            {rows.map((row) => (
              <div key={row.threadId} className="field-group">
                <button
                  className="thread-link"
                  style={{ textAlign: "left" }}
                  onClick={() => select(row.threadId)}
                >
                  {row.epic!.key} · {row.task.split("\n")[0]}
                </button>
                <small>
                  {row.epic!.files.join(", ")} ·{" "}
                  {row.epic!.criteria.join(" · ")}
                </small>
                {row.epic!.replaces && (
                  <button
                    className="thread-link"
                    onClick={() => select(row.epic!.replaces!)}
                  >
                    Previous attempt
                  </button>
                )}
                {["failed", "stopped"].includes(row.runStatus) && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const task = new FormData(e.currentTarget).get("task");
                      void send(async () => {
                        await postEpic(
                          "/api/runs/" + row.threadId + "/replace",
                          { task },
                        );
                      });
                    }}
                  >
                    <input
                      required
                      name="task"
                      className="field-input"
                      aria-label={"Correct " + row.epic!.key}
                      placeholder="Corrected task"
                    />
                    <button className="btn" disabled={busy}>
                      Replace failed task
                    </button>
                  </form>
                )}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
