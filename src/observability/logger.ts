import {
  isGraphInterrupt,
  type LangGraphRunnableConfig,
} from "@langchain/langgraph";
import type { LogFormat } from "../config/env.js";
import type { HistoryEntry, WorkflowStatus } from "../state/schemas.js";
import type { WorkflowState, WorkflowStateUpdate } from "../state/workflowState.js";

export interface StepLogEvent {
  timestamp: string;
  threadId?: string;
  node: string;
  iteration: number;
  maxIterations: number;
  durationMs: number;
  status: WorkflowStatus;
  summary: string;
  decision?: string;
  routeTo?: string;
}

export interface WorkflowLogger {
  log(event: StepLogEvent): void;
}

export function createLogger(
  format: LogFormat = "pretty",
  sink: (line: string) => void = (line) => console.log(line)
): WorkflowLogger {
  return {
    log(event: StepLogEvent) {
      if (format === "json") {
        sink(JSON.stringify(event));
        return;
      }

      const parts = [
        `[${event.timestamp}]`,
        event.threadId ? `[thread=${event.threadId}]` : "",
        `node=${event.node}`,
        `iter=${event.iteration}/${event.maxIterations}`,
        `status=${event.status}`,
        event.decision ? `decision=${event.decision}` : "",
        event.routeTo ? `route=${event.routeTo}` : "",
        `duration=${event.durationMs}ms`,
        `— ${event.summary}`,
      ].filter((p) => p.length > 0);

      sink(parts.join(" "));
    },
  };
}

export function extractThreadId(
  config?: LangGraphRunnableConfig
): string | undefined {
  const raw = config?.configurable?.thread_id;
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

export function makeHistoryEntry(input: {
  node: string;
  iteration: number;
  durationMs: number;
  status: WorkflowStatus;
  summary: string;
  decision?: string;
}): HistoryEntry {
  return {
    timestamp: new Date().toISOString(),
    node: input.node,
    iteration: input.iteration,
    durationMs: input.durationMs,
    status: input.status,
    summary: input.summary,
    ...(input.decision ? { decision: input.decision } : {}),
  };
}

export function withStepTelemetry(
  nodeName: string,
  logger: WorkflowLogger,
  fn: (
    state: WorkflowState,
    config?: LangGraphRunnableConfig
  ) => Promise<{
    update: Partial<WorkflowState>;
    summary: string;
    decision?: string;
    routeTo?: string;
  }>
): (
  state: WorkflowState,
  config?: LangGraphRunnableConfig
) => Promise<WorkflowStateUpdate> {
  return async (
    state: WorkflowState,
    config?: LangGraphRunnableConfig
  ): Promise<WorkflowStateUpdate> => {
    const startedAt = performance.now();
    const threadId = extractThreadId(config);

    try {
      const { update, summary:detail, decision, routeTo } = await fn(state, config);
      const summary=state.clarification?nodeName+" completed":detail;
      const durationMs = Math.round(performance.now() - startedAt);
      const nextStatus = update.status ?? state.status;
      const nextIteration = update.iteration ?? state.iteration;
      const nextMaxIterations = update.maxIterations ?? state.maxIterations;

      const entry = makeHistoryEntry({
        node: nodeName,
        iteration: nextIteration,
        durationMs,
        status: nextStatus,
        summary,
        decision,
      });

      logger.log({
        timestamp: entry.timestamp,
        threadId,
        node: nodeName,
        iteration: nextIteration,
        maxIterations: nextMaxIterations,
        durationMs,
        status: nextStatus,
        summary,
        decision,
        routeTo,
      });

      return {
        ...update,
        history: [...(update.history ?? []), entry],
      };
    } catch (err) {
      if (isGraphInterrupt(err)) {
        const durationMs = Math.round(performance.now() - startedAt);
        logger.log({
          timestamp: new Date().toISOString(),
          threadId,
          node: nodeName,
          iteration: state.iteration,
          maxIterations: state.maxIterations,
          durationMs,
          status: state.status,
          summary: "Paused at Human-in-the-Loop interrupt",
          decision: "PAUSED_AT_INTERRUPT",
        });
      }
      throw err;
    }
  };
}

export function recordTiming(metrics:import("./metrics.js").Metrics, created:string,status:string, now=Date.now()){
  if(status==="running")metrics.queueMs??=Math.max(0,now-Date.parse(created));
  if(status==="paused"||status==="interrupted")metrics.waitingSince??=now;
  else if(metrics.waitingSince!==undefined){
    metrics.waitMs=(metrics.waitMs??0)+Math.max(0,now-metrics.waitingSince);
    delete metrics.waitingSince;
  }
}
