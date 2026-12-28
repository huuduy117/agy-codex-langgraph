# AGY + Codex Multi-Agent Workflow (LangGraph.js) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a TypeScript (strict ESM) LangGraph.js multi-agent workflow orchestrating AGY (`agy_planner`, `agy_reviewer`), Codex (`codex_worker`), a deterministic Git/command verifier (`verify_node`), and Human-in-the-Loop `interrupt()` gates with Windows-safe subprocess execution, `MemorySaver` persistence, `--dry-run` mocks, and full automated tests.

**Architecture:** Decoupled layered TypeScript ESM package with a central `Annotation.Root` + Zod state, a `SubprocessRunner` (`shell: false`, `stdin` EOF closure, `taskkill /T /F` tree cleanup) wrapped by `AgyCliAdapter` / `CodexCliAdapter` / Mock adapters + `SchemaEnforcer` (max 2 schema retries), a deterministic Git `-z` + SHA-256 `WorkspaceGuard` & scoped-diff `DeterministicVerifier`, 6 pure/telemetry-wrapped LangGraph nodes, and a single-process interactive CLI.

**Tech Stack:** Node.js `v26.14.0`, `npm 11.21.3`, TypeScript 5.x (strict ESM, `NodeNext`), `@langchain/langgraph` (`>=1.1`), `@langchain/langgraph-checkpoint`, `zod` v4 (`z.toJSONSchema`), `vitest`, `tsx`, Git `2.56.1`.

**Spec:** [2026-12-28-agy-codex-langgraph-design.md](file:///C:/Workspace/Dev/agy-codex-langgraph/docs/superpowers/specs/2026-12-28-agy-codex-langgraph-design.md)

## Global Constraints

- Workspace root: `C:\Workspace\Dev\agy-codex-langgraph` (ESM `"type": "module"`, TypeScript `strict: true`, `moduleResolution: "NodeNext"`).
- Package manager & runtime: `npm` on Node `v26.14.0` (Windows `win32`). Verify `zod` v4 + `@langchain/langgraph` peer-dependency & type compatibility in Task 1 before writing application modules.
- Real CLI binary contracts: `agy.EXE 1.6.1` (`--print --output-format json --json-schema <file> --disable-slash-commands --mode plan`, `cwd: repoPath`, prompt via `stdin`); `codex.exe 0.180.0` (`exec -C <repoPath> -s <sandbox> --ephemeral --color never --output-schema <file> -o <file> --json [-]`, no `--full-auto`, schema retry forces `-s read-only` and omits `--approve-for-me`). Override via `AGY_BIN` / `CODEX_BIN`.
- Subprocess safety: Always `shell: false` (resolve npm/Node `.cmd` shims to `process.execPath` + JS script; reject unknown `.cmd`/`.bat`). Always call `child.stdin.end()` immediately after writing prompt (or `stdio: ["ignore", "pipe", "pipe"]` when no stdin). Kill process tree on timeout/abort (`taskkill /pid <pid> /T /F` on `win32`). Create temp files in per-run `os.tmpdir()` directories and remove in `finally` with retries.
- Schema enforcement: Retry ONLY JSON parse / Zod validation errors up to `maxRetries = 2` (3 total attempts) with formatted Zod feedback; throw `SchemaValidationError` when exhausted. Never retry timeouts or non-zero exits.
- Guardrails: `PlanSchema.allowedFiles` rejects absolute paths, `..`, and glob chars (`*`, `?`), normalizes `\` → `/` and strips `./`. `WorkspaceGuard` uses `git status --porcelain=v1 -uall -z` + SHA-256 working-tree hash + staged blob hash + `HEAD` commit captured once before iteration 1. `DeterministicVerifier` scopes `git diff` strictly to `changedFiles`, caps `diff` at `24_000` chars and `rawErrorTail` tail at `8_000` chars.
- StateGraph & HITL: `human_plan_gate` and `human_escalation` perform zero side effects before `interrupt()` and never swallow LangGraph interrupt exceptions. Conditional edge after `agy_reviewer` checks `review.decision === "APPROVE" && verifyResult.passed === true` FIRST. `EscalationResumeSchema.addAllowedFiles` uses union/append semantics.
- v1 scope: Full CLI mode + Mock mode (`--dry-run`, single-process interactive on `MemorySaver`); HTTP API mode (`AGY_MODE=api`, `CODEX_MODE=api`) and SQLite/Postgres checkpointers expose clean v2 extension hooks throwing actionable errors.

## Review Focus

1. **Unborn Git repository (`git init` with 0 commits):** `captureBaseline` must store `headCommit: null` (not crash on `git rev-parse HEAD` exit 128), and `verifier.ts` must fall back to `git diff -- <files>` + `git diff --cached -- <files>`. *(Pinned in Task 5 `tests/verify/workspaceGuard.test.ts`.)*
2. **Early child exit causing `EPIPE` on `child.stdin.write()`:** A fast-failing CLI binary must return `{ exitCode, stderr }` cleanly without crashing Node with an unhandled `EPIPE` event. *(Pinned in Task 3 `tests/adapters/subprocess.test.ts`.)*
3. **Git rename/copy records (`R`/`C`) in `git status --porcelain=v1 -uall -z`:** NUL-delimited renames emit two paths (`XY new\0old\0`); both paths must be parsed and checked against `plan.allowedFiles`. *(Pinned in Task 5 `tests/verify/workspaceGuard.test.ts`.)*
4. **Malformed HITL resume payloads (`Command({ resume })`):** Passing glob paths in `human_plan_gate` `edit` or empty `instructions` in `human_escalation` `continue` must throw a Zod validation error rather than corrupting state. *(Pinned in Task 7 `tests/graph/workflowGraph.test.ts`.)*
5. **Pre-existing dirty file diff isolation + `codex_worker` runtime failure still audited by `verify_node`:** A huge pre-existing dirty file outside `allowedFiles` must never appear in `state.diff`, and if `codex_worker` times out or exits non-zero, it must record `codexResult.status = "FAILED"` and continue to `verify_node` so partial out-of-scope edits on disk are still caught. *(Pinned in Task 5 `tests/verify/workspaceGuard.test.ts` & Task 7 `tests/graph/workflowGraph.test.ts`.)*

---

### Task 1: Project Scaffolding, Dependency Compatibility Check & Env Config

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `vitest.config.ts`
- Create: `.gitignore`
- Create: `.env.example`
- Create: `src/config/env.ts`
- Test: `tests/config/env.test.ts`

**Interfaces:**
- Consumes: Node built-ins, `zod`
- Produces:
  - `EnvConfig` type and `loadEnvConfig(env?: NodeJS.ProcessEnv): EnvConfig` in `src/config/env.ts`
  - `parseVerifyCommands(raw: string): string[]` in `src/config/env.ts`

- [ ] **Step 1: Initialize Git repo & project config files (`package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `.env.example`)**

Create `package.json` (`"type": "module"`, scripts: `typecheck: "tsc --noEmit"`, `build: "tsc"`, `test: "vitest run"`, `test:watch: "vitest"`, `cli: "tsx src/cli.ts"`, `dry-run: "tsx src/cli.ts --dry-run"`), `tsconfig.json` (`strict: true`, `target: "ES2023"`, `module: "NodeNext"`, `moduleResolution: "NodeNext"`, `outDir: "dist"`, `rootDir: "src"`, `exactOptionalPropertyTypes: false`, `noUncheckedIndexedAccess: true`), `vitest.config.ts`, `.gitignore` (`node_modules/`, `dist/`, `.env`, `coverage/`), and `.env.example` matching every key in Spec Section 11 (including `CODEX_EFFORT`).

- [ ] **Step 2: Install dependencies and verify `zod` v4 + `@langchain/langgraph` peer-dependency & TypeScript compatibility**

Run:
```powershell
git init
npm install @langchain/langgraph @langchain/langgraph-checkpoint zod
npm install -D typescript vitest tsx @types/node
npm ls --depth=0
node -e "import('zod').then(async ({z}) => { const lg = await import('@langchain/langgraph'); console.log('zod.toJSONSchema:', typeof z.toJSONSchema, 'Annotation:', typeof lg.Annotation, 'MemorySaver:', typeof lg.MemorySaver, 'Command:', typeof lg.Command, 'interrupt:', typeof lg.interrupt); })"
```
Expected: `npm install` exits 0 with no peer-dependency conflicts; `npm ls --depth=0` exits 0; smoke script prints `function` for `z.toJSONSchema`, `Annotation`, `MemorySaver`, `Command`, `interrupt`. (If `npm install` reports a Zod v4 peer conflict with `@langchain/langgraph`, resolve cleanly via pinned compatible version or `"overrides": { "zod": "$zod" }` and re-verify before proceeding.)

- [ ] **Step 3: Write failing tests for env config parsing (`tests/config/env.test.ts`)**

```ts
import { describe, expect, it } from "vitest";
import { loadEnvConfig, parseVerifyCommands } from "../../src/config/env.js";

describe("env config", () => {
  it("loads spec defaults when env is empty", () => {
    const cfg = loadEnvConfig({});
    expect(cfg.agyMode).toBe("cli");
    expect(cfg.codexMode).toBe("cli");
    expect(cfg.agyBin).toBe("agy");
    expect(cfg.codexBin).toBe("codex");
    expect(cfg.codexSandbox).toBe("workspace-write");
    expect(cfg.codexApproveForMe).toBe(false);
    expect(cfg.codexEffort).toBeUndefined();
    expect(cfg.agentTimeoutMs).toBe(180_000);
    expect(cfg.verifyTimeoutMs).toBe(120_000);
    expect(cfg.maxIterations).toBe(3);
    expect(cfg.maxHistoryEntries).toBe(20);
    expect(cfg.maxDiffChars).toBe(24_000);
    expect(cfg.maxErrorTailChars).toBe(8_000);
    expect(cfg.verifyCommands).toEqual(["npm run typecheck", "npm test"]);
  });

  it("parses CODEX_EFFORT, AGY_BIN, CODEX_BIN and JSON array VERIFY_COMMANDS", () => {
    const cfg = loadEnvConfig({
      AGY_BIN: "C:\\tools\\agy.EXE",
      CODEX_BIN: "C:\\tools\\codex.exe",
      CODEX_EFFORT: "high",
      CODEX_APPROVE_FOR_ME: "true",
      VERIFY_COMMANDS: '["npm run lint", "npm test -- --run"]',
    });
    expect(cfg.agyBin).toBe("C:\\tools\\agy.EXE");
    expect(cfg.codexBin).toBe("C:\\tools\\codex.exe");
    expect(cfg.codexEffort).toBe("high");
    expect(cfg.codexApproveForMe).toBe(true);
    expect(cfg.verifyCommands).toEqual(["npm run lint", "npm test -- --run"]);
  });

  it("splits && outside quotes without breaking quoted arguments", () => {
    expect(parseVerifyCommands('node -e "console.log(\'a && b\')" && npm test')).toEqual([
      'node -e "console.log(\'a && b\')"',
      "npm test",
    ]);
  });
});
```

- [ ] **Step 4: Run test to verify it fails**

Run: `npx vitest run tests/config/env.test.ts`
Expected: FAIL because `src/config/env.ts` does not exist yet.

- [ ] **Step 5: Implement `src/config/env.ts`**

Define Zod schema for all Spec Section 11 env vars (trimming empty strings to `undefined` for optional fields like `AGY_MODEL`, `AGY_EFFORT`, `CODEX_MODEL`, `CODEX_EFFORT`, `AGY_EXTRA_ARGS`, `CODEX_EXTRA_ARGS`), `parseVerifyCommands(raw: string): string[]` supporting JSON string array or quote-aware `&&` splitting, and `loadEnvConfig(env = process.env): EnvConfig`.

- [ ] **Step 6: Run tests and typecheck to verify pass**

Run: `npx vitest run tests/config/env.test.ts; npm run typecheck`
Expected: PASS (all tests green, 0 TypeScript errors).

- [ ] **Step 7: Commit**

```powershell
git add package.json package-lock.json tsconfig.json vitest.config.ts .gitignore .env.example src/config/env.ts tests/config/env.test.ts docs/superpowers/specs/2026-12-28-agy-codex-langgraph-design.md docs/superpowers/plans/2026-12-28-agy-codex-langgraph.md
git commit -m "chore: scaffold langgraph workflow package and env config"
```

---

### Task 2: Central State Schemas, Path Normalization & LangGraph `Annotation.Root`

**Files:**
- Create: `src/state/schemas.ts`
- Create: `src/state/workflowState.ts`
- Test: `tests/state/workflowState.test.ts`

**Interfaces:**
- Consumes: `zod`, `@langchain/langgraph` (`Annotation`)
- Produces:
  - `normalizeRelativeRepoPath(input: string): string` (throws on absolute path, `..` traversal, `*`, `?`, empty)
  - `mergeAllowedFiles(existing: string[], additions: string[]): string[]` (deduplicated union preserving normalized order)
  - Schemas & inferred types: `WorkflowStatusSchema` / `WorkflowStatus`, `PlanSchema` / `Plan`, `CodexExecutionSchema` / `CodexExecution`, `VerifyResultSchema` / `VerifyResult`, `ReviewSchema` / `Review`, `HistoryEntrySchema` / `HistoryEntry`, `WorkspaceFileEntry`, `WorkspaceSnapshot`, `PlanGateResumeSchema` / `PlanGateResume`, `EscalationResumeSchema` / `EscalationResume`
  - `createWorkflowState(maxHistoryEntries?: number)` and default `WorkflowStateAnnotation` + `WorkflowState` / `WorkflowStateUpdate` types in `src/state/workflowState.ts`

- [ ] **Step 1: Write failing tests (`tests/state/workflowState.test.ts`)**

```ts
import { describe, expect, it } from "vitest";
import {
  EscalationResumeSchema,
  PlanGateResumeSchema,
  PlanSchema,
  mergeAllowedFiles,
  normalizeRelativeRepoPath,
} from "../../src/state/schemas.js";
import { createWorkflowState } from "../../src/state/workflowState.js";

describe("state schemas & path normalization", () => {
  it("normalizes Windows separators and leading ./ in allowedFiles", () => {
    const plan = PlanSchema.parse({
      steps: ["Update handler"],
      allowedFiles: [".\\src\\api\\handler.ts", "./src/api/types.ts"],
      acceptanceCriteria: ["Typecheck passes"],
    });
    expect(plan.allowedFiles).toEqual(["src/api/handler.ts", "src/api/types.ts"]);
  });

  it("rejects absolute paths, parent traversal, and glob characters (*, ?) in allowedFiles", () => {
    for (const bad of ["C:\\repo\\a.ts", "/etc/passwd", "\\\\server\\share\\a.ts", "../secret.ts", "src/../../a.ts", "src/*.ts", "src/file?.ts"]) {
      expect(() => normalizeRelativeRepoPath(bad)).toThrow();
      expect(PlanSchema.safeParse({ steps: ["s"], allowedFiles: [bad], acceptanceCriteria: ["c"] }).success).toBe(false);
    }
  });

  it("unions and deduplicates addAllowedFiles without overwriting existing paths", () => {
    expect(mergeAllowedFiles(["src/a.ts"], ["./src\\a.ts", "src/b.ts"])).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("validates HITL resume payloads strictly", () => {
    expect(PlanGateResumeSchema.safeParse({ action: "edit", plan: { steps: ["s"], allowedFiles: ["src/*.ts"], acceptanceCriteria: ["c"] } }).success).toBe(false);
    expect(EscalationResumeSchema.parse({ action: "continue", instructions: "Try X" })).toMatchObject({
      action: "continue",
      instructions: "Try X",
      extraIterations: 1,
    });
    expect(EscalationResumeSchema.safeParse({ action: "continue", instructions: "" }).success).toBe(false);
  });
});

describe("WorkflowState reducers", () => {
  it("appends and trims history to maxHistoryEntries keeping newest entries", () => {
    const State = createWorkflowState(3);
    const reducer = State.spec.history.operator;
    const mk = (i: number) => ({
      timestamp: `2026-12-28T00:00:0${i}Z`,
      node: `node_${i}`,
      iteration: i,
      durationMs: 10,
      status: "CODING" as const,
      summary: `step ${i}`,
    });
    let acc = reducer([], [mk(1), mk(2)]);
    acc = reducer(acc, [mk(3), mk(4)]);
    expect(acc.map((e) => e.node)).toEqual(["node_2", "node_3", "node_4"]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/state/workflowState.test.ts`
Expected: FAIL because `src/state/schemas.ts` and `src/state/workflowState.ts` do not exist.

- [ ] **Step 3: Implement `src/state/schemas.ts` and `src/state/workflowState.ts`**

- In `src/state/schemas.ts`: implement `normalizeRelativeRepoPath` (reject empty, leading `/` or `\`, drive letter `/^[A-Za-z]:/`, `..` segments, `*`, `?`; replace `\` with `/`, strip leading `./` repeatedly, collapse duplicate `/`), `AllowedFilePathSchema` using `.transform(...)`, all Zod schemas from Spec Section 5.1, `mergeAllowedFiles`, and `PlanGateResumeSchema` / `EscalationResumeSchema` (`extraIterations` defaulting to `1`, integer `>= 1`; `addAllowedFiles` optional array of `AllowedFilePathSchema`).
- In `src/state/workflowState.ts`: implement `createWorkflowState(maxHistoryEntries = 20)` using `Annotation.Root({...})` with exact fields/defaults from Spec Section 5.2 and history trim reducer `(prev, next) => [...prev, ...next].slice(-maxHistoryEntries)`.

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `npx vitest run tests/state/workflowState.test.ts; npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add src/state/schemas.ts src/state/workflowState.ts tests/state/workflowState.test.ts
git commit -m "feat(state): add Zod schemas, path guard normalization, and LangGraph Annotation state"
```

---

### Task 3: Windows-Safe Subprocess Runner, Temp Run Dir & Schema Enforcer

**Files:**
- Create: `src/adapters/tempFiles.ts`
- Create: `src/adapters/subprocess.ts`
- Create: `src/adapters/schemaEnforcer.ts`
- Test: `tests/adapters/subprocess.test.ts`
- Test: `tests/adapters/schemaEnforcer.test.ts`

**Interfaces:**
- Consumes: Node `child_process`, `fs/promises`, `os`, `path`, `crypto`, `zod`
- Produces:
  - `withTempRunDir<T>(prefix: string, fn: (dir: string) => Promise<T>): Promise<T>` in `src/adapters/tempFiles.ts`
  - `UnsupportedWindowsShimError`, `SubprocessExecutionError`, `SubprocessResult`, `SubprocessOptions`, `ResolvedCommand`, `resolveExecutable(command: string, env?: NodeJS.ProcessEnv): Promise<ResolvedCommand>`, `tokenizeCommand(commandLine: string): string[]`, `runSubprocess(options: SubprocessOptions): Promise<SubprocessResult>` in `src/adapters/subprocess.ts`
  - `SchemaValidationError`, `toStrictJsonSchema(schema: z.ZodType): Record<string, unknown>`, `extractJsonCandidate(raw: unknown): unknown`, `runWithSchemaRetry<T>(options: SchemaRetryOptions<T>): Promise<T>` in `src/adapters/schemaEnforcer.ts`

- [ ] **Step 1: Write failing tests (`tests/adapters/subprocess.test.ts` & `tests/adapters/schemaEnforcer.test.ts`)**

In `tests/adapters/subprocess.test.ts`:
- `kills full process tree on timeout (no surviving grandchild)`: spawn `process.execPath` child that spawns a detached/child grandchild writing its PID to a temp file and sleeping 30s; run `runSubprocess` with `timeoutMs: 400`; assert `result.timedOut === true` and verify grandchild PID is dead (`process.kill(grandchildPid, 0)` throws `ESRCH`) after a short settle delay.
- `handles EPIPE cleanly when child exits immediately before stdin finishes`: spawn `process.execPath` running `-e "process.exit(1)"` while passing a `256 KB` `stdin` payload; assert `runSubprocess` resolves with `{ exitCode: 1 }` and does NOT reject with unhandled `EPIPE`.
- `closes stdin immediately (child.stdin.end) so stdin-reading child never hangs`: spawn `process.execPath` reading stdin to EOF and printing byte count; assert `exitCode === 0` and exact byte count.
- `resolves npm.cmd shim to node.exe without shell:true and rejects non-node .cmd files`: create a dummy non-node `.cmd` in temp dir, assert `resolveExecutable` throws `UnsupportedWindowsShimError` on `win32`; assert `resolveExecutable("npm")` on `win32` returns `{ executable: process.execPath, prefixArgs: [expect.stringMatching(/npm-cli\.js$/i)] }`.
- `withTempRunDir cleans up directory on both success and thrown error`: verify directory exists inside callback and does NOT exist after callback resolves or throws.

In `tests/adapters/schemaEnforcer.test.ts`:
- `retries up to 2 times on JSON/Zod failure with formatted feedback and succeeds on 3rd attempt`: mock `invoke` returning `"not json"`, then `'{"steps": []}'`, then valid `Plan` JSON; assert `invoke` called 3 times, attempt 2 & 3 received Zod/parse error feedback, final return equals parsed `Plan`.
- `throws SchemaValidationError after exhausting 2 retries (3 attempts)`.
- `does NOT retry non-schema infrastructure errors (e.g., SubprocessExecutionError timeout/non-zero exit)`: assert `invoke` called exactly 1 time and error propagates unchanged.
- `extractJsonCandidate handles direct object, markdown json fence, and prose wrapping a JSON object`.
- `toStrictJsonSchema sets additionalProperties: false and complete required arrays on nested object schemas`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/adapters/subprocess.test.ts tests/adapters/schemaEnforcer.test.ts`
Expected: FAIL because implementation files do not exist.

- [ ] **Step 3: Implement `tempFiles.ts`, `subprocess.ts`, and `schemaEnforcer.ts`**

- `tempFiles.ts`: `withTempRunDir` creates `path.join(os.tmpdir(), \`agy-codex-${prefix}-${randomUUID()}\`)`, executes `fn(dir)`, and deletes in `finally` with `rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })`.
- `subprocess.ts`:
  - `resolveExecutable`: handles explicit paths & `PATH`/`PATHEXT` lookup. On `win32`, if resolved file ends in `.cmd`/`.bat`, inspect file text for standard Node/npm shim target (`npm-cli.js`, `npx-cli.js`, or `"%~dp0\...\*.js|cjs|mjs"`), verify resolved JS path exists on disk, and return `{ executable: process.execPath, prefixArgs: [scriptPath] }`; otherwise throw `UnsupportedWindowsShimError`.
  - `runSubprocess`: uses `spawn(resolved.executable, [...resolved.prefixArgs, ...args], { cwd, env, shell: false, windowsHide: true, stdio: stdin !== undefined ? ["pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"] })`. When `stdin !== undefined`: attach `child.stdin.on("error", () => {})` (absorbs `EPIPE` on early exit), write UTF-8 `stdin`, and immediately call `child.stdin.end()`. Cap buffered `stdout` & `stderr` at `maxOutputBytes` (default `2 * 1024 * 1024`). On timeout or `AbortSignal`: on `win32`, run `spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { shell: false, windowsHide: true })` and await process exit (up to `3000ms`); on POSIX, kill process group `SIGTERM` then `SIGKILL`.
  - `tokenizeCommand`: quote-aware argument splitter (handles single/double quotes without shell).
- `schemaEnforcer.ts`:
  - `toStrictJsonSchema`: calls `z.toJSONSchema(schema)` (stripping `$schema` if needed or keeping standard Draft 2020-12 / draft-07 compatible structure), recursively ensures every object schema with `properties` has `additionalProperties: false` and `required: Object.keys(properties)`.
  - `extractJsonCandidate`: handles non-null object directly, raw `JSON.parse`, ```` ```json ... ``` ```` fence, and balanced `{ ... }` scanner (last complete top-level JSON object).
  - `runWithSchemaRetry`: loops `attempt = 0..maxRetries` (default `maxRetries = 2`); only catches `SchemaParseAttemptError` (JSON parse or `schema.safeParse` failure); passes `retryFeedback` containing formatted Zod issues to subsequent attempts; throws `SchemaValidationError` when exhausted.

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `npx vitest run tests/adapters/subprocess.test.ts tests/adapters/schemaEnforcer.test.ts; npm run typecheck`
Expected: PASS (all tests including Windows grandchild tree-kill and EPIPE tests green).

- [ ] **Step 5: Commit**

```powershell
git add src/adapters/tempFiles.ts src/adapters/subprocess.ts src/adapters/schemaEnforcer.ts tests/adapters/subprocess.test.ts tests/adapters/schemaEnforcer.test.ts
git commit -m "feat(adapters): add Windows-safe SubprocessRunner, TempRunDir, and SchemaEnforcer"
```

---

### Task 4: Adapter Interfaces, CLI Wrappers (`AgyCliAdapter`, `CodexCliAdapter`), Mock Adapters & Factory

**Files:**
- Create: `src/adapters/types.ts`
- Create: `src/adapters/agyCliAdapter.ts`
- Create: `src/adapters/codexCliAdapter.ts`
- Create: `src/adapters/mockAdapters.ts`
- Create: `src/adapters/factory.ts`
- Test: `tests/adapters/cliAdapters.test.ts`

**Interfaces:**
- Consumes: `src/config/env.ts`, `src/state/schemas.ts`, `src/adapters/subprocess.ts`, `src/adapters/tempFiles.ts`, `src/adapters/schemaEnforcer.ts`
- Produces:
  - `AgyAdapter`, `CodexAdapter`, `Verifier`, `PlanRequest`, `ReviewRequest`, `CodexExecuteRequest`, `VerifyRequest`, `AdapterBundle`, `AdapterMode`, `UnsupportedAdapterModeError` in `src/adapters/types.ts`
  - `AgyCliAdapter` in `src/adapters/agyCliAdapter.ts`
  - `CodexCliAdapter` in `src/adapters/codexCliAdapter.ts`
  - `MockAgyAdapter`, `MockCodexAdapter`, `MockVerifier`, `DryRunScenario` in `src/adapters/mockAdapters.ts`
  - `createAdapters(config: EnvConfig, options?: { dryRun?: boolean; scenario?: DryRunScenario; realVerifier?: Verifier }): AdapterBundle` in `src/adapters/factory.ts`

- [ ] **Step 1: Write failing tests (`tests/adapters/cliAdapters.test.ts`)**

Test with lightweight Node fake CLI scripts (invoked via a tiny `.cmd` npm-style shim or directly via injected `runSubprocess` runner, plus a real-subprocess test using `process.execPath` to verify `os.tmpdir()` cleanup!):
- `AgyCliAdapter.plan`:
  - Passes `cwd: input.repoPath`, `--print`, `--output-format`, `json`, `--json-schema`, `<tmpDir>/schema.json`, `--disable-slash-commands`, `--mode`, `plan`.
  - Prompt sent via `stdin` explicitly instructs AGY to return concrete relative file paths only and forbid `*`/`?` globs.
  - Parses AGY JSON envelope `{ status: "SUCCESS", structured_output: { steps, allowedFiles, acceptanceCriteria } }`, falls back to `envelope.response` when `structured_output` is absent, and throws `SubprocessExecutionError` when `envelope.status !== "SUCCESS"`.
  - Cleans up temp run dir in `os.tmpdir()` on both success and failure.
- `CodexCliAdapter.execute`:
  - Attempt 0 passes `exec`, `-C`, `<repoPath>`, `-s`, `workspace-write`, `--ephemeral`, `--color`, `never`, `--output-schema`, `<tmp>/schema.json`, `-o`, `<tmp>/last-message.json`, `--json`, optional `--approve-for-me` / `--model` / `--effort`, and trailing `-`.
  - Reads JSON from `-o <tmp>/last-message.json` (and falls back to `--json` JSONL events if `-o` file is missing/empty).
  - When attempt 0 exits 0 with malformed JSON, attempt 1 (schema retry) **forces `-s read-only` and omits `--approve-for-me`** even when config has `codexSandbox: "workspace-write"` and `codexApproveForMe: true`, and succeeds when attempt 1 returns valid JSON.
  - Does NOT retry when Codex exits non-zero or times out (throws `SubprocessExecutionError` after 1 call) and still removes `<tmpRunDir>`.
- `createAdapters`:
  - Throws `UnsupportedAdapterModeError` when `AGY_MODE=api` or `CODEX_MODE=api`.
  - Returns Mock adapters when `dryRun: true` or mode is `"mock"`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/adapters/cliAdapters.test.ts`
Expected: FAIL because adapter files do not exist.

- [ ] **Step 3: Implement `types.ts`, `agyCliAdapter.ts`, `codexCliAdapter.ts`, `mockAdapters.ts`, and `factory.ts`**

- `agyCliAdapter.ts`: implements `plan()` and `review()` using `withTempRunDir("agy", ...)` + `runWithSchemaRetry({ maxRetries: 2 })`, writing strict JSON Schema to `<dir>/schema.json`, running `agyBin` with `cwd: input.repoPath` and prompt on `stdin`, unwrapping AGY JSON envelope (`structured_output` → `response` → raw stdout).
- `codexCliAdapter.ts`: implements `execute()` using `withTempRunDir("codex", ...)` + `runWithSchemaRetry({ maxRetries: 2 })`. On `attempt === 0`: uses configured `codexSandbox` and optional `--approve-for-me`. On `attempt > 0`: **forces `-s read-only`, omits `--approve-for-me`**, and sends schema-repair prompt instructing Codex not to modify files and only output valid JSON summary. Reads `-o <dir>/last-message.json`, falls back to parsing `--json` JSONL stdout. On `timedOut` or `exitCode !== 0`, throws `SubprocessExecutionError` (never retried by `SchemaEnforcer`).
- `mockAdapters.ts`: provides `MockAgyAdapter`, `MockCodexAdapter`, `MockVerifier` supporting both preset `DryRunScenario` (`"approve" | "revise" | "escalate"`) and scriptable callback/queue overrides for integration tests.
- `factory.ts`: wires `cli` | `mock` | `api` (`UnsupportedAdapterModeError`).

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `npx vitest run tests/adapters/cliAdapters.test.ts; npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add src/adapters/types.ts src/adapters/agyCliAdapter.ts src/adapters/codexCliAdapter.ts src/adapters/mockAdapters.ts src/adapters/factory.ts tests/adapters/cliAdapters.test.ts
git commit -m "feat(adapters): implement AGY/Codex CLI wrappers, mock adapters, and factory"
```

---

### Task 5: Git Workspace Guardrail (`-z` + SHA-256) & Deterministic Verifier

**Files:**
- Create: `src/verify/workspaceGuard.ts`
- Create: `src/verify/verifier.ts`
- Test: `tests/verify/workspaceGuard.test.ts`

**Interfaces:**
- Consumes: `src/state/schemas.ts`, `src/adapters/subprocess.ts`, `src/adapters/types.ts` (`Verifier`)
- Produces:
  - `parseGitStatusPorcelainZ(stdout: string): ParsedGitStatusEntry[]` in `src/verify/workspaceGuard.ts`
  - `WorkspaceGuardInspection` (`changedFiles`, `outOfScopeFiles`, `headChanged`, `untrackedChangedFiles`), `WorkspaceGuard` class (`captureBaseline(repoPath)`, `inspectChanges(repoPath, baseline, allowedFiles)`) in `src/verify/workspaceGuard.ts`
  - `DeterministicVerifier` class implementing `Verifier` (`captureBaseline`, `verify`) and `truncateStart` / `truncateTail` helpers in `src/verify/verifier.ts`

- [ ] **Step 1: Write failing tests against real temp Git repos (`tests/verify/workspaceGuard.test.ts`)**

Create helper initializing real temporary Git repos in `os.tmpdir()` (cleaned up in `afterEach`):
- `parses NUL-delimited Unicode & space paths accurately`: create `thư mục/tệp mẫu.ts`, verify `inspectChanges` reports `"thư mục/tệp mẫu.ts"` cleanly and passes when in `allowedFiles`.
- `passes when a pre-existing dirty file outside allowedFiles is untouched`: dirty `outside.txt` before `captureBaseline`, edit only `allowed.ts`, assert `outOfScopeFiles` is `[]` and `changedFiles` is `["allowed.ts"]`.
- `fails when Codex overwrites a pre-existing dirty file outside allowedFiles (SHA-256 detection)`: dirty `outside.txt` with `"v1"`, run `captureBaseline`, overwrite `outside.txt` with `"v2"`, assert `outOfScopeFiles` contains `"outside.txt"`.
- `fails on untracked new file outside allowedFiles` and `fails on git rename/copy (R) touching a path outside allowedFiles` (`git mv outside.txt allowed.ts` must report `"outside.txt"` in `outOfScopeFiles`).
- `handles unborn Git repository (0 commits) without crashing`: in fresh `git init` repo with no commits, `captureBaseline` sets `headCommit: null`, and `DeterministicVerifier.verify` collects diff without error.
- `scopes git diff strictly to changedFiles (excludes huge pre-existing dirty file from diff budget)`: create a 15,000-char pre-existing dirty file `dirty-huge.txt` before `captureBaseline`, edit `allowed.ts` by 1 line, run `DeterministicVerifier.verify`; assert `diff` contains `allowed.ts` and does NOT contain `dirty-huge.txt` content.
- `truncates diff at maxDiffChars and rawErrorTail at maxErrorTailChars (keeping tail)`: verify truncation footers and exact tail retention when verify command fails; verify guardrail violation skips verify commands and sets `exitCode: 2`, `passed: false`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/verify/workspaceGuard.test.ts`
Expected: FAIL because `src/verify/workspaceGuard.ts` and `src/verify/verifier.ts` do not exist.

- [ ] **Step 3: Implement `src/verify/workspaceGuard.ts` and `src/verify/verifier.ts`**

- `workspaceGuard.ts`:
  - `parseGitStatusPorcelainZ`: splits on `\0`, handles 2-token `R`/`C` rename/copy entries emitting both target and source paths.
  - `captureBaseline`: runs `git rev-parse HEAD` (`null` on non-zero/unborn repo), `git status --porcelain=v1 -uall -z`, and `git ls-files -s -z` for staged blob hashes; computes `sha256` of working-tree bytes (or symlink target) for every dirty entry.
  - `inspectChanges`: compares current `HEAD` and current entries against `baseline` (added, changed `statusCode`/`exists`/`workingSha256`/`stagedBlobHash`, or disappeared from dirty set). Compares against normalized `allowedFiles` (case-insensitive on `win32`).
- `verifier.ts`:
  - Runs `guard.inspectChanges(...)`.
  - Collects diff **strictly for `changedFiles`**: if `changedFiles.length === 0`, `diff = ""`; otherwise runs `git diff HEAD -- ...changedFiles` (or `git diff -- ...changedFiles` + `git diff --cached -- ...changedFiles` when `baseline.headCommit === null`) plus capped UTF-8 preview blocks for new untracked text files in `changedFiles`; truncates to `maxDiffChars` (24,000).
  - If `headChanged || outOfScopeFiles.length > 0`, returns `passed: false, exitCode: 2` without running verify commands.
  - Otherwise runs tokenized `verifyCommands` sequentially fail-fast via `runSubprocess` (`shell: false`, `cwd: repoPath`, `timeoutMs`), returning `rawErrorTail` truncated from the **tail** to `maxErrorTailChars` (8,000).

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `npx vitest run tests/verify/workspaceGuard.test.ts; npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add src/verify/workspaceGuard.ts src/verify/verifier.ts tests/verify/workspaceGuard.test.ts
git commit -m "feat(verify): add NUL+SHA256 WorkspaceGuard and scoped-diff DeterministicVerifier"
```

---

### Task 6: Persistence Checkpointer, Structured Logger & All 6 Workflow Nodes

**Files:**
- Create: `src/persistence/checkpointer.ts`
- Create: `src/observability/logger.ts`
- Create: `src/nodes/agyPlannerNode.ts`
- Create: `src/nodes/humanPlanGateNode.ts`
- Create: `src/nodes/codexWorkerNode.ts`
- Create: `src/nodes/verifyNode.ts`
- Create: `src/nodes/agyReviewerNode.ts`
- Create: `src/nodes/humanEscalationNode.ts`
- Test: `tests/nodes/nodes.test.ts`

**Interfaces:**
- Consumes: `src/state/schemas.ts`, `src/state/workflowState.ts`, `src/adapters/types.ts`, `src/adapters/subprocess.ts`, `@langchain/langgraph` (`MemorySaver`, `interrupt`, `isGraphInterrupt`), `@langchain/langgraph-checkpoint` (`BaseCheckpointSaver`)
- Produces:
  - `CheckpointerConfig`, `CustomCheckpointerDrivers`, `createCheckpointer(config, customDrivers?): BaseCheckpointSaver` in `src/persistence/checkpointer.ts`
  - `StepLogEvent`, `WorkflowLogger`, `createLogger(format: "pretty" | "json", sink?)`, `withStepTelemetry(...)` in `src/observability/logger.ts`
  - Node factories: `createAgyPlannerNode`, `createHumanPlanGateNode`, `createCodexWorkerNode`, `createVerifyNode`, `createAgyReviewerNode`, `createHumanEscalationNode`

- [ ] **Step 1: Write failing tests (`tests/nodes/nodes.test.ts`)**

Test core unit behaviors of persistence, logger, and node error boundaries:
- `createCheckpointer({ provider: "memory" })` returns a `MemorySaver` instance; `provider: "sqlite"` / `"postgres"` without custom driver throws actionable install/driver guidance error; providing `customDrivers.sqlite` returns the custom saver.
- `createCodexWorkerNode` captures `workspaceBaseline` ONLY when `state.workspaceBaseline === null` (reuses existing baseline on iteration 2).
- `createCodexWorkerNode` catches `SubprocessExecutionError` (timeout/non-zero exit), converts it into `codexResult: { status: "FAILED", summary, modifiedFiles: [] }`, increments `iteration`, and sets `status: "VERIFYING"` (so `verify_node` still runs); whereas `SchemaValidationError` is rethrown to fail the node.
- `createAgyReviewerNode` downgrades a hallucinated `APPROVE` when `verifyResult.passed === false` to `decision: "REVISE"`, appends a verification-failure issue, and never sets `status: "DONE"`.
- `createAgyReviewerNode` sets `status: "DONE"` ONLY when `decision === "APPROVE" && verifyResult.passed === true`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/nodes/nodes.test.ts`
Expected: FAIL because persistence, logger, and node files do not exist.

- [ ] **Step 3: Implement `checkpointer.ts`, `logger.ts`, and all 6 nodes**

- `checkpointer.ts`: discriminated union `CheckpointerConfig` + `createCheckpointer()` returning `MemorySaver` for `"memory"` and delegating/throwing clear setup instructions for `"sqlite"` / `"postgres"`.
- `logger.ts`: structured super-step logger emitting `{ timestamp, threadId, node, iteration, maxIterations, durationMs, status, decision, routeTo }`. `withStepTelemetry` detects LangGraph interrupt exceptions (`isGraphInterrupt(err)`) and rethrows them untouched after logging `paused_at_interrupt`.
- `agyPlannerNode.ts`: collects lightweight repo context (`git ls-files` capped to 200 paths + `package.json` if present), invokes `agyAdapter.plan`, sets `status: "AWAITING_APPROVAL"`.
- `humanPlanGateNode.ts`: pure node — zero side effects before `interrupt()`. If `autoApprovePlan`, returns `status: "CODING"`. Otherwise calls `interrupt({ type: "plan_approval", task, plan })`, validates resume with `PlanGateResumeSchema` (`approve` / `edit` / `reject`).
- `codexWorkerNode.ts`: captures baseline once via `verifier.captureBaseline(repoPath)`, invokes `codexAdapter.execute`, implements the Spec Section 6.1.3 error boundary (`SubprocessExecutionError` → `codexResult.status = "FAILED"`, `SchemaValidationError` → rethrow), increments `iteration`, clears `humanGuidance: null`, sets `status: "VERIFYING"`.
- `verifyNode.ts`: invokes `verifier.verify(...)`, returns `{ diff, verifyResult, status: "REVIEWING", history }`.
- `agyReviewerNode.ts`: invokes `agyAdapter.review(...)`, applies hallucinated-APPROVE downgrade rule, computes next `status` (`"DONE"`, `"CODING"`, or `"AWAITING_APPROVAL"`).
- `humanEscalationNode.ts`: pure node — zero side effects before `interrupt()`. Calls `interrupt({ type: "human_escalation", reason, iteration, maxIterations, review, verifyResult, plan })`, validates resume with `EscalationResumeSchema`: `continue` bumps `maxIterations += extraIterations`, unions `addAllowedFiles` into `plan.allowedFiles` via `mergeAllowedFiles`, sets `humanGuidance = instructions`, `status: "CODING"`; `abort` sets `status: "FAILED"`.

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `npx vitest run tests/nodes/nodes.test.ts; npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add src/persistence/checkpointer.ts src/observability/logger.ts src/nodes/ tests/nodes/nodes.test.ts
git commit -m "feat(nodes): implement checkpointer, telemetry logger, and all 6 workflow nodes"
```

---

### Task 7: StateGraph Assembly, Routing & Full Graph Integration Tests (3+ Scenarios)

**Files:**
- Create: `src/graph/routing.ts`
- Create: `src/graph/workflowGraph.ts`
- Create: `src/index.ts`
- Test: `tests/graph/workflowGraph.test.ts`

**Interfaces:**
- Consumes: `src/state/workflowState.ts`, `src/nodes/*.ts`, `src/persistence/checkpointer.ts`, `src/observability/logger.ts`, `@langchain/langgraph` (`StateGraph`, `START`, `END`, `Command`)
- Produces:
  - `routeAfterPlanGate`, `routeAfterReviewer`, `routeAfterEscalation` in `src/graph/routing.ts`
  - `WorkflowGraphDeps`, `createWorkflowGraph(deps: WorkflowGraphDeps)` in `src/graph/workflowGraph.ts`
  - Public API exports in `src/index.ts`

- [ ] **Step 1: Write failing integration tests (`tests/graph/workflowGraph.test.ts`)**

Test all 3 required scenarios plus HITL & guardrail edge cases against the real compiled LangGraph `StateGraph` + `MemorySaver` + `Command`:
1. **Scenario 1 — Pass on round 1 (`APPROVE`):** `autoApprovePlan: true`, `MockVerifier` passes, `MockAgyAdapter` returns `APPROVE` on iteration 1 → final `status === "DONE"`, `iteration === 1`, `review.decision === "APPROVE"`, `history` contains all 5 visited steps.
2. **Scenario 2 — `REVISE` round 1 → `APPROVE` round 2:** Round 1 returns `REVISE` with specific `instructions`; assert Round 2 `MockCodexAdapter` receives exact `reviewFeedback.instructions`; Round 2 passes verify and gets `APPROVE` → final `status === "DONE"`, `iteration === 2`.
3. **Scenario 3 — Max iterations → `human_escalation` `interrupt()` → resume to `DONE`:** `maxIterations: 2`, rounds 1 & 2 return `REVISE`; invoke pauses at `human_escalation`; inspect `await graph.getState(config)` and assert `tasks[0].interrupts[0].value.type === "human_escalation"`; resume via `new Command({ resume: { action: "continue", instructions: "Use helper X", extraIterations: 1, addAllowedFiles: ["src/helper.ts"] } })`; assert iteration 3 Codex receives `humanGuidance === "Use helper X"` and `plan.allowedFiles` contains BOTH original files and `"src/helper.ts"`; iteration 3 gets `APPROVE` → final `status === "DONE"`, `iteration === 3`.
4. **`human_plan_gate` interrupt + `edit` / `reject` / invalid glob rejection:** `autoApprovePlan: false` pauses at `human_plan_gate`; resuming with `edit` updates `plan` and completes `DONE`; resuming with invalid glob `src/*.ts` rejects with Zod error; resuming with `reject` ends with `status === "FAILED"`.
5. **`human_escalation` `abort` & invalid resume payload:** Resuming `human_escalation` with `{ action: "abort", reason: "stop" }` ends with `status === "FAILED"`; resuming with empty `instructions` rejects with Zod error.
6. **Hallucinated `APPROVE` when `verifyResult.passed === false`:** Even if `MockAgyAdapter` returns `APPROVE`, graph does NOT reach `DONE`; it routes back to `codex_worker` (or `human_escalation` at `maxIterations`).
7. **`codex_worker` timeout/crash routes through `verify_node`:** `MockCodexAdapter` throws `SubprocessExecutionError` on iteration 1; assert `verify_node` still executes and sees the failure context, then iteration 2 recovers to `DONE`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/graph/workflowGraph.test.ts`
Expected: FAIL because `src/graph/routing.ts` and `src/graph/workflowGraph.ts` do not exist.

- [ ] **Step 3: Implement `src/graph/routing.ts`, `src/graph/workflowGraph.ts`, and `src/index.ts`**

- `routing.ts`:
  - `routeAfterPlanGate(state)`: `state.status === "FAILED" ? END : "codex_worker"`.
  - `routeAfterReviewer(state)`:
    1. If `state.review?.decision === "APPROVE" && state.verifyResult?.passed === true` → `END`.
    2. If `state.review?.decision === "BLOCKED" || state.iteration >= state.maxIterations` → `"human_escalation"`.
    3. Otherwise → `"codex_worker"`.
  - `routeAfterEscalation(state)`: `state.status === "FAILED" ? END : "codex_worker"`.
- `workflowGraph.ts`: builds `new StateGraph(createWorkflowState(maxHistoryEntries))`, registers all 6 nodes, wires exact edges (`START -> agy_planner -> human_plan_gate`, conditional edges after `human_plan_gate`, `codex_worker -> verify_node -> agy_reviewer`, conditional edges after `agy_reviewer` and `human_escalation`), compiles with `{ checkpointer }`.
- `index.ts`: exports graph builder, state schemas, adapters, verifier, checkpointer, logger, env config.

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `npx vitest run tests/graph/workflowGraph.test.ts; npm run typecheck`
Expected: PASS (all 7 integration tests green).

- [ ] **Step 5: Commit**

```powershell
git add src/graph/routing.ts src/graph/workflowGraph.ts src/index.ts tests/graph/workflowGraph.test.ts
git commit -m "feat(graph): assemble LangGraph StateGraph routing and verify all integration scenarios"
```

---

### Task 8: Interactive CLI (`src/cli.ts`), Documentation (`README.md`) & Full Verification

**Files:**
- Create: `src/cli.ts`
- Create: `README.md`
- Test: `tests/cli/cli.test.ts`

**Interfaces:**
- Consumes: `src/config/env.ts`, `src/adapters/factory.ts`, `src/verify/verifier.ts`, `src/persistence/checkpointer.ts`, `src/observability/logger.ts`, `src/graph/workflowGraph.ts`, `node:readline/promises`
- Produces:
  - `CliOptions`, `parseCliArgs(argv: string[]): CliOptions`, `runCli(argv: string[], io?): Promise<number>` in `src/cli.ts`

- [ ] **Step 1: Write failing CLI tests (`tests/cli/cli.test.ts`)**

Test `parseCliArgs` and `runCli`:
- Parses `--task`, `--repo`, `--dry-run`, `--dry-run-scenario`, `--auto-approve`, `--max-iterations`, `--thread-id`, `--help`.
- Runs `runCli(["--dry-run", "--auto-approve", "--dry-run-scenario", "approve", "--task", "Demo task"])` and asserts exit code `0`.
- Runs `runCli(["--dry-run", "--auto-approve", "--dry-run-scenario", "revise", "--task", "Demo revise"])` and asserts exit code `0` after 2 iterations.
- Runs `runCli(["--dry-run", "--dry-run-scenario", "escalate", "--max-iterations", "1", "--task", "Demo escalate"])` with scripted interactive prompt responder (approving plan, then choosing `continue` with guidance on escalation) and asserts exit code `0`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/cli/cli.test.ts`
Expected: FAIL because `src/cli.ts` does not exist.

- [ ] **Step 3: Implement `src/cli.ts` and `README.md`**

- `src/cli.ts`:
  - Clean `parseCliArgs` with `--help` output and defaults.
  - `runCli(argv, io?)` supporting injectable prompt responder for tests and `readline/promises` for interactive terminal use.
  - Loops `invoke` → inspect `await graph.getState(config)` for pending `interrupts` → prompt user for `plan_approval` (`approve` / `edit` / `reject`) or `human_escalation` (`continue` + guidance + optional `addAllowedFiles` + `extraIterations` / `abort`) → resume with `new Command({ resume })` until completion.
  - Prints final run summary (`status`, `iteration`, `threadId`, history) and returns `0` for `DONE`, `1` for `FAILED`/error.
- `README.md`:
  - Project overview & Mermaid topology diagram.
  - Quickstart (`npm install`, `--dry-run` across all 3 scenarios, interactive HITL demo).
  - Wiring real `agy.EXE` (`1.6.1`) & `codex.exe` (`0.180.0`) on Windows (including `AGY_BIN`, `CODEX_BIN`, `CODEX_EFFORT`, `CODEX_APPROVE_FOR_ME` / `~/.codex/config.toml` notes, `VERIFY_COMMANDS`).
  - Swapping `MemorySaver` for SQLite/PostgreSQL checkpointer in v2 (`createCheckpointer` example).

- [ ] **Step 4: Run full project verification suite**

Run:
```powershell
npm run typecheck
npm run build
npm test
npm run dry-run -- --auto-approve --dry-run-scenario revise --task "Verify end-to-end dry run"
```
Expected:
- `npm run typecheck`: exit 0, 0 errors.
- `npm run build`: exit 0, compiles `dist/` cleanly.
- `npm test`: exit 0, ALL test files & test cases pass with 0 failures and 0 warnings.
- `npm run dry-run ...`: exit 0, prints structured super-step logs (`REVISE` round 1 → `APPROVE` round 2 → `DONE`).

- [ ] **Step 5: Commit**

```powershell
git add src/cli.ts tests/cli/cli.test.ts README.md
git commit -m "feat(cli): add interactive CLI runner, end-to-end dry-run, and documentation"
```
