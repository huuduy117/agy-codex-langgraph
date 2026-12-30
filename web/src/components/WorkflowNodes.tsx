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

// React Flow ports are scoped to each node and referenced by canvas edges.
const port = { input: 'in', output: 'out', model: 'model', retry: 'return', revise: 'revise-out', loop: 'loop-out' } as const;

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
  const states = {
    active: [Play, "Running"],
    paused: [Hand, "Waiting"],
    done: [CheckCircle2, "Done"],
    failed: [XCircle, "Failed"],
  } as const;
  const [Icon, label] = states[state];
  return <span className={`node-badge ${state}`}><Icon size={12} />{label}</span>;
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
        <Handle type="source" position={Position.Right} id={port.output} />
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
      <Handle type="target" position={d.icon === "reviewer" ? Position.Right : Position.Left} id={port.input} />
      {d.icon === "codex" && <Handle type="target" position={Position.Left} id={port.retry} style={{top:"82%"}} />}
      {d.icon === "reviewer" && <Handle type="source" position={Position.Left} id={port.revise} style={{top:"18%"}} />}
      {renderIcon(d.icon, d.color, 17)}
      <div style={{ minWidth: 0 }}>
        <div className="lunation-agent-title">{d.label}</div>
        {d.sublabel ? (
          <div className="lunation-agent-sub" aria-live="polite">{d.sublabel}</div>
        ) : null}
      </div>
      <Handle type="source" position={d.icon === "reviewer" ? Position.Left : Position.Right} id={port.output} />
      <Handle type="source" position={Position.Bottom} id={port.model} />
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
        <Handle type="target" position={Position.Top} id={port.input} />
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
        <Handle type="target" position={d.icon === "escalation" || d.icon === "done" || d.icon === "failed" ? Position.Right : Position.Left} id={port.input} />
        {renderIcon(d.icon, d.color, 20)}
        {d.icon !== "done" && d.icon !== "failed" && <Handle type="source" position={d.icon === "escalation" || d.icon === "verify" ? Position.Left : Position.Right} id={port.output} style={{top:d.icon === "verify" ? "72%" : "50%"}}/>}
        {d.icon === "escalation" && <Handle type="source" position={Position.Right} id={port.loop} />}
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

export const workflowNodeTypes = {
  triggerNode: TriggerNode,
  agentNode: AgentNode,
  subModelNode: SubModelNode,
  actionTileNode: ActionTileNode,

};
