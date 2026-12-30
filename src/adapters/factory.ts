import type { CodexSandboxMode, EnvConfig } from "../config/env.js";
import { DeterministicVerifier } from "../verify/verifier.js";
import { AgyCliAdapter } from "./agyCliAdapter.js";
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
  type SubprocessRunnerFn,
  type Verifier,
} from "./types.js";

export interface CreateAdaptersOptions {
  dryRun?: boolean;
  scenario?: DryRunScenario;
  realVerifier?: Verifier;
  agentConfigs?: PerAgentOverrides;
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

  const plannerModel = options.agentConfigs?.agyPlanner?.model ?? config.agyModel;
  const plannerEffort =
    options.agentConfigs?.agyPlanner?.effort ?? config.agyEffort;
  const reviewerModel =
    options.agentConfigs?.agyReviewer?.model ?? config.agyModel;
  const reviewerEffort =
    options.agentConfigs?.agyReviewer?.effort ?? config.agyEffort;
  const codexModel = options.agentConfigs?.codexWorker?.model ?? config.codexModel;
  const codexEffort =
    options.agentConfigs?.codexWorker?.effort ?? config.codexEffort;

  let agy: AgyAdapter;
  let agyReviewer: AgyAdapter | undefined;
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

    if (
      options.agentConfigs?.agyReviewer ||
      reviewerModel !== plannerModel ||
      reviewerEffort !== plannerEffort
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
  }

  let codex: CodexAdapter;
  if (config.codexMode === "api") {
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
