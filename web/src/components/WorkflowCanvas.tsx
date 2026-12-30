import {
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useNodesState,
  type Edge,
  type Viewport,
  MarkerType,
  type Node,
} from "@xyflow/react";
import { Maximize2, Minus, Plus, RotateCcw, Sparkles } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { AgentConfigsDraft, ModelCatalog, RunSnapshot } from "../types";
import { compactModelLabel } from "./AgentConfigControls";
import {
  workflowNodeTypes,
  type LunationNodeData,
  type VisualNodeState,
} from "./WorkflowNodes";

interface WorkflowCanvasProps {
  focusNode: string | null;
  run: RunSnapshot | null;
  selectedNodeId: string | null;
  dryRun: boolean;
  agentConfigs: AgentConfigsDraft;
  modelCatalog: ModelCatalog | null;
  onSelectNode: (nodeId: string) => void;
  onFocusHitl?: () => void;
}

function resolveNodeVisualState(
  nodeId: string,
  run: RunSnapshot | null
): VisualNodeState {
  if (!run) return "idle";
  if((run.pendingInterrupt?.type==="clarification"&&nodeId==="agy_planner") ||
    (run.pendingInterrupt?.type==="ci"&&nodeId==="verify_node"))return "paused";

  if (run.activeNode === nodeId && run.runStatus === "interrupted") return "paused";
  if (run.activeNode === nodeId && ["running", "paused"].includes(run.runStatus)) {
    return run.runStatus === "paused" ? "paused" : "active";
  }

  if (nodeId === "done") {
    return run.runStatus === "done" ? "done" : "idle";
  }
  if (nodeId === "failed") {
    return run.runStatus === "failed" ? "failed" : "idle";
  }

  if (nodeId === "agy_planner_model") {
    return resolveNodeVisualState("agy_planner", run);
  }
  if (nodeId === "codex_worker_model") {
    return resolveNodeVisualState("codex_worker", run);
  }
  if (nodeId === "agy_reviewer_model") {
    return resolveNodeVisualState("agy_reviewer", run);
  }

  if (run.visitedNodes.includes(nodeId)) {
    return "done";
  }

  return "idle";
}

function isEdgeTraversed(
  source: string,
  target: string,
  run: RunSnapshot | null
): boolean {
  if (!run) return false;
  return run.visitedEdges.some(
    (e) => e.source === source && e.target === target
  );
}

const INITIAL_POSITIONS: Record<string, { x: number; y: number }> = {
  trigger: { x: 0, y: 30 },
  agy_planner: { x: 154, y: 30 },
  agy_planner_model: { x: 168, y: 126 },
  human_plan_gate: { x: 342, y: 30 },
  codex_worker: { x: 508, y: 30 },
  codex_worker_model: { x: 522, y: 126 },
  verify_node: { x: 704, y: 146 },
  agy_reviewer: { x: 508, y: 261 },
  agy_reviewer_model: { x: 522, y: 360 },
  done: { x: 255, y: 209 },
  human_escalation: { x: 255, y: 348 },
  failed: { x: 18, y: 348 },
};

function CanvasInner({
  focusNode,
  run,
  selectedNodeId,
  dryRun,
  agentConfigs,
  modelCatalog,
  onSelectNode,
  onFocusHitl,
}: WorkflowCanvasProps) {
  const { fitView, zoomIn, zoomOut, getViewport, setViewport } = useReactFlow();
  const positions = INITIAL_POSITIONS;
  const saved = useRef<Viewport | null>(null);
  const thread = run?.threadId ?? "draft";
  const previousThread = useRef(thread);
  const viewports = useRef(new Map<string, Viewport>());
  useEffect(() => {
    if (previousThread.current === thread) return;
    viewports.current.set(previousThread.current, saved.current ?? getViewport());
    previousThread.current = thread;
    saved.current = null;
    const viewport = viewports.current.get(thread);
    if (viewport) void setViewport(viewport);
    else void fitView({ padding: 0.12 });
  }, [thread, getViewport, setViewport, fitView]);
  const duration = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 220;
  useEffect(() => {
    if (!focusNode && !saved.current) return;
    const frame = requestAnimationFrame(() => {
      if (focusNode) {
        saved.current ??= getViewport();
        void fitView({ nodes: [{ id: focusNode }], maxZoom: 1.15, duration });
      } else if (saved.current) {
        void setViewport(saved.current, { duration });
        saved.current = null;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [focusNode, duration, getViewport, fitView, setViewport]);

  const hasRun = run !== null;
  const effectiveDryRun = run?.dryRun ?? dryRun;

  const plannerModel = hasRun
    ? run?.agentConfigs?.agyPlanner.model
    : agentConfigs.agyPlanner.model || modelCatalog?.agy.defaultModel;
  const plannerEffort = hasRun
    ? run?.agentConfigs?.agyPlanner.effort
    : agentConfigs.agyPlanner.effort || modelCatalog?.agy.defaultEffort;

  const codexModel = hasRun
    ? run?.agentConfigs?.codexWorker.model
    : agentConfigs.codexWorker.model || modelCatalog?.codex.defaultModel;
  const codexEffort = hasRun
    ? run?.agentConfigs?.codexWorker.effort
    : agentConfigs.codexWorker.effort || modelCatalog?.codex.defaultEffort;

  const reviewerModel = hasRun
    ? run?.agentConfigs?.agyReviewer.model
    : agentConfigs.agyReviewer.model || modelCatalog?.agy.defaultModel;
  const reviewerEffort = hasRun
    ? run?.agentConfigs?.agyReviewer.effort
    : agentConfigs.agyReviewer.effort || modelCatalog?.agy.defaultEffort;

  const plannerLabel = compactModelLabel(
    plannerModel,
    effectiveDryRun ? "Mock AGY" : "AGY CLI"
  );
  const plannerSub = plannerEffort ? `effort: ${plannerEffort}` : "plan · default";

  const codexLabel = compactModelLabel(
    codexModel,
    effectiveDryRun ? "Mock Codex" : "Codex CLI"
  );
  const codexSub = codexEffort ? `effort: ${codexEffort}` : "workspace-write";

  const reviewerLabel = compactModelLabel(
    reviewerModel,
    effectiveDryRun ? "Mock AGY" : "AGY CLI"
  );
  const reviewerSub = reviewerEffort ? `effort: ${reviewerEffort}` : "review · default";

  const nodes: Node<LunationNodeData>[] = useMemo(
    () => [
      {
        id: "trigger",
        type: "triggerNode",
        position: positions.trigger!,
        data: {
          label: "Task trigger",
          sublabel: "on invoke",
          icon: "trigger",
          color: "#4BB5A4",
          visualState: resolveNodeVisualState("trigger", run),
          isSelected: selectedNodeId === "trigger",
        },
      },
      {
        id: "agy_planner",
        type: "agentNode",
        position: positions.agy_planner!,
        data: {
          label: "AGY Planner",
          sublabel: run?.pendingInterrupt?.type==="clarification"?"Clarification": "PlanSchema",
          icon: "planner",
          color: "var(--accent)",
          visualState: resolveNodeVisualState("agy_planner", run),
          isSelected: selectedNodeId === "agy_planner",
        },
      },
      {
        id: "agy_planner_model",
        type: "subModelNode",
        position: positions.agy_planner_model!,
        data: {
          label: plannerLabel,
          sublabel: plannerSub,
          icon: "agyModel",
          color: "#9C8AD6",
          visualState: resolveNodeVisualState("agy_planner_model", run),
          isSelected: selectedNodeId === "agy_planner_model",
        },
      },
      {
        id: "human_plan_gate",
        type: "actionTileNode",
        position: positions.human_plan_gate!,
        data: {
          label: "Human Plan Gate",
          sublabel: run?.autoApprovePlan && !run.state.rules ? "auto-approve" : "interrupt()",
          icon: "gate",
          color: "var(--warning)",
          visualState: resolveNodeVisualState("human_plan_gate", run),
          isSelected: selectedNodeId === "human_plan_gate",
        },
      },
      {
        id: "codex_worker",
        type: "agentNode",
        position: positions.codex_worker!,
        data: {
          label: "Codex Worker",
          sublabel: run
            ? `iter ${run.state.iteration ?? 0}/${run.state.maxIterations ?? run.maxIterations}`
            : "bounded edits",
          icon: "codex",
          color: "#77cde0",
          visualState: resolveNodeVisualState("codex_worker", run),
          isSelected: selectedNodeId === "codex_worker",
        },
      },
      {
        id: "codex_worker_model",
        type: "subModelNode",
        position: positions.codex_worker_model!,
        data: {
          label: codexLabel,
          sublabel: codexSub,
          icon: "codexModel",
          color: "#9C8AD6",
          visualState: resolveNodeVisualState("codex_worker_model", run),
          isSelected: selectedNodeId === "codex_worker_model",
        },
      },
      {
        id: "verify_node",
        type: "actionTileNode",
        position: positions.verify_node!,
        data: {
          label: "Verify Node",
          sublabel: "git -z + SHA-256",
          icon: "verify",
          color: "#59B57C",
          visualState: resolveNodeVisualState("verify_node", run),
          isSelected: selectedNodeId === "verify_node",
        },
      },
      {
        id: "agy_reviewer",
        type: "agentNode",
        position: positions.agy_reviewer!,
        data: {
          label: run?.pendingInterrupt?.type==="final"?"Final approval":"AGY Reviewer",
          sublabel: run?.state.review?.decision ?? "ReviewSchema",
          icon: "reviewer",
          color: "#e9a4cc",
          visualState: resolveNodeVisualState("agy_reviewer", run),
          isSelected: selectedNodeId === "agy_reviewer",
        },
      },
      {
        id: "agy_reviewer_model",
        type: "subModelNode",
        position: positions.agy_reviewer_model!,
        data: {
          label: reviewerLabel,
          sublabel: reviewerSub,
          icon: "agyModel",
          color: "#9C8AD6",
          visualState: resolveNodeVisualState("agy_reviewer_model", run),
          isSelected: selectedNodeId === "agy_reviewer_model",
        },
      },
      {
        id: "done",
        type: "actionTileNode",
        position: positions.done!,
        data: {
          label: "Done",
          sublabel: "APPROVE & pass",
          icon: "done",
          color: "#59B57C",
          visualState: resolveNodeVisualState("done", run),
          isSelected: selectedNodeId === "done",
        },
      },
      {
        id: "human_escalation",
        type: "actionTileNode",
        position: positions.human_escalation!,
        data: {
          label: "Human Escalation",
          sublabel: "interrupt()",
          icon: "escalation",
          color: "var(--warning)",
          visualState: resolveNodeVisualState("human_escalation", run),
          isSelected: selectedNodeId === "human_escalation",
        },
      },
      {
        id: "failed",
        type: "actionTileNode",
        position: positions.failed!,
        data: {
          label: "Failed",
          sublabel: "abort / reject",
          icon: "failed",
          color: "#C86A60",
          visualState: resolveNodeVisualState("failed", run),
          isSelected: selectedNodeId === "failed",
        },
      },
    ],
    [
      positions,
      run,
      selectedNodeId,
      plannerLabel,
      plannerSub,
      codexLabel,
      codexSub,
      reviewerLabel,
      reviewerSub,
    ]
  );

  const edges: Edge[] = useMemo(() => {
    const flowStyle = (source: string, target: string) => {
      const active = isEdgeTraversed(source, target, run);
      return {
        stroke: active ? "var(--accent)" : "#54545C",
        strokeWidth: active ? 1.8 : 1.4,
      };
    };

    const tetherStyle = {
      stroke: "#52525A",
      strokeWidth: 1.25,
      strokeDasharray: "4 4",
    };

    return [
      {
        id: "e-trigger-planner",
        source: "trigger",
        sourceHandle: "out",
        target: "agy_planner",
        targetHandle: "in",
        type: "default",
        style: flowStyle("trigger", "agy_planner"),
      },
      {
        id: "e-planner-gate",
        source: "agy_planner",
        sourceHandle: "out",
        target: "human_plan_gate",
        targetHandle: "in",
        type: "default",
        style: flowStyle("agy_planner", "human_plan_gate"),
      },
      {
        id: "e-gate-codex",
        source: "human_plan_gate",
        sourceHandle: "out",
        target: "codex_worker",
        targetHandle: "in",
        type: "default",
        style: flowStyle("human_plan_gate", "codex_worker"),
      },
      {
        id: "e-codex-verify",
        source: "codex_worker",
        sourceHandle: "out",
        target: "verify_node",
        targetHandle: "in",
        type: "default",
        style: flowStyle("codex_worker", "verify_node"),
      },
      {
        id: "e-verify-reviewer",
        source: "verify_node",
        sourceHandle: "out",
        target: "agy_reviewer",
        targetHandle: "in",
        type: "default",
        style: flowStyle("verify_node", "agy_reviewer"),
      },
      {
        id: "e-reviewer-done",
        source: "agy_reviewer",
        sourceHandle: "out",
        target: "done",
        targetHandle: "in",
        type: "default",
        style: flowStyle("agy_reviewer", "done"),
      },
      {
        id: "e-reviewer-escalation",
        source: "agy_reviewer",
        sourceHandle: "out",
        target: "human_escalation",
        targetHandle: "in",
        type: "default",
        style: flowStyle("agy_reviewer", "human_escalation"),
      },
      {
        id: "e-reviewer-revise",
        source: "agy_reviewer",
        sourceHandle: "revise-out",
        target: "codex_worker",
        targetHandle: "return",
        type: "smoothstep",
        pathOptions: { offset: 30 },
        style: flowStyle("agy_reviewer", "codex_worker"),
      },
      {
        id: "e-escalation-failed",
        source: "human_escalation",
        sourceHandle: "out",
        target: "failed",
        targetHandle: "in",
        type: "default",
        style: flowStyle("human_escalation", "failed"),
      },
      {
        id: "e-escalation-continue",
        source: "human_escalation",
        sourceHandle: "loop-out",
        target: "codex_worker",
        targetHandle: "return",
        type: "smoothstep",
        pathOptions: { centerX: 464 },
        style: {
          ...flowStyle("human_escalation", "codex_worker"),
          strokeDasharray: isEdgeTraversed("human_escalation", "codex_worker", run)
            ? undefined
            : "5 4",
        },
      },
      // Vertical dashed tethers from horizontal Agent pills to circular Model/CLI sub-nodes
      {
        id: "t-planner-model",
        source: "agy_planner",
        sourceHandle: "model",
        target: "agy_planner_model",
        targetHandle: "in",
        type: "straight",
        style: tetherStyle,
      },
      {
        id: "t-codex-model",
        source: "codex_worker",
        sourceHandle: "model",
        target: "codex_worker_model",
        targetHandle: "in",
        type: "straight",
        style: tetherStyle,
      },
      {
        id: "t-reviewer-model",
        source: "agy_reviewer",
        sourceHandle: "model",
        target: "agy_reviewer_model",
        targetHandle: "in",
        type: "straight",
        style: tetherStyle,
      },
    ];
  }, [run]);

  // React Flow needs the measured bounds even when live run data replaces a node.
  const [layout, setLayout, onNodesChange] = useNodesState<Node>(nodes);
  const rendered = layout.map((node, i) => ({ ...node, data: nodes[i]!.data }));

  const handleResetLayout = useCallback(() => {
    setLayout(prev => prev.map(n => ({ ...n, position: INITIAL_POSITIONS[n.id]! })));
    setTimeout(() => {
      void fitView({ padding: 0.12, duration });
    }, 20);
  }, [fitView, duration, setLayout]);

  return (
    <div className="canvas-hatched">
      <ReactFlow
        nodes={rendered}
        deleteKeyCode={null}
        onNodesChange={onNodesChange}
        edges={edges}
        nodeTypes={workflowNodeTypes}
        onNodeClick={(_, node) => onSelectNode(node.id)}
        fitView
        defaultEdgeOptions={{ markerEnd: { type: MarkerType.ArrowClosed, color: "#8688a4" } }}
        fitViewOptions={{ padding: 0.12 }}
        minZoom={0.25}
        maxZoom={1.7}
        proOptions={{ hideAttribution: true }}
        nodesConnectable={false}
      />

      {/* Bottom-left 4 detached square Lunation canvas controls */}
      <div className="canvas-controls-bar">
        <button
          type="button"
          className="canvas-ctrl-btn"
          title="Fit to view"
          aria-label="Fit to view"
          onClick={() => void fitView({ padding: 0.12, duration })}
        >
          <Maximize2 size={15} strokeWidth={1.6} />
        </button>
        <button
          type="button"
          className="canvas-ctrl-btn"
          title="Zoom in"
          aria-label="Zoom in"
          onClick={() => void zoomIn({ duration })}
        >
          <Plus size={15} strokeWidth={1.6} />
        </button>
        <button
          type="button"
          className="canvas-ctrl-btn"
          title="Zoom out"
          aria-label="Zoom out"
          onClick={() => void zoomOut({ duration })}
        >
          <Minus size={15} strokeWidth={1.6} />
        </button>
        <button
          type="button"
          className="canvas-ctrl-btn"
          title="Reset layout"
          aria-label="Reset layout"
          onClick={handleResetLayout}
        >
          <RotateCcw size={15} strokeWidth={1.6} />
        </button>
      </div>

      {onFocusHitl && run && run.runStatus === "paused" && run.pendingInterrupt ? (
        <div className="floating-status-capsule">
          <span className="capsule-sparkle">
            <Sparkles size={13} strokeWidth={2} />
          </span>
          <span className="capsule-label">
            Paused at{" "}
            {run.pendingInterrupt.type==="clarification"?"clarification":run.pendingInterrupt.type==="ci"?"CI handoff":
              run.pendingInterrupt.type==="budget"?"budget":run.pendingInterrupt.type==="rules"?"project_rules":run.pendingInterrupt.type==="final"?"final_gate":run.pendingInterrupt.type==="quality"?"verify_node":run.pendingInterrupt.type === "plan_approval"
              ? "human_plan_gate"
              : "human_escalation"}
          </span>
          <button
            type="button"
            className="capsule-action-btn coral"
            onClick={onFocusHitl}
          >
            Review
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function WorkflowCanvas(props: WorkflowCanvasProps) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}
