import { Handle, Position, type NodeProps } from "@xyflow/react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Cpu,
  FileCode2,
  GitBranch,
  Hand,
  Play,
  ShieldCheck,
  Sparkles,
  Terminal,
  XCircle,
} from "lucide-react";

export type VisualNodeState = "idle" | "active" | "paused" | "done" | "failed";

export interface LunationNodeData extends Record<string, unknown> {
  label: string;
  sublabel?: string;
  icon:
    | "trigger"
    | "planner"
    | "gate"
    | "codex"
    | "verify"
    | "reviewer"
    | "escalation"
    | "done"
    | "failed"
    | "agyModel"
    | "codexModel";
  color: string;
  visualState: VisualNodeState;
  isSelected?: boolean;
  notes?: string[];
}

function renderIcon(icon: LunationNodeData["icon"], color: string, size = 20) {
  const props = { size, strokeWidth: 1.6, color };
  switch (icon) {
    case "trigger":
      return <Play {...props} />;
    case "planner":
      return <Sparkles {...props} />;
    case "gate":
      return <Hand {...props} />;
    case "codex":
      return <Bot {...props} />;
    case "verify":
      return <ShieldCheck {...props} />;
    case "reviewer":
      return <GitBranch {...props} />;
    case "escalation":
      return <AlertTriangle {...props} />;
    case "done":
      return <CheckCircle2 {...props} />;
    case "failed":
      return <XCircle {...props} />;
    case "agyModel":
      return <Cpu {...props} />;
    case "codexModel":
      return <Terminal {...props} />;
    default:
      return <FileCode2 {...props} />;
  }
}

function stateClassName(state: VisualNodeState, selected?: boolean): string {
  const parts = [];
  if (state !== "idle") parts.push(`state-${state}`);
  if (selected) parts.push("selected");
  return parts.join(" ");
}

function StatusCornerDot({ state }: { state: VisualNodeState }) {
  if (state === "idle") return null;
  if (state === "active" || state === "paused") {
    return <span className="node-status-dot active" />;
  }
  if (state === "done") {
    return <span className="node-status-dot done" />;
  }
  return <span className="node-status-dot failed" />;
}

export function TriggerNode({ data, selected }: NodeProps) {
  const d = data as LunationNodeData;
  return (
    <div className="lunation-node-wrap">
      <div
        className={`lunation-tile trigger-d ${stateClassName(d.visualState, selected || d.isSelected)}`}
      >
        <StatusCornerDot state={d.visualState} />
        {renderIcon(d.icon, d.color, 20)}
        <Handle type="source" position={Position.Right} id="out" />
      </div>
      <div className="lunation-node-labels">
        <span className="lunation-node-title">{d.label}</span>
        {d.sublabel ? (
          <span className="lunation-node-sub">{d.sublabel}</span>
        ) : null}
      </div>
    </div>
  );
}

export function AgentNode({ data, selected }: NodeProps) {
  const d = data as LunationNodeData;
  return (
    <div
      className={`lunation-agent-pill ${stateClassName(d.visualState, selected || d.isSelected)}`}
    >
      <StatusCornerDot state={d.visualState} />
      <Handle type="target" position={Position.Left} id="in" />
      <Handle type="target" position={Position.Top} id="revise-in" />
      <Handle type="source" position={Position.Top} id="revise-out" />
      {renderIcon(d.icon, d.color, 17)}
      <div style={{ minWidth: 0 }}>
        <div className="lunation-agent-title">{d.label}</div>
        {d.sublabel ? (
          <div className="lunation-agent-sub">{d.sublabel}</div>
        ) : null}
      </div>
      <Handle type="source" position={Position.Right} id="out" />
      <Handle type="source" position={Position.Bottom} id="model" />
    </div>
  );
}

export function SubModelNode({ data, selected }: NodeProps) {
  const d = data as LunationNodeData;
  return (
    <div className="lunation-node-wrap">
      <div
        className={`lunation-tile model-circle ${stateClassName(d.visualState, selected || d.isSelected)}`}
      >
        <Handle type="target" position={Position.Top} id="in" />
        {renderIcon(d.icon, d.color, 18)}
      </div>
      <div className="lunation-node-labels">
        <span className="lunation-node-title">{d.label}</span>
        {d.sublabel ? (
          <span className="lunation-node-sub">{d.sublabel}</span>
        ) : null}
      </div>
    </div>
  );
}

export function ActionTileNode({ data, selected }: NodeProps) {
  const d = data as LunationNodeData;
  return (
    <div className="lunation-node-wrap">
      <div
        className={`lunation-tile ${stateClassName(d.visualState, selected || d.isSelected)}`}
      >
        <StatusCornerDot state={d.visualState} />
        <Handle type="target" position={Position.Left} id="in" />
        {renderIcon(d.icon, d.color, 20)}
        <Handle type="source" position={Position.Right} id="out" />
        <Handle type="source" position={Position.Bottom} id="loop-out" />
      </div>
      <div className="lunation-node-labels">
        <span className="lunation-node-title">{d.label}</span>
        {d.sublabel ? (
          <span className="lunation-node-sub">{d.sublabel}</span>
        ) : null}
      </div>
    </div>
  );
}

export function StickyNoteNode({ data }: NodeProps) {
  const d = data as LunationNodeData;
  return (
    <div className="lunation-sticky">
      <div className="lunation-sticky-title">{d.label}</div>
      <ul className="lunation-sticky-list">
        {(d.notes ?? []).map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
    </div>
  );
}

export const workflowNodeTypes = {
  triggerNode: TriggerNode,
  agentNode: AgentNode,
  subModelNode: SubModelNode,
  actionTileNode: ActionTileNode,
  stickyNoteNode: StickyNoteNode,
};
