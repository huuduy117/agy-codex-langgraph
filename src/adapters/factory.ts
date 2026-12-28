import type { EnvConfig } from "../config/env.js";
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
  type Verifier,
} from "./types.js";

export interface CreateAdaptersOptions {
  dryRun?: boolean;
  scenario?: DryRunScenario;
  realVerifier?: Verifier;
}

export function createAdapters(
  config: EnvConfig,
  options: CreateAdaptersOptions = {}
): AdapterBundle {
  const scenario = options.scenario ?? "revise";

  if (options.dryRun) {
    return {
      agy: new MockAgyAdapter({ scenario }),
      codex: new MockCodexAdapter(),
      verifier: new MockVerifier({ scenario }),
    };
  }

  let agy: AgyAdapter;
  if (config.agyMode === "api") {
    throw new UnsupportedAdapterModeError("agy", config.agyMode);
  } else if (config.agyMode === "mock") {
    agy = new MockAgyAdapter({ scenario });
  } else {
    agy = new AgyCliAdapter({
      bin: config.agyBin,
      model: config.agyModel,
      effort: config.agyEffort,
      extraArgs: config.agyExtraArgs,
      timeoutMs: config.agentTimeoutMs,
    });
  }

  let codex: CodexAdapter;
  if (config.codexMode === "api") {
    throw new UnsupportedAdapterModeError("codex", config.codexMode);
  } else if (config.codexMode === "mock") {
    codex = new MockCodexAdapter();
  } else {
    codex = new CodexCliAdapter({
      bin: config.codexBin,
      sandbox: config.codexSandbox,
      approveForMe: config.codexApproveForMe,
      model: config.codexModel,
      effort: config.codexEffort,
      extraArgs: config.codexExtraArgs,
      timeoutMs: config.agentTimeoutMs,
    });
  }

  const verifier =
    options.realVerifier ??
    new DeterministicVerifier({
      verifyCommands: config.verifyCommands,
      verifyTimeoutMs: config.verifyTimeoutMs,
      maxDiffChars: config.maxDiffChars,
      maxErrorTailChars: config.maxErrorTailChars,
    });
  return { agy, codex, verifier };
}
