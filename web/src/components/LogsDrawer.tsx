import { Maximize2, Minimize2, Pin, Trash2 } from "lucide-react";
import type { StepLogEvent } from "../types";

interface LogsDrawerProps {
  logs: StepLogEvent[];
  expanded: boolean;
  pinned: boolean;
  onToggleExpand: () => void;
  onTogglePin: () => void;
  onClear: () => void;
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toTimeString().slice(0, 8);
  } catch {
    return iso.slice(11, 19);
  }
}

export function LogsDrawer({
  logs,
  expanded,
  pinned,
  onToggleExpand,
  onTogglePin,
  onClear,
}: LogsDrawerProps) {
  return (
    <section className="logs-drawer" aria-label="Execution logs">
      <div className="logs-header" onClick={onToggleExpand}>
        <div className="logs-header-left">
          <span>Logs</span>
          {logs.length > 0 ? (
            <span className="tag-pill tabular">{logs.length}</span>
          ) : null}
        </div>
        <div
          className="logs-header-right"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="logs-action"
            onClick={onClear}
            disabled={logs.length === 0}
          >
            <Trash2 size={13} strokeWidth={1.6} />
            <span>Clear execution</span>
          </button>
          <button
            type="button"
            className={`logs-action ${pinned ? "pinned" : ""}`}
            onClick={onTogglePin}
            title={pinned ? "Unpin logs" : "Pin logs open"}
            aria-label={pinned ? "Unpin logs" : "Pin logs open"}
          >
            <Pin size={13} strokeWidth={1.6} />
          </button>
          <button
            type="button"
            className="logs-action"
            onClick={onToggleExpand}
            title={expanded ? "Collapse logs" : "Expand logs"}
            aria-label={expanded ? "Collapse logs" : "Expand logs"}
          >
            {expanded ? (
              <Minimize2 size={13} strokeWidth={1.6} />
            ) : (
              <Maximize2 size={13} strokeWidth={1.6} />
            )}
          </button>
        </div>
      </div>

      {expanded ? (
        <div className="logs-body" tabIndex={0} aria-label="Log entries">
          {logs.length === 0 ? (
            <div style={{ color: "var(--text-muted)", padding: "8px 6px" }}>
              No super-step events recorded yet. Run a flow to stream structured logs here.
            </div>
          ) : (
            logs.map((entry, idx) => (
              <div
                key={`${entry.timestamp}-${entry.node}-${idx}`}
                className="log-row"
              >
                <span className="log-time tabular">
                  {formatTime(entry.timestamp)}
                </span>
                <span className="log-node">{entry.node}</span>
                <span className="log-iter tabular">
                  {entry.iteration}/{entry.maxIterations}
                </span>
                <span className="log-decision" title={entry.decision ?? entry.status}>
                  {entry.decision ?? entry.status}
                </span>
                <span className="log-summary" title={entry.summary}>
                  {entry.summary}
                </span>
                <span className="log-dur tabular">{entry.durationMs}ms</span>
              </div>
            ))
          )}
        </div>
      ) : null}
    </section>
  );
}
