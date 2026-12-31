import {
  GitBranch,
  PanelLeft,
  PanelRightOpen,
  PanelRightClose,
  Plus,

  Settings,

} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  clearRunLogs,
  createRun,
  fetchHealth,
  fetchModelCatalog,
  fetchRuns,deleteHistory,
  fetchRun,ApiRequestError,
  resumeQueue,
  subscribeQueues,
  resumeRun,
  parkRun,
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
import {EpicView} from "./components/EpicView";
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
  TaskTier,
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

function loadStoredAgentConfigs(key: string): AgentConfigsDraft {
  try {
    const raw = localStorage.getItem(key);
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
  const [notice, setNotice] = useState("");
  const [historyOffset,setHistoryOffset]=useState(50);
  const [hasMore,setHasMore]=useState(false);
  const [runs, setRuns] = useState<RunSnapshot[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>();
  const [centerTab, setCenterTab] = useState<CenterTab>("editor");
  const [studioTab, setStudioTab] = useState<StudioTab>("run");
  const [composer, setComposer] = useState<HTMLDivElement | null>(null);
  const [details, setDetails] = useState(false);
  const [sidebar, setSidebar] = useState(true);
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
  const agentConfigKey = useRef<string | null>(null);
  const [agentConfigs, setAgentConfigs] = useState<AgentConfigsDraft>(EMPTY_AGENT_CONFIGS);
  const [runtimeSettings, setRuntimeSettings] = useState<RuntimeSettingsDraft>(
    () => loadStoredRuntimeSettings()
  );

  const [draftConfig, setDraftConfig] = useState<CreateRunPayload>({
    task: "",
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
      if (agentConfigKey.current) {
        localStorage.setItem(agentConfigKey.current, JSON.stringify(agentConfigs));
      }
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
    runs.find((r) => r.threadId === activeThreadId) ?? null;

  const upsertRun = useCallback((snapshot: RunSnapshot) => {
    setRuns((prev) => {
      const exists = prev.some((r) => r.threadId === snapshot.threadId);
      if (exists) {
        return prev.map((r) =>
          r.threadId === snapshot.threadId && r.updatedAt <= snapshot.updatedAt ? snapshot : r
        );
      }
      return [snapshot, ...prev];
    });
  }, []);

  const loadModels = useCallback(async (forceRefresh = false) => {
    setRefreshingModels(true);
    try {
      const catalog = await fetchModelCatalog(forceRefresh);
      const worker = catalog.workerRuntime ?? "codex";
      const reviewer = catalog.reviewerRuntime ?? "agy";
      const key = worker === "codex" && reviewer === "agy"
        ? AGENT_CONFIGS_STORAGE_KEY
        : `${AGENT_CONFIGS_STORAGE_KEY}:${worker}:${reviewer}`;
      if (agentConfigKey.current !== key) {
        agentConfigKey.current = key;
        setAgentConfigs(loadStoredAgentConfigs(key));
      }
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
        if (!info.queues) {
          setNotice("The current API predates queues. Finish active tasks before restarting the server.");
          void fetchRuns().then(existing => existing.reverse().forEach(upsertRun));
        }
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

  }, [loadModels, upsertRun]);

  useEffect(() => {
    let first = true;
    const known = new Set<string>();
    const refresh = async () => {
      try {
        const existing = await fetchRuns();
        if(first)setHasMore(existing.length===50);
        if(existing.length>=50){
          const active=await fetchRuns("?active=1");
          const ids=new Set(existing.map(item=>item.threadId));
          existing.push(...active.filter(item=>!ids.has(item.threadId)));
        }
        existing.reverse().forEach(item => { known.add(item.threadId); upsertRun(item); });
        if (first && existing.length) setActiveThreadId(id => id === undefined ? existing.at(-1)!.threadId : id);
        first = false;
      } catch (err) { setNotice(String(err)); }
    };
    return subscribeQueues(change => {
      if (!known.has(change.threadId)) {
        known.add(change.threadId);
        void fetchRun(change.threadId).then(upsertRun).catch(err => setNotice(String(err)));
      }
      setRuns(prev => prev.map(run => run.threadId === change.threadId && run.updatedAt <= change.updatedAt
        ? {...run, ...change} : run));
    }, refresh);
  }, [upsertRun]);

  useEffect(() => {
    if (!activeThreadId) return;
    let paused = false;
    const unsubscribe = subscribeRunEvents(activeThreadId, (snapshot) => {
      upsertRun(snapshot);
      if (!paused && snapshot.runStatus === "paused") {
        setStudioCollapsed(false);
        setStudioTab("run");
      }
      paused = snapshot.runStatus === "paused";
    });
    return unsubscribe;
  }, [activeThreadId, upsertRun]);

  const selectRun = useCallback((threadId: string | null) => {
    setActiveThreadId(threadId);
    setDetails(false);
    setSelectedNodeId(null);
    setStudioTab("run");
    setCenterTab("editor");
    setStudioCollapsed(false);
  }, []);

  const handleLaunchRun = useCallback(async () => {
    if (!health?.queues) throw new Error("Connect to the updated Studio server before launching a new task.");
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
    if(health.isolated && !payload.dryRun){
      if(!window.confirm("Create a separate Git worktree from HEAD? Uncommitted changes will be excluded. Source workspace: "+payload.repoPath))throw Error("Worktree creation cancelled.");
      payload.allowDirtyBase=true;
    }
    const { threadId, run } = await createRun(payload);
    upsertRun(run);
    selectRun(threadId);
    setDraftConfig(prev => prev.task === payload.task ? { ...prev, task: "" } : prev);
  }, [health, draftConfig, activeWorkspace, agentConfigs, runtimeSettings, upsertRun, selectRun]);

  const handleChangeAgentConfig = useCallback(
    (key: AgentKey, patch: Partial<AgentSettingDraft>) => {
      setAgentConfigs((prev) => ({
        ...prev,
        [key]: { ...prev[key], ...patch },
      }));
    },
    []
  );

  const handleApplyTier = useCallback(
    (tier: TaskTier) => {
      const preset = modelCatalog?.tiers?.[tier];
      if (!preset) return;
      setAgentConfigs((prev) => ({
        agyPlanner: sanitizeAgySetting({
          model: preset.agyPlanner?.model ?? prev.agyPlanner.model,
          effort: preset.agyPlanner?.effort ?? prev.agyPlanner.effort,
        }),
        codexWorker: {
          model: preset.codexWorker?.model ?? prev.codexWorker.model,
          effort: preset.codexWorker?.effort ?? prev.codexWorker.effort,
        },
        agyReviewer: sanitizeAgySetting({
          model: preset.agyReviewer?.model ?? prev.agyReviewer.model,
          effort: preset.agyReviewer?.effort ?? prev.agyReviewer.effort,
        }),
      }));
    },
    [modelCatalog]
  );

  const handleResumeRun = useCallback(
    async (payload: Record<string, unknown>) => {
      if (!activeRun) return;
      try{await resumeRun(activeRun.threadId, payload);}
      catch(error){
        if(error instanceof ApiRequestError && error.status===409){
          upsertRun(await fetchRun(activeRun.threadId));
          setNotice("This decision changed. Check the latest run before submitting again.");
        }
        throw error;
      }
      setDetails(false);
    },
    [activeRun,upsertRun]
  );

  const handleParkRun = useCallback(async () => {
    if (!activeRun) return;
    const { snapshot } = await parkRun(activeRun.threadId);
    upsertRun(snapshot);
  }, [activeRun, upsertRun]);

  const handleStopRun = useCallback(async () => {
    if (!activeRun) return;
    try { await stopRun(activeRun.threadId); } catch (err) { setNotice(String(err)); }
  }, [activeRun]);

  const handleClearLogs = useCallback(async () => {
    if (!activeRun) return;
    try { await clearRunLogs(activeRun.threadId); } catch (err) { setNotice(String(err)); }
  }, [activeRun]);

  const handleSelectNode = useCallback((nodeId: string) => {
    setSelectedNodeId(nodeId);
    setStudioCollapsed(false);
    setStudioTab("inspect");
  }, []);

  const mode = activeRun ?? draftConfig;
  const groups = new Map<string, RunSnapshot[]>();
  for (const run of runs) {
    const group = run.queueId ?? run.repoPath;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(run);
  }
  const effectiveLogsExpanded = logsExpanded || logsPinned;

  return (
    <div
      className={`lunation-shell ${studioCollapsed ? "studio-collapsed" : ""} ${details ? "expanded" : ""} ${sidebar ? "" : "compact"}`}
    >
      <nav className="task-rail" aria-label="Task navigation">
        <div className="rail-head">
          {sidebar && <strong><GitBranch size={17} /> Flow Studio</strong>}
          <button className="rail-btn" aria-label="Toggle sidebar" aria-expanded={sidebar} onClick={() => setSidebar(!sidebar)}><PanelLeft size={17}/></button>
        </div>
        <button className="btn btn-coral" aria-label="New task" onClick={() => selectRun(null)}><Plus size={16}/>{sidebar && "New task"}</button>
        {sidebar && <div className="task-list">
          {!runs.length && <p>Your tasks will appear here.</p>}
          {Array.from(groups, ([queueId, items]) => {
            const path = items[0]!.repoPath;
            const blocker = items.find(item => item.queuePaused);
            const waiting = items.filter(item => item.runStatus === "queued").reverse();
            const others = items.filter(item => item.runStatus !== "queued");
            return <section key={queueId}>
            <h3 title={path}>{path.split(/[\\/]/).pop() || path}</h3>
            {blocker && <div className="queue-warning">
              <strong>Queue paused</strong>
              <button className="btn" onClick={() => selectRun(blocker.threadId)}>View cause</button>
              <button className="btn" onClick={() => void resumeQueue(queueId).catch(err => setNotice(String(err)))}>Resume queue</button>
            </div>}
            {[...others.filter(r => !["done","failed","stopped"].includes(r.runStatus)), ...waiting,
              ...others.filter(r => ["done","failed","stopped"].includes(r.runStatus))].map(item => <button key={item.threadId} className="task-row" title={item.task}
              aria-current={item.threadId === activeThreadId} onClick={() => selectRun(item.threadId)}>
              <span>{item.task}</span><small className={`status-chip ${item.runStatus}`}>{item.runStatus}{item.runStatus === "queued" && " · " + (waiting.indexOf(item) + 1)}</small>
            </button>)}
          </section>; })}
        </div>}
        <button className="btn settings-btn" aria-label="Agent models and effort settings" onClick={() => setAgentModalOpen(true)}>
          <Settings size={16}/>{sidebar && "Models & settings"}
        </button>
      </nav>
      <main className="workspace-column">
        <header className="editor-navbar">
          <div className="nav-left">
            <div className="nav-breadcrumb">
              {activeRun ? <strong className="nav-owner" title={activeRun.repoPath}>{activeRun.repoPath.split(/[\\/]/).pop()}</strong> : <WorkspaceSwitcher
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
              />}
            </div>
          </div>
          <div className="nav-right">
            <span className={`tag-pill ${mode.dryRun ? "" : "coral"}`}>{mode.dryRun ? "Dry-run" : "Real CLI"}</span>
            <div className="split-counter tabular" title="Current iteration count">
              <span className="split-counter-label">Iter</span>
              <span className="split-counter-val">
                {activeRun?.state.iteration ?? 0}/
                {activeRun?.state.maxIterations ?? draftConfig.maxIterations}
              </span>
            </div>

            {!studioCollapsed && <button className="btn btn-ghost-icon" aria-label="Hide execution" onClick={() => { setDetails(false); setStudioCollapsed(true); }}><PanelRightClose size={15}/></button>}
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

        {notice && <button className="hitl-error" role="alert" onClick={() => setNotice("")}>{notice} ×</button>}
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
              Workflow
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={centerTab === "runs"}
              className={`floating-tab-btn ${centerTab === "runs" ? "active" : ""}`}
              onClick={() => { setDetails(false); setCenterTab("runs"); }}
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
              onClick={() => { setDetails(false); setCenterTab("checks"); }}
            >
              Checks
            </button>
            {health?.epics && <button role="tab" className={"floating-tab-btn "+(centerTab==="epics"?"active":"")} aria-selected={centerTab==="epics"} onClick={()=>setCenterTab("epics")}>Epics</button>}
          </div>

          {centerTab === "editor" ? (
            <WorkflowCanvas
              run={activeRun}
              selectedNodeId={selectedNodeId}
              focusNode={details ? (studioTab === "inspect" ? selectedNodeId :
                activeRun?.pendingInterrupt?.type==="clarification"?"agy_planner":
                activeRun?.pendingInterrupt?.type==="ci"?"verify_node":activeRun?.activeNode) ?? "agy_planner" : null}
              dryRun={mode.dryRun}
              agentConfigs={agentConfigs}
              modelCatalog={modelCatalog}
              onSelectNode={handleSelectNode}
              onFocusHitl={studioCollapsed ? () => {
                setStudioCollapsed(false);
                setStudioTab("run");
              } : undefined}
            />
          ) : null}

          {centerTab === "runs" ? (
            <RunsView
              older={hasMore?async()=>{
                try{
                  const page=await fetchRuns("?offset="+historyOffset);
                  setRuns(prev=>[...prev,...page.filter(x=>!prev.some(y=>y.threadId===x.threadId))]);
                  setHistoryOffset(historyOffset+page.length);
                  setHasMore(page.length===50);
                }catch(error){setNotice(String(error));}
              }:undefined}
              remove={activeRun&&health?.retentionDays&&!activeRun.epic&&!activeRun.queuePaused&&(!activeRun.worktree||activeRun.worktree.removed)&&["done","failed","stopped"].includes(activeRun.runStatus)&&Date.parse(activeRun.updatedAt)<=Date.now()-health.retentionDays*86400000?
              async()=>{
                const id=activeRun.threadId;
                if(!window.confirm("Permanently delete history and checkpoints for "+id+"?"))return;
                try{await deleteHistory(id);selectRun(null);setRuns(prev=>prev.filter(item=>item.threadId!==id));setHistoryOffset(n=>Math.max(0,n-1));}
                catch(error){setNotice(String(error));}
              }:undefined}
              runs={runs}
              activeRun={activeRun}
              onSelectRun={selectRun}
            />
          ) : null}

          {centerTab==="epics"&&<EpicView key={activeWorkspace.path} runs={runs} workspace={activeWorkspace.path} select={selectRun}/>}
          {centerTab === "checks" ? <ChecksView run={activeRun} /> : null}
        </div>

        <div ref={setComposer} className="composer-slot"/>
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
      {composer && (
        <StudioPanel
          composer={composer}
          onStopRun={handleStopRun}
          onNewTask={() => selectRun(null)}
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
          onParkRun={handleParkRun}
          details={details}
          onToggleDetails={() => { setStudioCollapsed(false); setCenterTab("editor"); setDetails(v => !v); }}
          onCollapse={() => { setDetails(false); setStudioCollapsed(true); }}
        />
      )}

      <AgentConfigModal
        open={agentModalOpen}
        configs={agentConfigs}
        runtime={runtimeSettings}
        health={health}
        catalog={modelCatalog}
        refreshing={refreshingModels}
        onChangeAgent={handleChangeAgentConfig}
        onApplyTier={handleApplyTier}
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
