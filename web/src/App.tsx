import {
  Activity,
  FolderGit2,
  GitBranch,
  HelpCircle,
  History,
  Layers,
  PanelLeft,
  PanelRightOpen,
  Play,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  clearRunLogs,
  createRun,
  fetchHealth,
  fetchRuns,
  resumeRun,
  stopRun,
  subscribeRunEvents,
} from "./api";
import { LogsDrawer } from "./components/LogsDrawer";
import { ChecksView, RunsView } from "./components/RunsAndChecksViews";
import { StudioPanel } from "./components/StudioPanel";
import { WorkflowCanvas } from "./components/WorkflowCanvas";
import type {
  CenterTab,
  CreateRunPayload,
  HealthInfo,
  RunSnapshot,
  StudioTab,
} from "./types";

export function App() {
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [runs, setRuns] = useState<RunSnapshot[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [centerTab, setCenterTab] = useState<CenterTab>("editor");
  const [studioTab, setStudioTab] = useState<StudioTab>("run");
  const [studioCollapsed, setStudioCollapsed] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [logsExpanded, setLogsExpanded] = useState(false);
  const [logsPinned, setLogsPinned] = useState(false);

  const [draftConfig, setDraftConfig] = useState<CreateRunPayload>({
    task: "Add null-safe payload validation and unit tests in src/example.ts",
    repoPath: "",
    dryRun: true,
    dryRunScenario: "revise",
    autoApprovePlan: false,
    maxIterations: 3,
    stepDelayMs: 360,
  });

  const activeRun =
    runs.find((r) => r.threadId === activeThreadId) ?? runs[0] ?? null;

  const upsertRun = useCallback((snapshot: RunSnapshot) => {
    setRuns((prev) => {
      const exists = prev.some((r) => r.threadId === snapshot.threadId);
      if (exists) {
        return prev.map((r) =>
          r.threadId === snapshot.threadId ? snapshot : r
        );
      }
      return [snapshot, ...prev];
    });
  }, []);

  useEffect(() => {
    void fetchHealth()
      .then((info) => {
        setHealth(info);
        setDraftConfig((prev) => ({
          ...prev,
          repoPath: prev.repoPath || info.defaults.repoPath,
          maxIterations: info.defaults.maxIterations || prev.maxIterations,
        }));
      })
      .catch(() => {});

    void fetchRuns()
      .then((existing) => {
        setRuns(existing);
        if (existing[0]) {
          setActiveThreadId(existing[0].threadId);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!activeThreadId) return;
    const unsubscribe = subscribeRunEvents(activeThreadId, (snapshot) => {
      upsertRun(snapshot);
      if (snapshot.runStatus === "paused") {
        setStudioCollapsed(false);
        setStudioTab("run");
      }
    });
    return unsubscribe;
  }, [activeThreadId, upsertRun]);

  const handleLaunchRun = useCallback(async () => {
    const { threadId, run } = await createRun(draftConfig);
    upsertRun(run);
    setActiveThreadId(threadId);
    setCenterTab("editor");
    setStudioTab("run");
    setStudioCollapsed(false);
  }, [draftConfig, upsertRun]);

  const handleResumeRun = useCallback(
    async (payload: Record<string, unknown>) => {
      if (!activeRun) return;
      await resumeRun(activeRun.threadId, payload);
    },
    [activeRun]
  );

  const handleStopRun = useCallback(async () => {
    if (!activeRun) return;
    await stopRun(activeRun.threadId);
  }, [activeRun]);

  const handleClearLogs = useCallback(async () => {
    if (!activeRun) return;
    await clearRunLogs(activeRun.threadId);
  }, [activeRun]);

  const handleSelectNode = useCallback((nodeId: string) => {
    setSelectedNodeId(nodeId);
    setStudioCollapsed(false);
    setStudioTab("inspect");
  }, []);

  const hasPausedHitl = activeRun?.runStatus === "paused";
  const effectiveLogsExpanded = logsExpanded || logsPinned;

  return (
    <div
      className={`lunation-shell ${studioCollapsed ? "studio-collapsed" : ""}`}
    >
      {/* Zone 1: Far-left Vertical Icon Rail (~48px) */}
      <nav className="icon-rail" aria-label="Primary workspace navigation">
        <div className="rail-group">
          <button
            type="button"
            className="rail-btn"
            title="New run"
            aria-label="New run"
            onClick={() => {
              setStudioCollapsed(false);
              setStudioTab("run");
            }}
          >
            <Plus size={17} strokeWidth={1.6} />
          </button>
          <button
            type="button"
            className={`rail-btn ${centerTab === "runs" ? "active" : ""}`}
            title="Search runs"
            aria-label="Search runs"
            onClick={() => setCenterTab("runs")}
          >
            <Search size={16} strokeWidth={1.6} />
          </button>
          <button
            type="button"
            className="rail-btn"
            title="Toggle studio panel"
            aria-label="Toggle studio panel"
            onClick={() => setStudioCollapsed((v) => !v)}
          >
            <PanelLeft size={16} strokeWidth={1.6} />
          </button>

          <div className="rail-divider" />

          <button
            type="button"
            className={`rail-btn ${centerTab === "editor" ? "active" : ""}`}
            title="Node editor"
            aria-label="Node editor"
            onClick={() => setCenterTab("editor")}
          >
            <GitBranch size={16} strokeWidth={1.6} />
          </button>
          <button
            type="button"
            className={`rail-btn ${centerTab === "checks" ? "active" : ""}`}
            title="Checks & diff guardrails"
            aria-label="Checks & diff guardrails"
            onClick={() => setCenterTab("checks")}
          >
            <ShieldCheck size={16} strokeWidth={1.6} />
            {activeRun?.state.verifyResult &&
            !activeRun.state.verifyResult.passed ? (
              <span className="rail-dot" />
            ) : null}
          </button>
          <button
            type="button"
            className={`rail-btn ${effectiveLogsExpanded ? "active" : ""}`}
            title="Toggle logs drawer"
            aria-label="Toggle logs drawer"
            onClick={() => setLogsExpanded((v) => !v)}
          >
            <Terminal size={16} strokeWidth={1.6} />
          </button>
        </div>

        <div className="rail-group">
          <button
            type="button"
            className="rail-btn"
            title="State topology"
            aria-label="State topology"
            onClick={() => {
              setCenterTab("editor");
              setStudioTab("inspect");
              setStudioCollapsed(false);
            }}
          >
            <Layers size={16} strokeWidth={1.6} />
          </button>
          <button
            type="button"
            className="rail-btn"
            title="Super-step telemetry"
            aria-label="Super-step telemetry"
            onClick={() => setCenterTab("runs")}
          >
            <Activity size={16} strokeWidth={1.6} />
          </button>
          <button
            type="button"
            className="rail-btn"
            title={
              hasPausedHitl
                ? "Action required: workflow paused at interrupt()"
                : "Workflow guardrails info"
            }
            aria-label="Workflow status"
            onClick={() => {
              setStudioCollapsed(false);
              setStudioTab("run");
            }}
          >
            <HelpCircle size={16} strokeWidth={1.6} />
            {hasPausedHitl ? <span className="rail-dot" /> : null}
          </button>
          <button
            type="button"
            className="rail-btn"
            title="Execution mode settings"
            aria-label="Execution mode settings"
            onClick={() => {
              setStudioCollapsed(false);
              setStudioTab("run");
            }}
          >
            <Settings size={16} strokeWidth={1.6} />
          </button>
        </div>
      </nav>

      {/* Zone 2 + 3: Top Navbar + Center Canvas/Tabs + Bottom Logs Bar */}
      <main className="workspace-column">
        <header className="editor-navbar">
          <div className="nav-left">
            <div className="nav-breadcrumb">
              <span className="nav-owner">
                <FolderGit2 size={15} strokeWidth={1.6} />
                <span>Workspace</span>
              </span>
              <span className="nav-slash">/</span>
              <span className="nav-title">AGY · Codex Flow</span>
            </div>

            <div className="nav-tags">
              <span className={`tag-pill ${draftConfig.dryRun ? "" : "coral"}`}>
                {draftConfig.dryRun
                  ? `dry-run · ${draftConfig.dryRunScenario}`
                  : "real-cli"}
              </span>
              <span className="tag-pill">
                {health?.defaults.codexSandbox ?? "workspace-write"}
              </span>
              <span className="tag-pill tabular">
                max {activeRun?.state.maxIterations ?? draftConfig.maxIterations}
              </span>
            </div>
          </div>

          <div className="nav-right">
            <button
              type="button"
              className="btn"
              onClick={() =>
                setDraftConfig((prev) => ({ ...prev, dryRun: !prev.dryRun }))
              }
            >
              {draftConfig.dryRun ? "Switch to CLI" : "Switch to Dry-run"}
            </button>

            <button
              type="button"
              className="btn btn-coral"
              disabled={activeRun?.runStatus === "running"}
              onClick={() => void handleLaunchRun()}
            >
              <Play size={13} strokeWidth={2.2} />
              <span>Run flow</span>
            </button>

            <button
              type="button"
              className="btn btn-ghost-icon"
              title="Run history"
              aria-label="Run history"
              onClick={() => setCenterTab("runs")}
            >
              <History size={15} strokeWidth={1.6} />
            </button>

            <div className="split-counter tabular" title="Current iteration count">
              <span className="split-counter-label">Iter</span>
              <span className="split-counter-val">
                {activeRun?.state.iteration ?? 0}/
                {activeRun?.state.maxIterations ?? draftConfig.maxIterations}
              </span>
            </div>

            {studioCollapsed ? (
              <button
                type="button"
                className="btn btn-ghost-icon"
                title="Open Workflow Studio"
                aria-label="Open Workflow Studio"
                onClick={() => setStudioCollapsed(false)}
              >
                <PanelRightOpen size={15} strokeWidth={1.6} />
              </button>
            ) : null}
          </div>
        </header>

        <div className="center-stage">
          {/* Floating Top-Center Tab Capsule (Editor | Runs | Checks) */}
          <div className="floating-tabs" role="tablist" aria-label="Workspace views">
            <button
              type="button"
              role="tab"
              aria-selected={centerTab === "editor"}
              className={`floating-tab-btn ${centerTab === "editor" ? "active" : ""}`}
              onClick={() => setCenterTab("editor")}
            >
              Editor
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={centerTab === "runs"}
              className={`floating-tab-btn ${centerTab === "runs" ? "active" : ""}`}
              onClick={() => setCenterTab("runs")}
            >
              <span>Runs</span>
              {runs.length > 0 ? (
                <span className="tab-count tabular">{runs.length}</span>
              ) : null}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={centerTab === "checks"}
              className={`floating-tab-btn ${centerTab === "checks" ? "active" : ""}`}
              onClick={() => setCenterTab("checks")}
            >
              Checks
            </button>
          </div>

          {centerTab === "editor" ? (
            <WorkflowCanvas
              run={activeRun}
              selectedNodeId={selectedNodeId}
              dryRun={draftConfig.dryRun}
              onSelectNode={handleSelectNode}
              onStopRun={() => void handleStopRun()}
              onFocusHitl={() => {
                setStudioCollapsed(false);
                setStudioTab("run");
              }}
            />
          ) : null}

          {centerTab === "runs" ? (
            <RunsView
              runs={runs}
              activeRun={activeRun}
              onSelectRun={(threadId) => {
                setActiveThreadId(threadId);
                setCenterTab("editor");
              }}
            />
          ) : null}

          {centerTab === "checks" ? <ChecksView run={activeRun} /> : null}
        </div>

        <LogsDrawer
          logs={activeRun?.logs ?? []}
          expanded={effectiveLogsExpanded}
          pinned={logsPinned}
          onToggleExpand={() => {
            if (logsPinned) {
              setLogsPinned(false);
              setLogsExpanded(false);
            } else {
              setLogsExpanded((v) => !v);
            }
          }}
          onTogglePin={() => {
            setLogsPinned((prev) => {
              const next = !prev;
              if (next) setLogsExpanded(true);
              return next;
            });
          }}
          onClear={() => void handleClearLogs()}
        />
      </main>

      {/* Zone 4: Right Docked Workflow Studio Panel */}
      {!studioCollapsed ? (
        <StudioPanel
          health={health}
          run={activeRun}
          studioTab={studioTab}
          selectedNodeId={selectedNodeId}
          draftConfig={draftConfig}
          onChangeStudioTab={setStudioTab}
          onChangeDraft={(patch) =>
            setDraftConfig((prev) => ({ ...prev, ...patch }))
          }
          onLaunchRun={handleLaunchRun}
          onResumeRun={handleResumeRun}
          onCollapse={() => setStudioCollapsed(true)}
        />
      ) : null}
    </div>
  );
}
