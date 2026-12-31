import type { CodexSandboxMode, EnvConfig } from "../config/env.js";
import {
  resolveTierAgentConfigs,
  type TaskTier,
  type TierTable,
} from "../config/modelTiers.js";
import { DeterministicVerifier } from "../verify/verifier.js";
import { AgyCliAdapter } from "./agyCliAdapter.js";
import { ClaudeCliAdapter } from "./claudeCliAdapter.js";
import { CodexCliAdapter } from "./codexCliAdapter.js";
import {
  MockAgyAdapter,
  MockCodexAdapter,
  MockVerifier,
  type DryRunScenario,
} from "./mockAdapters.js";
import {
  UnsupportedAdapterModeError,
  type AdapterBundle,
  type AgyAdapter,
  type CodexAdapter,
  type PerAgentOverrides,
  type ReviewerAdapter,
  type SubprocessRunnerFn,
  type Verifier,
} from "./types.js";

export interface CreateAdaptersOptions {
  dryRun?: boolean;
  scenario?: DryRunScenario;
  realVerifier?: Verifier;
  agentConfigs?: PerAgentOverrides;
  tier?: TaskTier;
  modelTiers?: TierTable;
  codexSandbox?: CodexSandboxMode;
  agentTimeoutMs?: number;
  runner?: SubprocessRunnerFn;
}

export function createAdapters(
  config: EnvConfig,
  options: CreateAdaptersOptions = {}
): AdapterBundle {
  const scenario = options.scenario ?? "revise";
  const effectiveTimeoutMs = options.agentTimeoutMs ?? config.agentTimeoutMs;
  const effectiveCodexSandbox = options.codexSandbox ?? config.codexSandbox;

  if (options.dryRun) {
    return {
      agy: new MockAgyAdapter({ scenario }),
      codex: new MockCodexAdapter(),
      verifier: new MockVerifier({ scenario }),
    };
  }

  const effectiveAgentConfigs = resolveTierAgentConfigs(
    options.tier,
    options.agentConfigs,
    options.modelTiers ?? config.modelTiers,
    config
  );
  const plannerModel = effectiveAgentConfigs.agyPlanner?.model ?? config.agyModel;
  const plannerEffort =
    effectiveAgentConfigs.agyPlanner?.effort ?? config.agyEffort;
  const reviewerModel =
    effectiveAgentConfigs.agyReviewer?.model ?? config.agyModel;
  const reviewerEffort =
    effectiveAgentConfigs.agyReviewer?.effort ?? config.agyEffort;
  const codexModel = effectiveAgentConfigs.codexWorker?.model ?? config.codexModel;
  const codexEffort =
    effectiveAgentConfigs.codexWorker?.effort ?? config.codexEffort;

  let agy: AgyAdapter;
  let agyReviewer: ReviewerAdapter | undefined;
  if (config.agyMode === "api") {
    throw new UnsupportedAdapterModeError("agy", config.agyMode);
  } else if (config.agyMode === "mock") {
    agy = new MockAgyAdapter({ scenario });
  } else {
    agy = new AgyCliAdapter(
      {
        bin: config.agyBin,
        offload:true,
        model: plannerModel,
        effort: plannerEffort,
        extraArgs: config.agyExtraArgs,
        timeoutMs: effectiveTimeoutMs,
      },
      options.runner
    );
  }

  if (config.reviewerRuntime === "claude") {
    agyReviewer = new ClaudeCliAdapter(
      {
        bin: config.claudeBin,
        model: effectiveAgentConfigs.agyReviewer?.model ?? config.claudeModel,
        effort: effectiveAgentConfigs.agyReviewer?.effort ?? config.claudeEffort,
        extraArgs: config.claudeExtraArgs,
        timeoutMs: effectiveTimeoutMs,
      },
      options.runner
    );
  } else if (config.reviewerRuntime === "codex") {
    agyReviewer = new CodexCliAdapter(
      {
        bin: config.codexBin,
        sandbox: "read-only",
        approveForMe: false,
        model: effectiveAgentConfigs.agyReviewer?.model ?? config.codexModel,
        effort: effectiveAgentConfigs.agyReviewer?.effort ?? config.codexEffort,
        extraArgs: config.codexExtraArgs,
        timeoutMs: effectiveTimeoutMs,
      },
      options.runner
    );
  } else if (
    config.agyMode === "cli" &&
    (effectiveAgentConfigs.agyReviewer ||
      reviewerModel !== plannerModel ||
      reviewerEffort !== plannerEffort)
  ) {
    agyReviewer = new AgyCliAdapter(
      {
        bin: config.agyBin,
        offload:true,
        model: reviewerModel,
        effort: reviewerEffort,
        extraArgs: config.agyExtraArgs,
        timeoutMs: effectiveTimeoutMs,
      },
      options.runner
    );
  }

  let codex: CodexAdapter;
  if (config.workerRuntime === "claude") {
    codex = new ClaudeCliAdapter(
      {
        bin: config.claudeBin,
        model: effectiveAgentConfigs.codexWorker?.model ?? config.claudeModel,
        effort: effectiveAgentConfigs.codexWorker?.effort ?? config.claudeEffort,
        extraArgs: config.claudeExtraArgs,
        timeoutMs: effectiveTimeoutMs,
      },
      options.runner
    );
  } else if (config.codexMode === "api") {
    throw new UnsupportedAdapterModeError("codex", config.codexMode);
  } else if (config.codexMode === "mock") {
    codex = new MockCodexAdapter();
  } else {
    codex = new CodexCliAdapter(
      {
        bin: config.codexBin,
        sandbox: effectiveCodexSandbox,
        approveForMe: config.codexApproveForMe,
        model: codexModel,
        effort: codexEffort,
        extraArgs: config.codexExtraArgs,
        timeoutMs: effectiveTimeoutMs,
      },
      options.runner
    );
  }

  const verifier =
    options.realVerifier ??
    new DeterministicVerifier({
      offload:true,
      gates:config.gates,
      verifyCommands: config.verifyCommands,
      verifyTimeoutMs: config.verifyTimeoutMs,
      maxDiffChars: config.maxDiffChars,
      maxErrorTailChars: config.maxErrorTailChars,
    });
  return { agy, agyReviewer, codex, verifier };
}
