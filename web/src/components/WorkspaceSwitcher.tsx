import {
  AlertTriangle,
  Check,
  ChevronDown,
  FolderGit2,
  FolderOpen,
  GitBranch,
  Loader2,
  Plus,
  RefreshCw,
  Terminal,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { inspectWorkspaceApi } from "../api";
import type { SavedWorkspace, WorkspaceInspection } from "../types";
import { FolderBrowserModal } from "./FolderBrowserModal";

interface WorkspaceSwitcherProps {
  open: boolean;
  browserOpen: boolean;
  workspaces: SavedWorkspace[];
  activeWorkspace: SavedWorkspace;
  defaultVerifyCommands: string[];
  inspections: Record<string, WorkspaceInspection>;
  onOpenChange: (open: boolean) => void;
  onBrowserOpenChange: (open: boolean) => void;
  onSelectWorkspace: (id: string) => void;
  onAddWorkspace: (ws: SavedWorkspace) => void;
  onUpdateWorkspace: (id: string, patch: Partial<SavedWorkspace>) => void;
  onRemoveWorkspace: (id: string) => void;
  onInspectionLoaded: (pathKey: string, info: WorkspaceInspection) => void;
}

function cleanPathText(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function splitVerifyLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function WorkspaceSwitcher({
  open,
  browserOpen,
  workspaces,
  activeWorkspace,
  defaultVerifyCommands,
  inspections,
  onOpenChange,
  onBrowserOpenChange,
  onSelectWorkspace,
  onAddWorkspace,
  onUpdateWorkspace,
  onRemoveWorkspace,
  onInspectionLoaded,
}: WorkspaceSwitcherProps) {
  const [draftPath, setDraftPath] = useState("");
  const [draftVerifyText, setDraftVerifyText] = useState("");
  const [draftInspect, setDraftInspect] = useState<WorkspaceInspection | null>(
    null
  );
  const [inspectingDraft, setInspectingDraft] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [editingVerifyId, setEditingVerifyId] = useState<string | null>(null);
  const [editingVerifyText, setEditingVerifyText] = useState("");
  const rootRef = useRef<HTMLDivElement | null>(null);

  const activeInspection = inspections[activeWorkspace.path] ?? null;

  const refreshActiveInspection = useCallback(
    async (targetPath: string) => {
      if (!targetPath.trim()) return;
      try {
        const info = await inspectWorkspaceApi(targetPath);
        onInspectionLoaded(targetPath, info);
      } catch {
        // Ignore transient inspection errors
      }
    },
    [onInspectionLoaded]
  );

  useEffect(() => {
    if (activeWorkspace.path && !inspections[activeWorkspace.path]) {
      void refreshActiveInspection(activeWorkspace.path);
    }
  }, [activeWorkspace.path, inspections, refreshActiveInspection]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (browserOpen) return;
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        onOpenChange(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !browserOpen) {
        onOpenChange(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, browserOpen, onOpenChange]);

  const handleInspectDraft = async (targetPath: string) => {
    const trimmed = cleanPathText(targetPath);
    if (!trimmed) {
      setInspectError("Enter or browse a folder path first.");
      setDraftInspect(null);
      return;
    }
    setInspectingDraft(true);
    setInspectError(null);
    try {
      const info = await inspectWorkspaceApi(trimmed);
      setDraftInspect(info);
      setDraftPath(info.path || trimmed);
      if (info.suggestedVerifyCommands.length > 0 && !draftVerifyText.trim()) {
        setDraftVerifyText(info.suggestedVerifyCommands.join("\n"));
      }
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : String(err));
      setDraftInspect(null);
    } finally {
      setInspectingDraft(false);
    }
  };

  const commitWorkspaceFromInspection = (
    info: WorkspaceInspection,
    customVerifyCommands?: string[]
  ) => {
    const existing = workspaces.find(
      (ws) => ws.path.toLowerCase() === info.path.toLowerCase()
    );
    if (existing) {
      onInspectionLoaded(info.path, info);
      onSelectWorkspace(existing.id);
      setDraftPath("");
      setDraftVerifyText("");
      setDraftInspect(null);
      setInspectError(null);
      onOpenChange(false);
      return;
    }

    const verifyCommands =
      customVerifyCommands !== undefined
        ? customVerifyCommands
        : info.suggestedVerifyCommands;

    const created: SavedWorkspace = {
      id: `ws-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: info.name,
      path: info.path,
      verifyCommands,
    };
    onInspectionLoaded(info.path, info);
    onAddWorkspace(created);
    setDraftPath("");
    setDraftVerifyText("");
    setDraftInspect(null);
    setInspectError(null);
    onOpenChange(false);
  };

  const handleSelectFolderImmediately = async (selectedPath: string) => {
    const cleaned = cleanPathText(selectedPath);
    setInspectingDraft(true);
    setInspectError(null);
    try {
      const info = await inspectWorkspaceApi(cleaned);
      if (!info.exists || !info.isDirectory) {
        setDraftPath(cleaned);
        setDraftInspect(info);
        setInspectError(info.error ?? "Selected path is not a valid directory.");
        onOpenChange(true);
        return;
      }
      commitWorkspaceFromInspection(info);
    } catch (err) {
      setDraftPath(cleaned);
      setInspectError(err instanceof Error ? err.message : String(err));
      onOpenChange(true);
    } finally {
      setInspectingDraft(false);
    }
  };

  const handleAddWorkspace = async () => {
    const trimmed = cleanPathText(draftPath);
    if (!trimmed) {
      setInspectError("Enter or browse a folder path first.");
      return;
    }

    let info = draftInspect;
    if (!info || info.path.toLowerCase() !== trimmed.toLowerCase()) {
      setInspectingDraft(true);
      setInspectError(null);
      try {
        info = await inspectWorkspaceApi(trimmed);
        setDraftInspect(info);
      } catch (err) {
        setInspectError(err instanceof Error ? err.message : String(err));
        setInspectingDraft(false);
        return;
      } finally {
        setInspectingDraft(false);
      }
    }

    if (!info.exists || !info.isDirectory) {
      setInspectError(info.error ?? "Selected path is not a valid directory.");
      return;
    }

    const verifyCommands = splitVerifyLines(draftVerifyText);
    commitWorkspaceFromInspection(info, verifyCommands);
  };

  const isDraftKnownInvalid =
    draftInspect !== null &&
    draftInspect.path.toLowerCase() === cleanPathText(draftPath).toLowerCase() &&
    (!draftInspect.exists || !draftInspect.isDirectory);

  return (
    <div className="ws-switcher-wrap" ref={rootRef}>
      <button
        type="button"
        className={`ws-trigger ${open ? "open" : ""}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        data-testid="workspace-switcher-trigger"
        title={activeWorkspace.path || "Select workspace"}
        onClick={() => onOpenChange(!open)}
      >
        <FolderGit2 size={15} strokeWidth={1.6} color="var(--accent)" />
        <span className="ws-trigger-name">
          {activeWorkspace.name || "Workspace"}
        </span>
        {activeInspection?.isGitRepo && activeInspection.branch ? (
          <span className="ws-trigger-branch">
            <GitBranch size={11} strokeWidth={1.7} />
            <span>{activeInspection.branch}</span>
            {activeInspection.dirtyCount > 0 ? (
              <span
                className="ws-dirty-dot"
                title={`${activeInspection.dirtyCount} dirty file(s)`}
              />
            ) : null}
          </span>
        ) : activeInspection && !activeInspection.isGitRepo ? (
          <span className="ws-trigger-warn" title="Directory is not a Git repository">
            no-git
          </span>
        ) : null}
        <ChevronDown size={13} strokeWidth={1.7} color="#84848D" />
      </button>

      {open ? (
        <div
          className="popover-panel ws-popover"
          role="dialog"
          aria-label="Workspace manager"
          data-testid="workspace-switcher-popover"
        >
          <div className="popover-section-head">
            <span className="popover-section-title">Workspaces</span>
            <button
              type="button"
              className="logs-action"
              title="Re-check active workspace Git status"
              onClick={() => void refreshActiveInspection(activeWorkspace.path)}
            >
              <RefreshCw size={12} strokeWidth={1.6} />
              <span>Refresh</span>
            </button>
          </div>

          <div className="ws-list">
            {workspaces.map((ws) => {
              const isActive = ws.id === activeWorkspace.id;
              const info = inspections[ws.path];
              const isEditingVerify = editingVerifyId === ws.id;
              const effectiveVerify =
                ws.verifyCommands.length > 0
                  ? ws.verifyCommands
                  : defaultVerifyCommands;

              return (
                <div
                  key={ws.id}
                  className={`ws-item ${isActive ? "active" : ""}`}
                >
                  <div className="ws-item-top">
                    <button
                      type="button"
                      className="ws-item-select"
                      onClick={() => {
                        onSelectWorkspace(ws.id);
                        if (!inspections[ws.path]) {
                          void refreshActiveInspection(ws.path);
                        }
                        onOpenChange(false);
                      }}
                    >
                      <span className="ws-item-check">
                        {isActive ? (
                          <Check size={13} strokeWidth={2.2} color="var(--accent)" />
                        ) : null}
                      </span>
                      <div className="ws-item-meta">
                        <div className="ws-item-name-row">
                          <span className="ws-item-name">{ws.name}</span>
                          {info?.isGitRepo && info.branch ? (
                            <span className="tag-pill tabular">
                              {info.branch}
                              {info.dirtyCount > 0
                                ? ` · ${info.dirtyCount} dirty`
                                : " · clean"}
                            </span>
                          ) : info && !info.isGitRepo ? (
                            <span className="tag-pill">non-git</span>
                          ) : null}
                        </div>
                        <div className="ws-item-path" title={ws.path}>
                          {ws.path}
                        </div>
                      </div>
                    </button>

                    <div className="ws-item-actions">
                      <button
                        type="button"
                        className={`btn btn-ghost-icon ${isEditingVerify ? "active" : ""}`}
                        title="Configure verify commands for this workspace"
                        aria-label={`Verify commands for ${ws.name}`}
                        onClick={() => {
                          if (isEditingVerify) {
                            setEditingVerifyId(null);
                          } else {
                            setEditingVerifyId(ws.id);
                            setEditingVerifyText(ws.verifyCommands.join("\n"));
                          }
                        }}
                      >
                        <Terminal size={13} strokeWidth={1.6} />
                      </button>

                      {workspaces.length > 1 ? (
                        <button
                          type="button"
                          className="btn btn-ghost-icon"
                          title="Remove workspace"
                          aria-label={`Remove ${ws.name}`}
                          onClick={() => onRemoveWorkspace(ws.id)}
                        >
                          <Trash2 size={13} strokeWidth={1.6} />
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {!isEditingVerify ? (
                    <div className="ws-item-verify-summary">
                      <Terminal size={11} strokeWidth={1.6} />
                      <span>
                        {ws.verifyCommands.length > 0
                          ? ws.verifyCommands.join(" && ")
                          : `Default (${effectiveVerify.join(" && ") || "none"})`}
                      </span>
                    </div>
                  ) : (
                    <div className="ws-verify-editor">
                      <label className="field-label">
                        Verify commands for this workspace (one per line; empty = .env default)
                      </label>
                      <textarea
                        className="field-textarea"
                        style={{ minHeight: 54 }}
                        placeholder={defaultVerifyCommands.join("\n")}
                        value={editingVerifyText}
                        onChange={(e) => setEditingVerifyText(e.target.value)}
                      />
                      <div className="ws-verify-editor-actions">
                        {info && info.suggestedVerifyCommands.length > 0 ? (
                          <button
                            type="button"
                            className="logs-action"
                            onClick={() =>
                              setEditingVerifyText(
                                info.suggestedVerifyCommands.join("\n")
                              )
                            }
                          >
                            Use detected scripts
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="btn btn-coral"
                          style={{ height: 26, marginLeft: "auto" }}
                          onClick={() => {
                            onUpdateWorkspace(ws.id, {
                              verifyCommands: splitVerifyLines(editingVerifyText),
                            });
                            setEditingVerifyId(null);
                          }}
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="popover-divider" />

          <div className="popover-section-head">
            <span className="popover-section-title">Add workspace</span>
          </div>

          <div className="ws-add-form">
            <div className="ws-add-row">
              <input
                type="text"
                className="field-input"
                aria-label="New workspace path"
                style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}
                placeholder="C:\Workspace\Dev\my-repo"
                value={draftPath}
                onChange={(e) => {
                  setDraftPath(e.target.value);
                  setInspectError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleAddWorkspace();
                  }
                }}
              />
              <button
                type="button"
                className="btn"
                data-testid="browse-folder-btn"
                onClick={() => onBrowserOpenChange(true)}
              >
                <FolderOpen size={13} strokeWidth={1.6} />
                <span>Browse</span>
              </button>
              <button
                type="button"
                className="btn"
                disabled={inspectingDraft}
                onClick={() => void handleInspectDraft(draftPath)}
              >
                {inspectingDraft ? (
                  <Loader2 size={13} strokeWidth={1.7} className="spin-slow" />
                ) : (
                  "Check"
                )}
              </button>
            </div>

            {draftInspect ? (
              <div className="ws-inspect-box">
                <div className="ws-inspect-row">
                  <span style={{ color: "var(--text-primary)", fontWeight: 500 }}>
                    {draftInspect.name}
                  </span>
                  {draftInspect.exists && draftInspect.isGitRepo ? (
                    <span className="status-chip done tabular">
                      git · {draftInspect.branch ?? "HEAD"} · {draftInspect.dirtyCount} dirty
                    </span>
                  ) : draftInspect.exists && draftInspect.isDirectory ? (
                    <span className="status-chip">
                      <AlertTriangle size={11} strokeWidth={1.7} />
                      Not a Git repo
                    </span>
                  ) : (
                    <span className="status-chip failed">Invalid path</span>
                  )}
                </div>

                {draftInspect.exists && draftInspect.isDirectory ? (
                  <div className="field-group">
                    <label className="field-label">
                      Custom verify commands (optional, one per line)
                    </label>
                    <textarea
                      className="field-textarea"
                      style={{ minHeight: 48 }}
                      placeholder={
                        draftInspect.suggestedVerifyCommands.length > 0
                          ? draftInspect.suggestedVerifyCommands.join("\n")
                          : defaultVerifyCommands.join("\n")
                      }
                      value={draftVerifyText}
                      onChange={(e) => setDraftVerifyText(e.target.value)}
                    />
                  </div>
                ) : null}
              </div>
            ) : null}

            {inspectError ? <div className="hitl-error">{inspectError}</div> : null}

            <button
              type="button"
              className="btn btn-coral"
              data-testid="add-workspace-submit"
              disabled={inspectingDraft || !cleanPathText(draftPath) || isDraftKnownInvalid}
              onClick={() => void handleAddWorkspace()}
            >
              <Plus size={14} strokeWidth={2} />
              <span>Add and select workspace</span>
            </button>
          </div>
        </div>
      ) : null}

      <FolderBrowserModal
        open={browserOpen}
        initialPath={cleanPathText(draftPath) || activeWorkspace.path}
        onSelect={(selected) => {
          void handleSelectFolderImmediately(selected);
        }}
        onClose={() => onBrowserOpenChange(false)}
      />
    </div>
  );
}
