import {
  Activity,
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
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  clearRunLogs,
  createRun,
  fetchHealth,
  fetchModelCatalog,
  fetchRuns,
  resumeRun,
  stopRun,
  subscribeRunEvents,
} from "./api";
import {
  AgentConfigModal,
  EMPTY_AGENT_CONFIGS,
  EMPTY_RUNTIME_SETTINGS,
  sanitizeAgySetting,
} from "./components/AgentConfigControls";
import { LogsDrawer } from "./components/LogsDrawer";
import { ChecksView, RunsView } from "./components/RunsAndChecksViews";
import { StudioPanel } from "./components/StudioPanel";
import { WorkflowCanvas } from "./components/WorkflowCanvas";
import { WorkspaceSwitcher } from "./components/WorkspaceSwitcher";
import type {
  AgentConfigsDraft,
  AgentKey,
  AgentSettingDraft,
  CenterTab,
  CreateRunPayload,
  HealthInfo,
  ModelCatalog,
  RunSnapshot,
  RuntimeSettingsDraft,
  SavedWorkspace,
  StudioTab,
  WorkspaceInspection,
} from "./types";

const WORKSPACES_STORAGE_KEY = "agy-codex:workspaces:v1";
const ACTIVE_WORKSPACE_KEY = "agy-codex:active-workspace:v1";
const AGENT_CONFIGS_STORAGE_KEY = "agy-codex:agent-configs:v1";
const RUNTIME_SETTINGS_STORAGE_KEY = "agy-codex:runtime-settings:v1";

function loadStoredRuntimeSettings(): RuntimeSettingsDraft {
  try {
    const raw = localStorage.getItem(RUNTIME_SETTINGS_STORAGE_KEY);
    if (!raw) return EMPTY_RUNTIME_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<RuntimeSettingsDraft>;
    const sandbox = parsed.codexSandbox;
    const validSandbox =
      sandbox === "read-only" ||
      sandbox === "workspace-write" ||
      sandbox === "danger-full-access"
        ? sandbox
        : "";
    const timeout = parsed.agentTimeoutMs;
    const validTimeout =
      typeof timeout === "number" &&
      Number.isInteger(timeout) &&
      timeout >= 10_000 &&
      timeout <= 1_800_000
        ? timeout
        : "";
    return {
      codexSandbox: validSandbox,
      agentTimeoutMs: validTimeout,
    };
  } catch {
    return EMPTY_RUNTIME_SETTINGS;
  }
}

function loadStoredWorkspaces(): SavedWorkspace[] {
  try {
    const raw = localStorage.getItem(WORKSPACES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SavedWorkspace =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as SavedWorkspace).id === "string" &&
        typeof (item as SavedWorkspace).path === "string"
    );
  } catch {
    return [];
  }
}

function loadStoredAgentConfigs(): AgentConfigsDraft {
  try {
    const raw = localStorage.getItem(AGENT_CONFIGS_STORAGE_KEY);
    if (!raw) return EMPTY_AGENT_CONFIGS;
    const parsed = JSON.parse(raw) as Partial<AgentConfigsDraft>;
    return {
      agyPlanner: sanitizeAgySetting({
        model: parsed.agyPlanner?.model ?? "",
        effort: parsed.agyPlanner?.effort ?? "",
      }),
      codexWorker: {
        model: parsed.codexWorker?.model ?? "",
        effort: parsed.codexWorker?.effort ?? "",
      },
      agyReviewer: sanitizeAgySetting({
        model: parsed.agyReviewer?.model ?? "",
        effort: parsed.agyReviewer?.effort ?? "",
      }),
    };
  } catch {
    return EMPTY_AGENT_CONFIGS;
  }
}

function buildRunAgentConfigsPayload(
  draft: AgentConfigsDraft
): CreateRunPayload["agentConfigs"] {
  const payload: NonNullable<CreateRunPayload["agentConfigs"]> = {};
  for (const key of ["agyPlanner", "codexWorker", "agyReviewer"] as const) {
    const item = draft[key];
    const model = item.model.trim();
    const effort = item.effort;
    if (model || effort) {
      payload[key] = {
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
      };
    }
  }
  return Object.keys(payload).length > 0 ? payload : undefined;
}

export function App() {
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [modelCatalog, setModelCatalog] = useState<ModelCatalog | null>(null);
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [runs, setRuns] = useState<RunSnapshot[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [centerTab, setCenterTab] = useState<CenterTab>("editor");
  const [studioTab, setStudioTab] = useState<StudioTab>("run");
  const [studioCollapsed, setStudioCollapsed] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [logsExpanded, setLogsExpanded] = useState(false);
  const [logsPinned, setLogsPinned] = useState(false);
  const [agentModalOpen, setAgentModalOpen] = useState(false);
  const [wsMenuOpen, setWsMenuOpen] = useState(false);
  const [wsBrowserOpen, setWsBrowserOpen] = useState(false);

  const [workspaces, setWorkspaces] = useState<SavedWorkspace[]>(() =>
    loadStoredWorkspaces()
  );
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>(() => {
    try {
      return localStorage.getItem(ACTIVE_WORKSPACE_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const [workspaceInspections, setWorkspaceInspections] = useState<
    Record<string, WorkspaceInspection>
  >({});
  const [agentConfigs, setAgentConfigs] = useState<AgentConfigsDraft>(() =>
    loadStoredAgentConfigs()
  );
  const [runtimeSettings, setRuntimeSettings] = useState<RuntimeSettingsDraft>(
    () => loadStoredRuntimeSettings()
  );

  const [draftConfig, setDraftConfig] = useState<CreateRunPayload>({
    task: "Add null-safe payload validation and unit tests in src/example.ts",
    repoPath: "",
    dryRun: true,
    dryRunScenario: "revise",
    autoApprovePlan: false,
    maxIterations: 3,
    stepDelayMs: 360,
  });

  const activeWorkspace: SavedWorkspace = useMemo(() => {
    const found = workspaces.find((ws) => ws.id === activeWorkspaceId);
    if (found) return found;
    if (workspaces[0]) return workspaces[0];
    const fallbackPath = health?.defaults.repoPath ?? "";
    const fallbackName =
      fallbackPath.split(/[\\/]/).filter(Boolean).pop() ?? "Workspace";
    return {
      id: "default-workspace",
      name: fallbackName,
      path: fallbackPath,
      verifyCommands: [],
    };
  }, [workspaces, activeWorkspaceId, health]);

  useEffect(() => {
    try {
      if (workspaces.length > 0) {
        localStorage.setItem(WORKSPACES_STORAGE_KEY, JSON.stringify(workspaces));
      }
      if (activeWorkspace.id) {
        localStorage.setItem(ACTIVE_WORKSPACE_KEY, activeWorkspace.id);
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [workspaces, activeWorkspace.id]);

  useEffect(() => {
    try {
      localStorage.setItem(
        AGENT_CONFIGS_STORAGE_KEY,
        JSON.stringify(agentConfigs)
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [agentConfigs]);

  useEffect(() => {
    try {
      localStorage.setItem(
        RUNTIME_SETTINGS_STORAGE_KEY,
        JSON.stringify(runtimeSettings)
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [runtimeSettings]);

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

  const loadModels = useCallback(async (forceRefresh = false) => {
    setRefreshingModels(true);
    try {
      const catalog = await fetchModelCatalog(forceRefresh);
      setModelCatalog(catalog);
    } catch {
      // Ignore transient model discovery errors
    } finally {
      setRefreshingModels(false);
    }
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
        setWorkspaces((prev) => {
          if (prev.length > 0) return prev;
          const defaultPath = info.defaults.repoPath;
          const defaultName =
            defaultPath.split(/[\\/]/).filter(Boolean).pop() ?? "Workspace";
          const seeded: SavedWorkspace = {
            id: "ws-default",
            name: defaultName,
            path: defaultPath,
            verifyCommands: [],
          };
          setActiveWorkspaceId(seeded.id);
          return [seeded];
        });
      })
      .catch(() => {});

    void loadModels(false);

    void fetchRuns()
      .then((existing) => {
        setRuns(existing);
        if (existing[0]) {
          setActiveThreadId(existing[0].threadId);
        }
      })
      .catch(() => {});
  }, [loadModels]);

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
    const payload: CreateRunPayload = {
      ...draftConfig,
      repoPath: activeWorkspace.path || draftConfig.repoPath || undefined,
      codexSandbox: runtimeSettings.codexSandbox || undefined,
      agentTimeoutMs:
        runtimeSettings.agentTimeoutMs !== ""
          ? runtimeSettings.agentTimeoutMs
          : undefined,
      verifyCommands:
        activeWorkspace.verifyCommands.length > 0
          ? activeWorkspace.verifyCommands
          : undefined,
      agentConfigs: buildRunAgentConfigsPayload(agentConfigs),
    };
    const { threadId, run } = await createRun(payload);
    upsertRun(run);
    setActiveThreadId(threadId);
    setCenterTab("editor");
    setStudioTab("run");
    setStudioCollapsed(false);
  }, [draftConfig, activeWorkspace, agentConfigs, runtimeSettings, upsertRun]);

  const handleChangeAgentConfig = useCallback(
    (key: AgentKey, patch: Partial<AgentSettingDraft>) => {
      setAgentConfigs((prev) => ({
        ...prev,
        [key]: { ...prev[key], ...patch },
      }));
    },
    []
  );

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
            className={`rail-btn ${agentModalOpen ? "active" : ""}`}
            title="Agent models & effort settings"
            aria-label="Agent models and effort settings"
            onClick={() => setAgentModalOpen(true)}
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
              <WorkspaceSwitcher
                open={wsMenuOpen}
                browserOpen={wsBrowserOpen}
                workspaces={workspaces}
                activeWorkspace={activeWorkspace}
                defaultVerifyCommands={health?.defaults.verifyCommands ?? []}
                inspections={workspaceInspections}
                onOpenChange={setWsMenuOpen}
                onBrowserOpenChange={setWsBrowserOpen}
                onSelectWorkspace={(id) => {
                  setActiveWorkspaceId(id);
                  const picked = workspaces.find((ws) => ws.id === id);
                  if (picked) {
                    setDraftConfig((prev) => ({ ...prev, repoPath: picked.path }));
                  }
                }}
                onAddWorkspace={(ws) => {
                  setWorkspaces((prev) => [...prev, ws]);
                  setActiveWorkspaceId(ws.id);
                  setDraftConfig((prev) => ({ ...prev, repoPath: ws.path }));
                }}
                onUpdateWorkspace={(id, patch) => {
                  setWorkspaces((prev) =>
                    prev.map((ws) => (ws.id === id ? { ...ws, ...patch } : ws))
                  );
                }}
                onRemoveWorkspace={(id) => {
                  setWorkspaces((prev) => {
                    const next = prev.filter((ws) => ws.id !== id);
                    if (activeWorkspaceId === id && next[0]) {
                      setActiveWorkspaceId(next[0].id);
                      setDraftConfig((d) => ({ ...d, repoPath: next[0]!.path }));
                    }
                    return next;
                  });
                }}
                onInspectionLoaded={(pathKey, info) => {
                  setWorkspaceInspections((prev) => ({
                    ...prev,
                    [pathKey]: info,
                  }));
                }}
              />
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
                {runtimeSettings.codexSandbox ||
                  health?.defaults.codexSandbox ||
                  "workspace-write"}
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
              agentConfigs={agentConfigs}
              modelCatalog={modelCatalog}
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
          activeWorkspace={activeWorkspace}
          activeInspection={workspaceInspections[activeWorkspace.path] ?? null}
          modelCatalog={modelCatalog}
          agentConfigs={agentConfigs}
          runtimeSettings={runtimeSettings}
          refreshingModels={refreshingModels}
          onChangeStudioTab={setStudioTab}
          onChangeDraft={(patch) =>
            setDraftConfig((prev) => ({ ...prev, ...patch }))
          }
          onChangeAgentConfig={handleChangeAgentConfig}
          onRefreshModels={() => void loadModels(true)}
          onOpenAgentModal={() => setAgentModalOpen(true)}
          onOpenWorkspaceMenu={() => setWsMenuOpen(true)}
          onOpenFolderBrowser={() => setWsBrowserOpen(true)}
          onLaunchRun={handleLaunchRun}
          onResumeRun={handleResumeRun}
          onCollapse={() => setStudioCollapsed(true)}
        />
      ) : null}

      <AgentConfigModal
        open={agentModalOpen}
        configs={agentConfigs}
        runtime={runtimeSettings}
        health={health}
        catalog={modelCatalog}
        refreshing={refreshingModels}
        onChangeAgent={handleChangeAgentConfig}
        onChangeRuntime={(patch) =>
          setRuntimeSettings((prev) => ({ ...prev, ...patch }))
        }
        onResetAll={() => {
          setAgentConfigs(EMPTY_AGENT_CONFIGS);
          setRuntimeSettings(EMPTY_RUNTIME_SETTINGS);
        }}
        onRefreshModels={() => void loadModels(true)}
        onClose={() => setAgentModalOpen(false)}
      />
    </div>
  );
}
