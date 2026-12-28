import {
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
} from "@xyflow/react";
import { Maximize2, Minus, Plus, RotateCcw, Sparkles } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import type { AgentConfigsDraft, ModelCatalog, RunSnapshot } from "../types";
import { compactModelLabel } from "./AgentConfigControls";
import {
  workflowNodeTypes,
  type LunationNodeData,
  type VisualNodeState,
} from "./WorkflowNodes";

interface WorkflowCanvasProps {
  run: RunSnapshot | null;
  selectedNodeId: string | null;
  dryRun: boolean;
  agentConfigs: AgentConfigsDraft;
  modelCatalog: ModelCatalog | null;
  onSelectNode: (nodeId: string) => void;
  onStopRun: () => void;
  onFocusHitl: () => void;
}

function resolveNodeVisualState(
  nodeId: string,
  run: RunSnapshot | null
): VisualNodeState {
  if (!run) return "idle";

  if (run.activeNode === nodeId) {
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
  guardrails_note: { x: 24, y: 0 },
  trigger: { x: 76, y: 212 },
  agy_planner: { x: 204, y: 213 },
  agy_planner_model: { x: 255, y: 344 },
  human_plan_gate: { x: 432, y: 212 },
  codex_worker: { x: 562, y: 213 },
  codex_worker_model: { x: 613, y: 344 },
  verify_node: { x: 790, y: 212 },
  agy_reviewer: { x: 920, y: 213 },
  agy_reviewer_model: { x: 971, y: 344 },
  done: { x: 1146, y: 138 },
  human_escalation: { x: 1146, y: 288 },
  failed: { x: 1294, y: 288 },
};

function CanvasInner({
  run,
  selectedNodeId,
  dryRun,
  agentConfigs,
  modelCatalog,
  onSelectNode,
  onStopRun,
  onFocusHitl,
}: WorkflowCanvasProps) {
  const { fitView, zoomIn, zoomOut } = useReactFlow();
  const [positions, setPositions] = useState(INITIAL_POSITIONS);

  const isLiveRun =
    run !== null && (run.runStatus === "running" || run.runStatus === "paused");
  const effectiveDryRun = isLiveRun && run ? run.dryRun : dryRun;

  const plannerModel = isLiveRun
    ? run?.agentConfigs?.agyPlanner.model
    : agentConfigs.agyPlanner.model || modelCatalog?.agy.defaultModel;
  const plannerEffort = isLiveRun
    ? run?.agentConfigs?.agyPlanner.effort
    : agentConfigs.agyPlanner.effort || modelCatalog?.agy.defaultEffort;

  const codexModel = isLiveRun
    ? run?.agentConfigs?.codexWorker.model
    : agentConfigs.codexWorker.model || modelCatalog?.codex.defaultModel;
  const codexEffort = isLiveRun
    ? run?.agentConfigs?.codexWorker.effort
    : agentConfigs.codexWorker.effort || modelCatalog?.codex.defaultEffort;

  const reviewerModel = isLiveRun
    ? run?.agentConfigs?.agyReviewer.model
    : agentConfigs.agyReviewer.model || modelCatalog?.agy.defaultModel;
  const reviewerEffort = isLiveRun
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
        id: "guardrails_note",
        type: "stickyNoteNode",
        position: positions.guardrails_note!,
        zIndex: -1,
        draggable: true,
        selectable: false,
        data: {
          label: "Guardrails & safety",
          icon: "verify",
          color: "#DFCB88",
          visualState: "idle",
          notes: [
            "shell: false + taskkill /T /F",
            "git status -z + SHA-256 baseline",
            "allowedFiles exact path (no globs)",
            "Codex schema retry: -s read-only",
            "Scoped diff cap: 24,000 chars",
          ],
        },
      },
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
          sublabel: "PlanSchema",
          icon: "planner",
          color: "#BDBDC7",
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
          sublabel: run?.autoApprovePlan ? "auto-approve" : "interrupt()",
          icon: "gate",
          color: "#D47759",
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
          color: "#BDBDC7",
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
          label: "AGY Reviewer",
          sublabel: run?.state.review?.decision ?? "ReviewSchema",
          icon: "reviewer",
          color: "#BDBDC7",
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
          color: "#D47759",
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
        stroke: active ? "#DC7D56" : "#54545C",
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
        targetHandle: "revise-in",
        type: "smoothstep",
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
        targetHandle: "revise-in",
        type: "smoothstep",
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

  const handleNodeDragStop = useCallback((_: unknown, node: Node) => {
    setPositions((prev) => ({
      ...prev,
      [node.id]: { x: node.position.x, y: node.position.y },
    }));
  }, []);

  const handleResetLayout = useCallback(() => {
    setPositions(INITIAL_POSITIONS);
    setTimeout(() => {
      void fitView({ padding: 0.16, duration: 220 });
    }, 20);
  }, [fitView]);

  return (
    <div className="canvas-hatched">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={workflowNodeTypes}
        onNodeClick={(_, node) => {
          if (node.id !== "guardrails_note") {
            onSelectNode(node.id);
          }
        }}
        onNodeDragStop={handleNodeDragStop}
        fitView
        fitViewOptions={{ padding: 0.16 }}
        minZoom={0.45}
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
          onClick={() => void fitView({ padding: 0.16, duration: 220 })}
        >
          <Maximize2 size={15} strokeWidth={1.6} />
        </button>
        <button
          type="button"
          className="canvas-ctrl-btn"
          title="Zoom in"
          aria-label="Zoom in"
          onClick={() => void zoomIn({ duration: 180 })}
        >
          <Plus size={15} strokeWidth={1.6} />
        </button>
        <button
          type="button"
          className="canvas-ctrl-btn"
          title="Zoom out"
          aria-label="Zoom out"
          onClick={() => void zoomOut({ duration: 180 })}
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

      {/* Floating in-canvas Working / Paused capsule */}
      {run && run.runStatus === "running" ? (
        <div className="floating-status-capsule">
          <span className="capsule-sparkle">
            <Sparkles size={13} strokeWidth={2} />
          </span>
          <span className="capsule-label">
            Working on {run.activeNode ?? "workflow"}...
          </span>
          <button
            type="button"
            className="capsule-action-btn"
            onClick={onStopRun}
          >
            Stop
          </button>
        </div>
      ) : null}

      {run && run.runStatus === "paused" && run.pendingInterrupt ? (
        <div className="floating-status-capsule">
          <span className="capsule-sparkle">
            <Sparkles size={13} strokeWidth={2} />
          </span>
          <span className="capsule-label">
            Paused at{" "}
            {run.pendingInterrupt.type === "plan_approval"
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
