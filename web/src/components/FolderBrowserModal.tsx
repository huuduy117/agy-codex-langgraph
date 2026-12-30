import {
  ArrowUp,
  ChevronRight,
  Folder,
  FolderGit2,
  HardDrive,
  Loader2,
  Search,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { listDirectory } from "../api";
import type { FsListResult } from "../types";

interface FolderBrowserModalProps {
  open: boolean;
  initialPath?: string;
  onSelect: (selectedPath: string) => void;
  onClose: () => void;
}

export function FolderBrowserModal({
  open,
  initialPath,
  onSelect,
  onClose,
}: FolderBrowserModalProps) {
  const [listing, setListing] = useState<FsListResult | null>(null);
  const [pathInput, setPathInput] = useState(initialPath ?? "");
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPath = useCallback(async (target?: string) => {
    setLoading(true);
    setError(null);
    try {
      const data = await listDirectory(target);
      setListing(data);
      setPathInput(data.currentPath);
      setFilter("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void loadPath(initialPath || undefined);
  }, [open, initialPath, loadPath]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const filteredEntries = useMemo(() => {
    const entries = listing?.entries ?? [];
    const q = filter.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((item) => item.name.toLowerCase().includes(q));
  }, [listing, filter]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Browse local folder"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card modal-browser" data-testid="folder-browser-modal">
        <div className="modal-header">
          <div className="modal-title-group">
            <FolderGit2 size={16} strokeWidth={1.6} color="var(--accent)" />
            <span className="modal-title">Browse local folder</span>
          </div>
          <button
            type="button"
            className="btn btn-ghost-icon"
            aria-label="Close folder browser"
            onClick={onClose}
          >
            <X size={15} strokeWidth={1.6} />
          </button>
        </div>

        <div className="modal-body">
          {listing && listing.drives.length > 1 ? (
            <div className="browser-drives">
              {listing.drives.map((drive) => {
                const active = listing.currentPath
                  .toLowerCase()
                  .startsWith(drive.toLowerCase());
                return (
                  <button
                    key={drive}
                    type="button"
                    className={`browser-drive-btn ${active ? "active" : ""}`}
                    onClick={() => void loadPath(drive)}
                  >
                    <HardDrive size={12} strokeWidth={1.6} />
                    <span>{drive}</span>
                  </button>
                );
              })}
            </div>
          ) : null}

          <div className="browser-path-row">
            <button
              type="button"
              className="btn btn-ghost-icon"
              title="Parent directory"
              aria-label="Parent directory"
              disabled={!listing?.parentPath || loading}
              onClick={() => {
                if (listing?.parentPath) {
                  void loadPath(listing.parentPath);
                }
              }}
            >
              <ArrowUp size={14} strokeWidth={1.7} />
            </button>

            <input
              type="text"
              className="field-input"
              aria-label="Current directory path"
              style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void loadPath(pathInput);
                }
              }}
            />

            <button
              type="button"
              className="btn"
              disabled={loading}
              onClick={() => void loadPath(pathInput)}
            >
              Open
            </button>
          </div>

          <div className="browser-search-wrap">
            <Search size={13} strokeWidth={1.6} color="#84848D" />
            <input
              type="text"
              className="browser-search-input"
              aria-label="Filter subfolders"
              placeholder="Filter subfolders"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>

          {error ? <div className="hitl-error">{error}</div> : null}

          <div className="browser-list">
            {loading ? (
              <div className="browser-empty">
                <Loader2 size={14} strokeWidth={1.7} className="spin-slow" />
                <span>Reading directory...</span>
              </div>
            ) : filteredEntries.length === 0 ? (
              <div className="browser-empty">
                <span>No matching subfolders in this directory</span>
              </div>
            ) : (
              filteredEntries.map((entry) => (
                <div key={entry.path} className="browser-row">
                  <button
                    type="button"
                    className="browser-row-main"
                    onClick={() => void loadPath(entry.path)}
                  >
                    {entry.isGitRepo ? (
                      <FolderGit2 size={15} strokeWidth={1.6} color="#59B57C" />
                    ) : (
                      <Folder size={15} strokeWidth={1.6} color="#84848D" />
                    )}
                    <span className="browser-row-name">{entry.name}</span>
                    {entry.isGitRepo ? (
                      <span className="status-chip done">git</span>
                    ) : null}
                    <ChevronRight
                      size={13}
                      strokeWidth={1.6}
                      color="#56565E"
                      style={{ marginLeft: "auto", flexShrink: 0 }}
                    />
                  </button>
                  <button
                    type="button"
                    className="browser-row-select"
                    onClick={() => {
                      onSelect(entry.path);
                      onClose();
                    }}
                  >
                    Select
                  </button>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="modal-footer">
          <span
            className="modal-footer-path"
            title={listing?.currentPath ?? pathInput}
          >
            {listing?.currentPath ?? pathInput}
          </span>
          <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-coral"
              disabled={!listing?.currentPath || loading}
              onClick={() => {
                if (listing?.currentPath) {
                  onSelect(listing.currentPath);
                  onClose();
                }
              }}
            >
              Use current folder
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
