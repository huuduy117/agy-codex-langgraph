#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { Command } from "@langchain/langgraph";
import {Mode,type Interview} from "./state/clarification.js";
import {validateCi,type CiInterrupt} from "./nodes/offload.js";
import {applyChoice,InterviewChoice,type InterviewInterrupt} from "./nodes/interview.js";
import { createAdapters } from "./adapters/factory.js";
import type { DryRunScenario } from "./adapters/mockAdapters.js";
import { loadEnvConfig } from "./config/env.js";
import {runSubprocess} from "./adapters/subprocess.js";
import type {SubprocessRunnerFn} from "./adapters/types.js";
import { planTree,provisionTree,sourceDirty,taskEnv,type TaskTree } from "./server/worktree.js";
import {Meter,report,type BudgetInterrupt} from "./observability/metrics.js";
import {RulesDecision,type RulesInterrupt} from "./nodes/projectRules.js";
import { FinalDecision } from "./state/schemas.js";
import {
  checklistToEpicDraft,
  parseMarkdownChecklist,
} from "./server/checklistImport.js";
import type {FinalInterrupt} from "./nodes/integration.js";
import { createWorkflowGraph } from "./graph/workflowGraph.js";
import type { QualityInterrupt } from "./nodes/qualityGate.js";
import { QualityDecision } from "./state/schemas.js";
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
  clarificationMode?:Interview["mode"];
  clarificationMaxRounds?:number;
  task: string;
  repo: string;
  dryRun: boolean;
  dryRunScenario: DryRunScenario;
  autoApprove: boolean;
  maxIterations?: number;
  threadId?: string;
  checklist?: string;
  checklistFiles?: string[];
  help: boolean;
}

export interface CliIO {
  ask(prompt: string): Promise<string>;
  writeOut(line: string): void;
  writeErr(line: string): void;
  close?: () => void;
}

export interface RunCliOptions {
  verifier?:import("./adapters/types.js").Verifier;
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
    "  --clarification <off|auto|always>      Interview before planning",
    "  --clarification-max-rounds <1-64>     Maximum questions (default 8)",
    "  --max-iterations <n>                  Override MAX_ITERATIONS (positive integer)",
    "  --thread-id <id>                      Explicit LangGraph thread_id",
    "  --checklist <path>                    Parse Markdown checklist into Epic draft JSON",
    "  --checklist-files <csv>               Allowed files for --checklist draft (comma-separated)",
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
      case "--clarification":
        opts.clarificationMode=Mode.parse(nextValue());
        break;
      case "--clarification-max-rounds": {
        const value=Number(nextValue());
        if(!Number.isInteger(value)||value<1||value>64)throw Error("Expected 1 to 64 questions");
        opts.clarificationMaxRounds=value;
        break;
      }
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
      case "--checklist":
        opts.checklist = nextValue();
        break;
      case "--checklist-files":
        opts.checklistFiles = splitCsv(nextValue());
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
  if (payload.impact) {
    io.writeOut("Impact analysis (reference only)");
    for (const warning of payload.impact.warnings) io.writeOut("Warning: " + warning);
    for (const file of payload.impact.files) io.writeOut(file.path + " — " + file.reason);
  }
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

    if (cliOpts.checklist) {
      const files = cliOpts.checklistFiles ?? [];
      if (files.length === 0) {
        io.writeErr("Missing --checklist-files <csv> for --checklist.");
        return 1;
      }
      const markdown = await readFile(path.resolve(cliOpts.checklist), "utf8");
      const parsed = parseMarkdownChecklist(markdown);
      const draft = checklistToEpicDraft(parsed, randomUUID(), files);
      io.writeOut(JSON.stringify(draft, null, 2));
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

    let tree:TaskTree|undefined;
    const meter=new Meter({events:[]},envConfig.budget);
    const offload=!cliOpts.dryRun && !options.verifier;
    const runner:SubprocessRunnerFn=meter.runner(request=>runSubprocess({...request,env:tree?taskEnv(tree,request.env):request.env}));
    const realVerifier = cliOpts.dryRun
      ? undefined
      : options.verifier ?? new DeterministicVerifier({
          offload:true,
          gates:envConfig.gates,
          verifyCommands: envConfig.verifyCommands,
          verifyTimeoutMs: envConfig.verifyTimeoutMs,
          maxDiffChars: envConfig.maxDiffChars,
          maxErrorTailChars: envConfig.maxErrorTailChars,
        },runner);

    const adapters = meter.adapters(createAdapters(envConfig, {
      dryRun: cliOpts.dryRun,
      scenario: cliOpts.dryRunScenario,
      realVerifier,
      runner,
    }));

    const graph = createWorkflowGraph({meter,
      offload,ciChecks:envConfig.gates?.checks.map(c=>c.name),
      interview:{mode:cliOpts.clarificationMode??envConfig.clarificationMode??"off",
        limit:cliOpts.clarificationMaxRounds??envConfig.clarificationMaxRounds??8},
      rules:!cliOpts.dryRun&&envConfig.rulePolicies?{policies:envConfig.rulePolicies,source:cliOpts.repo}:undefined,
      integration:envConfig.finalReview&&!cliOpts.dryRun?{tree:()=>tree!,install:envConfig.installDependencies,runner,maxDiffChars:envConfig.maxDiffChars}:undefined,
      agyReviewer:adapters.agyReviewer,
      agy: adapters.agy,
      codex: adapters.codex,
      verifier: adapters.verifier,
      checkpointer,
      logger,
      maxHistoryEntries: envConfig.maxHistoryEntries,
      repoContextCollector: cliOpts.dryRun && cliOpts.autoApprove ? async () => "" : undefined,
    });

    const runConfig = { durability:"sync" as const,recursionLimit:4096, configurable: { thread_id: threadId } };
    io.writeOut(
      `Starting workflow (thread=${threadId}, dryRun=${cliOpts.dryRun}, autoApprove=${cliOpts.autoApprove}, maxIterations=${maxIterations})`
    );

    let repoPath=cliOpts.repo;
    if(envConfig.worktreeHome&&!cliOpts.dryRun){
      const dirty=await sourceDirty(repoPath);
      if(dirty&&(await io.ask("Uncommitted files will be excluded. Run from HEAD? [yes/no] ")).trim()!=="yes")return 1;
      tree=await planTree(repoPath,envConfig.worktreeHome,threadId,dirty);
      io.writeOut("Creating "+tree.branch+" from "+tree.base+" in "+tree.dir);
      await provisionTree(tree,envConfig.installDependencies);
      repoPath=tree.cwd;
    }
    let result = await graph.invoke(
      {
        task,
        repoPath,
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
        | CiInterrupt
        | InterviewInterrupt
        | BudgetInterrupt
        | RulesInterrupt
        | FinalInterrupt
        | QualityInterrupt
        | PlanApprovalInterruptPayload
        | HumanEscalationInterruptPayload;

      let resumePayload: ReturnType<typeof RulesDecision.parse> | ReturnType<typeof FinalDecision.parse> | PlanGateResume | EscalationResume | ReturnType<typeof QualityDecision.parse>;
      for(const doc of result.rules?.sources??[])io.writeOut(doc.path+" · "+doc.scope+" @ "+doc.blob);
      if(value?.type==="budget"){io.writeErr(value.reason+". Review your configured budget before continuing.");return 1;}
      if(value?.type==="ci"){
        io.writeOut(JSON.stringify(value,null,2));
        io.writeOut(value.sha?"git push origin "+value.sha+":refs/heads/review/"+threadId:
          "git commit-tree "+value.tree+" -p "+value.base+' -m "Reviewed change"\ngit push origin <commit>:refs/heads/review/'+threadId);
        const action=(await io.ask("All required CI checks confirmed? passed / failed / abort: ")).trim();
        const choice=action==="abort"?{action,version:value.version}:{
          action,version:value.version,confirmed:true,sha:value.sha||(await io.ask("Reviewed commit SHA: ")).trim(),
          url:(await io.ask("CI run URL: ")).trim(),
          ...(action==="failed"?{log:await io.ask("Failing assertion, file and line or stack trace: ")}:{}),
          ...(action==="passed"&&value.testHash?{proof:{base:value.base,testHash:value.testHash,
            red:await io.ask("Type assertion if RED failed at the expected assertion on base and the same tests passed on this SHA: "),green:true}}:{})};
        try{await validateCi(result,choice);}
        catch{io.writeErr("Invalid or stale CI evidence.");continue;}
        result=await graph.invoke(new Command({resume:choice}),runConfig);
        continue;
      }
      if(value?.type==="clarification"){
        const q=value.pending;
        io.writeOut(JSON.stringify({round:value.rounds,limit:value.limit,decisions:value.decisions,question:q,block:value.block}));
        const raw=(await io.ask("Answer, /edit <decision ID> or /abort: ")).trim();
        const action=raw==="/abort"?{action:"abort"}:raw.startsWith("/edit ")?{action:"revise",editId:raw.slice(6)}:
          {action:"answer",...(q?.options.some(o=>o.id===raw)?{selectedId:raw}:{text:raw})};
        const parsed=InterviewChoice.safeParse({...action,revision:value.revision,questionId:value.questionId});
        if(!parsed.success){io.writeErr("Invalid response.");continue;}
        try{applyChoice(result.clarification!,parsed.data);}
        catch{io.writeErr("Invalid response.");continue;}
        result=await graph.invoke(new Command({resume:parsed.data}),runConfig);
        continue;
      }
      if(value?.type==="rules"){
        io.writeErr(value.reason);
        const answer=await io.ask("Fix the sources, then reload / abort: ");
        resumePayload={action:answer.trim()==="reload"?"reload":"abort"};
      }else if(value?.type==="final"){
        const candidate=result.integration!;
        io.writeOut(JSON.stringify({criteria:result.plan?.acceptanceCriteria,review:result.review,...candidate,diff:undefined},null,2));
        io.writeOut(candidate.diff);
        while(true){
          const action=(await io.ask(value.block?"Blocked. recheck / revise / reject: ":"integrate / recheck / revise / reject: ")).trim();
          if(action==="integrate"&&value.block){io.writeErr("Cannot integrate blocked checks.");continue;}
          const choice=FinalDecision.safeParse({action,version:value.version,note:action==="revise"?await io.ask("Changes: "):undefined});
          if(choice.success){resumePayload=choice.data;break;}
          io.writeErr("Enter a valid decision.");
        }
      }else if(value?.type==="quality"){
        io.writeOut(JSON.stringify(value.evidence,null,2));
        while (true) {
          const action=(await io.ask(value.evidence.block ? "recheck / abort: " : "confirm / recheck / abort: ")).trim();
          if(action==="confirm" && value.evidence.block) {
            io.writeErr("Cannot approve blocked checks.");
            continue;
          }
          const choice=QualityDecision.safeParse({action,version:value.version,
            note:action==="confirm"?await io.ask("Evidence: "):undefined});
          if(choice.success){resumePayload=choice.data;break;}
          io.writeErr("Please enter a valid decision and non-empty evidence.");
        }
      } else if (value?.type === "plan_approval") {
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

    io.writeOut("Usage "+JSON.stringify(report([meter.data])));
    if(result.coverage) for(const part of result.coverage.parts) {
      io.writeOut(`${part.file} · ${part.kind} @ ${part.offset} · ${part.result?.partId===part.id?part.result.decision:"Missing review"}`);
    }
    if(result.verifyResult?.evidence) io.writeOut(JSON.stringify(result.verifyResult.evidence,null,2));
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
