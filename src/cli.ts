#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { Command } from "@langchain/langgraph";
import { createAdapters } from "./adapters/factory.js";
import type { DryRunScenario } from "./adapters/mockAdapters.js";
import { loadEnvConfig } from "./config/env.js";
import { createWorkflowGraph } from "./graph/workflowGraph.js";
import type { HumanEscalationInterruptPayload } from "./nodes/humanEscalationNode.js";
import type { PlanApprovalInterruptPayload } from "./nodes/humanPlanGateNode.js";
import { createLogger } from "./observability/logger.js";
import {
  createCheckpointer,
  type CheckpointerConfig,
} from "./persistence/checkpointer.js";
import {
  EscalationResumeSchema,
  PlanGateResumeSchema,
  type EscalationResume,
  type PlanGateResume,
} from "./state/schemas.js";
import { DeterministicVerifier } from "./verify/verifier.js";

export interface CliOptions {
  task: string;
  repo: string;
  dryRun: boolean;
  dryRunScenario: DryRunScenario;
  autoApprove: boolean;
  maxIterations?: number;
  threadId?: string;
  help: boolean;
}

export interface CliIO {
  ask(prompt: string): Promise<string>;
  writeOut(line: string): void;
  writeErr(line: string): void;
  close?: () => void;
}

export interface RunCliOptions {
  io?: CliIO;
  env?: NodeJS.ProcessEnv;
}

const VALID_SCENARIOS = new Set<DryRunScenario>(["approve", "revise", "escalate"]);

export function formatCliHelp(): string {
  return [
    "AGY + Codex Multi-Agent Workflow (LangGraph.js)",
    "",
    "Usage:",
    "  npm run cli -- --task \"<description>\" [options]",
    "  npm run dry-run -- --task \"<description>\" [options]",
    "",
    "Options:",
    "  --task <text>                         Task description for AGY Planner & Codex",
    "  --repo <path>                         Target repository path (default: cwd)",
    "  --dry-run                             Use MockAgyAdapter, MockCodexAdapter & MockVerifier",
    "  --dry-run-scenario <approve|revise|escalate>",
    "                                        Dry-run mock scenario (default: revise)",
    "  --auto-approve                        Skip human_plan_gate interrupt",
    "  --max-iterations <n>                  Override MAX_ITERATIONS (positive integer)",
    "  --thread-id <id>                      Explicit LangGraph thread_id",
    "  -h, --help                            Show this help message",
  ].join("\n");
}

export function parseCliArgs(argv: readonly string[]): CliOptions {
  const opts: CliOptions = {
    task: "",
    repo: process.cwd(),
    dryRun: false,
    dryRunScenario: "revise",
    autoApprove: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const nextValue = (): string => {
      const val = argv[i + 1];
      if (val === undefined) {
        throw new Error(`Missing value for CLI flag "${arg}".`);
      }
      i++;
      return val;
    };

    switch (arg) {
      case "-h":
      case "--help":
        opts.help = true;
        break;
      case "--task":
        opts.task = nextValue();
        break;
      case "--repo":
        opts.repo = path.resolve(nextValue());
        break;
      case "--dry-run":
        opts.dryRun = true;
        break;
      case "--dry-run-scenario": {
        const scenario = nextValue() as DryRunScenario;
        if (!VALID_SCENARIOS.has(scenario)) {
          throw new Error(
            `Invalid --dry-run-scenario "${scenario}". Expected: approve | revise | escalate.`
          );
        }
        opts.dryRunScenario = scenario;
        break;
      }
      case "--auto-approve":
        opts.autoApprove = true;
        break;
      case "--max-iterations": {
        const raw = nextValue();
        const parsed = Number(raw);
        if (!Number.isInteger(parsed) || parsed < 1) {
          throw new Error(
            `Invalid --max-iterations "${raw}". Expected a positive integer >= 1.`
          );
        }
        opts.maxIterations = parsed;
        break;
      }
      case "--thread-id":
        opts.threadId = nextValue();
        break;
      default:
        throw new Error(`Unknown CLI argument: "${arg}". Use --help for usage.`);
    }
  }

  return opts;
}

function createTerminalIO(): CliIO {
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return {
    ask: (prompt: string) => rl.question(prompt),
    writeOut: (line: string) => console.log(line),
    writeErr: (line: string) => console.error(line),
    close: () => rl.close(),
  };
}

function splitCsv(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function formatValidationErrors(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>
): string {
  return issues
    .map((issue) => {
      const loc = issue.path.length > 0 ? issue.path.map(String).join(".") : "input";
      return `${loc}: ${issue.message}`;
    })
    .join("; ");
}

async function promptPlanGate(
  payload: PlanApprovalInterruptPayload,
  io: CliIO
): Promise<PlanGateResume> {
  io.writeOut("\n=== HUMAN PLAN APPROVAL GATE ===");
  io.writeOut(`Task: ${payload.task}`);
  io.writeOut("Steps:");
  payload.plan.steps.forEach((step, idx) =>
    io.writeOut(`  ${idx + 1}. ${step}`)
  );
  io.writeOut(`Allowed files: ${payload.plan.allowedFiles.join(", ")}`);
  io.writeOut("Acceptance criteria:");
  payload.plan.acceptanceCriteria.forEach((c, idx) =>
    io.writeOut(`  ${idx + 1}. ${c}`)
  );

  while (true) {
    const rawAction = (
      await io.ask("\nDecision [approve | edit | reject]: ")
    )
      .trim()
      .toLowerCase();

    let candidate: unknown;
    if (rawAction === "approve" || rawAction === "a") {
      candidate = { action: "approve" };
    } else if (rawAction === "reject" || rawAction === "r") {
      const reason = (await io.ask("Rejection reason (optional): ")).trim();
      candidate = {
        action: "reject",
        ...(reason.length > 0 ? { reason } : {}),
      };
    } else if (rawAction === "edit" || rawAction === "e") {
      const rawFiles = (
        await io.ask(
          `Allowed files (comma-separated, Enter to keep [${payload.plan.allowedFiles.join(", ")}]): `
        )
      ).trim();
      const rawSteps = (
        await io.ask("Steps (comma-separated, Enter to keep existing): ")
      ).trim();
      const rawCriteria = (
        await io.ask(
          "Acceptance criteria (comma-separated, Enter to keep existing): "
        )
      ).trim();

      candidate = {
        action: "edit",
        plan: {
          steps: rawSteps.length > 0 ? splitCsv(rawSteps) : payload.plan.steps,
          allowedFiles:
            rawFiles.length > 0
              ? splitCsv(rawFiles)
              : payload.plan.allowedFiles,
          acceptanceCriteria:
            rawCriteria.length > 0
              ? splitCsv(rawCriteria)
              : payload.plan.acceptanceCriteria,
        },
      };
    } else {
      io.writeErr(
        `Invalid decision "${rawAction}". Please enter approve, edit, or reject.`
      );
      continue;
    }

    const parsed = PlanGateResumeSchema.safeParse(candidate);
    if (parsed.success) {
      return parsed.data;
    }

    io.writeErr(
      `Invalid plan input (${formatValidationErrors(parsed.error.issues)}). Please try again.`
    );
  }
}

async function promptEscalationGate(
  payload: HumanEscalationInterruptPayload,
  io: CliIO
): Promise<EscalationResume> {
  io.writeOut("\n=== HUMAN ESCALATION GATE ===");
  io.writeOut(`Reason: ${payload.reason}`);
  io.writeOut(`Iteration: ${payload.iteration}/${payload.maxIterations}`);
  if (payload.verifyResult) {
    io.writeOut(`Verify summary: ${payload.verifyResult.summary}`);
  }
  if (payload.review) {
    io.writeOut(`Review decision: ${payload.review.decision}`);
    if (payload.review.issues.length > 0) {
      io.writeOut("Issues:");
      payload.review.issues.forEach((issue) => io.writeOut(`  - ${issue}`));
    }
  }

  while (true) {
    const rawAction = (await io.ask("\nDecision [continue | abort]: "))
      .trim()
      .toLowerCase();

    let candidate: unknown;
    if (rawAction === "abort" || rawAction === "a") {
      const reason = (await io.ask("Abort reason (optional): ")).trim();
      candidate = {
        action: "abort",
        ...(reason.length > 0 ? { reason } : {}),
      };
    } else if (rawAction === "continue" || rawAction === "c") {
      const instructions = await io.ask(
        "Guidance / instructions for next Codex iteration: "
      );
      const rawExtra = (
        await io.ask("Extra iterations to grant (default 1): ")
      ).trim();
      const rawAddFiles = (
        await io.ask(
          "Additional allowedFiles to append (comma-separated, Enter for none): "
        )
      ).trim();

      const extraIterations = rawExtra.length > 0 ? Number(rawExtra) : 1;
      const addAllowedFiles =
        rawAddFiles.length > 0 ? splitCsv(rawAddFiles) : undefined;

      candidate = {
        action: "continue",
        instructions,
        extraIterations,
        ...(addAllowedFiles ? { addAllowedFiles } : {}),
      };
    } else {
      io.writeErr(
        `Invalid decision "${rawAction}". Please enter continue or abort.`
      );
      continue;
    }

    const parsed = EscalationResumeSchema.safeParse(candidate);
    if (parsed.success) {
      return parsed.data;
    }

    io.writeErr(
      `Invalid escalation input (${formatValidationErrors(parsed.error.issues)}). Please try again.`
    );
  }
}

export async function runCli(
  argv: readonly string[],
  options: RunCliOptions = {}
): Promise<number> {
  const ownsIO = !options.io;
  const io = options.io ?? createTerminalIO();

  try {
    const cliOpts = parseCliArgs(argv);
    if (cliOpts.help) {
      io.writeOut(formatCliHelp());
      return 0;
    }

    const task =
      cliOpts.task.trim() ||
      (cliOpts.dryRun ? "Dry-run demonstration workflow task" : "");
    if (!task) {
      io.writeErr('Missing required --task "<description>". Use --help for usage.');
      return 1;
    }

    const envConfig = loadEnvConfig(options.env ?? process.env);
    const maxIterations = cliOpts.maxIterations ?? envConfig.maxIterations;
    const threadId = cliOpts.threadId ?? randomUUID();

    const checkpointerConfig: CheckpointerConfig =
      envConfig.checkpointerProvider === "memory"
        ? { provider: "memory" }
        : {
            provider: envConfig.checkpointerProvider,
            connectionString: envConfig.checkpointerConnectionString ?? "",
          };

    const checkpointer = createCheckpointer(checkpointerConfig);
    const logger = createLogger(envConfig.logFormat, (line) => io.writeOut(line));

    const realVerifier = cliOpts.dryRun
      ? undefined
      : new DeterministicVerifier({
          verifyCommands: envConfig.verifyCommands,
          verifyTimeoutMs: envConfig.verifyTimeoutMs,
          maxDiffChars: envConfig.maxDiffChars,
          maxErrorTailChars: envConfig.maxErrorTailChars,
        });

    const adapters = createAdapters(envConfig, {
      dryRun: cliOpts.dryRun,
      scenario: cliOpts.dryRunScenario,
      realVerifier,
    });

    const graph = createWorkflowGraph({
      agy: adapters.agy,
      codex: adapters.codex,
      verifier: adapters.verifier,
      checkpointer,
      logger,
      maxHistoryEntries: envConfig.maxHistoryEntries,
    });

    const runConfig = { configurable: { thread_id: threadId } };
    io.writeOut(
      `Starting workflow (thread=${threadId}, dryRun=${cliOpts.dryRun}, autoApprove=${cliOpts.autoApprove}, maxIterations=${maxIterations})`
    );

    let result = await graph.invoke(
      {
        task,
        repoPath: cliOpts.repo,
        autoApprovePlan: cliOpts.autoApprove,
        maxIterations,
      },
      runConfig
    );

    while (true) {
      const snapshot = await graph.getState(runConfig);
      const pendingInterrupt = snapshot.tasks
        .flatMap((t) => t.interrupts ?? [])
        .at(0);

      if (!pendingInterrupt) {
        break;
      }

      const value = pendingInterrupt.value as
        | PlanApprovalInterruptPayload
        | HumanEscalationInterruptPayload;

      let resumePayload: PlanGateResume | EscalationResume;
      if (value?.type === "plan_approval") {
        resumePayload = await promptPlanGate(value, io);
      } else if (value?.type === "human_escalation") {
        resumePayload = await promptEscalationGate(value, io);
      } else {
        throw new Error(
          `Unknown interrupt payload encountered: ${JSON.stringify(value)}`
        );
      }

      result = await graph.invoke(new Command({ resume: resumePayload }), runConfig);
    }

    io.writeOut(
      `\nWorkflow finished: status=${result.status} iteration=${result.iteration}/${result.maxIterations} thread=${threadId} steps=${result.history.length}`
    );

    return result.status === "DONE" ? 0 : 1;
  } catch (err) {
    io.writeErr(
      `Workflow error: ${err instanceof Error ? err.message : String(err)}`
    );
    return 1;
  } finally {
    if (ownsIO) {
      io.close?.();
    }
  }
}

function loadLocalEnvFile(): void {
  const proc = process as NodeJS.Process & {
    loadEnvFile?: (path?: string) => void;
  };
  if (typeof proc.loadEnvFile !== "function") {
    return;
  }
  try {
    proc.loadEnvFile();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      throw err;
    }
  }
}

function isDirectEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const selfPath = path.resolve(fileURLToPath(import.meta.url));
  const invokedPath = path.resolve(entry);
  return process.platform === "win32"
    ? selfPath.toLowerCase() === invokedPath.toLowerCase()
    : selfPath === invokedPath;
}

if (isDirectEntrypoint()) {
  loadLocalEnvFile();
  runCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(err);
      process.exitCode = 1;
    }
  );
}
