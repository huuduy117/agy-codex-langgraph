# Detailed Design: AGY + Codex Multi-Agent Workflow on LangGraph.js

- **Date:** 2026-12-28
- **Project directory:** `C:\Workspace\Dev\agy-codex-langgraph`
- **Status:** Approved (updated with all 5 additions before writing the Implementation Plan)
- **Language & Runtime:** TypeScript (strict mode, ESM), Node.js `v26.14.0`, `npm 11.21.3`, LangGraph.js (`@langchain/langgraph`), Zod v4

---

## 1. Goals, Scope & Constraints

### 1.1 Intent & Why
Build a deterministic multi-agent orchestration system that cleanly separates 3 roles:
1. **AGY (Antigravity)** acts as architect (`agy_planner`) and reviewer (`agy_reviewer`) with JSON output required to match a Zod schema.
2. **Codex** acts as implementation engineer (`codex_worker`), allowed to modify code only within `plan.allowedFiles`.
3. **Deterministic Verifier (`verify_node`)** uses no LLM, directly checks Git guardrails and runs real verification commands (`typecheck`, `lint`, `test`) to supply objective evidence for `agy_reviewer`.

The entire flow is governed by a **central State** on LangGraph.js with a durable checkpointer keyed by `thread_id`, supporting a self-correction reflection loop and 2 Human-in-the-Loop pause points via `interrupt()`.

### 1.2 Goals (v1)
- Implement the 6-stage StateGraph accurately with strict conditional routing and pause/resume via `interrupt()` + `new Command({ resume })`.
- Deliver both **CLI mode** (real integration with `agy.EXE` and `codex.exe`) and **Mock mode** (`--dry-run`, running the entire graph without spending tokens).
- Guarantee safety on Windows: `shell: false`, pass prompts via `stdin`, kill the entire process tree on timeout (`taskkill /pid <pid> /T /F`), and clean up temporary files in `finally`.
- Enforce the `allowedFiles` guardrail using `git status --porcelain=v1 -uall -z` + SHA-256 snapshots for pre-existing dirty files.
- Provide an automated test suite covering all 3 required graph scenarios plus unit/integration tests for the real Git guardrail, schema retry, and subprocess cleanup.

### 1.3 Non-Goals (Out of Scope for v1)
- **HTTP API mode for AGY/Codex:** v1 only designs the interfaces and factory extension point (`AGY_MODE=api`, `CODEX_MODE=api` throw a clear `NotImplementedError`); the HTTP client is not implemented yet.
- **Real SQLite/PostgreSQL checkpointer drivers:** v1 runs on `MemorySaver`, while defining `CheckpointerConfig` + `createCheckpointer()` factory returning `BaseCheckpointSaver` so `@langchain/langgraph-checkpoint-sqlite` or `-postgres` can be plugged in during v2 without modifying graph code.
- **Web UI / MCP persistent daemon:** No web interface or long-running background agent process.

### 1.4 Anti-Goals (Failure Modes That Must Never Happen)
- Codex edits a file outside `plan.allowedFiles` (including overwriting a pre-existing dirty file or a path with spaces/Unicode) and `verify_node` misses it.
- `agy_reviewer` returns `APPROVE` when `verifyResult.passed === false` and the graph still finishes with `status = "DONE"`.
- Using `shell: true` on Windows or passing long prompts on command-line args, hitting the 32KB `CreateProcess` limit / command injection risk.
- Leaving orphaned child processes holding file locks on Windows after a timeout, or leaking temporary files in `os.tmpdir()`.
- Placing side effects before `interrupt()` in `human_plan_gate` or `human_escalation` (causing duplicate side effects when LangGraph replays the node on resume).
- Allowing `history`, `diff`, or `stdout/stderr` to grow unbounded and overflow the context window.

---

## 2. Chosen Architecture Option

Evaluated 3 integration approaches for `AgyAdapter` & `CodexAdapter`:
- **Option A (Chosen):** CLI-first subprocess (`shell: false`, `stdin`, `--json-schema`/`--output-schema`) + Mock adapters, keeping the interface open for HTTP API in v2. Directly leverages the locally installed `agy.EXE` and `codex.exe`, requires no extra API keys or heavy vendor SDKs, and tightly controls timeouts/cleanup on Windows.
- **Option B (Rejected):** LangChain ChatModel SDK-first (`@langchain/openai`, `@langchain/google-genai`) + CLI only for Codex. Requires separate API keys and pulls in heavy dependencies.
- **Option C (Rejected):** MCP bridge / persistent stdio session. Complicates process lifecycle management and is redundant because LangGraph State + Checkpointer already serve as the central memory.

---

## 3. CLI Contracts Verified on the Local Machine

Verified directly in the current environment (`win32`, Node `v26.14.0`, `npm 11.21.3`, Git `2.56.1`):

| Tool | Version | Actual path | Binary type |
|---|---|---|---|
| **AGY CLI** | `1.6.1` | `C:\Users\huudu\AppData\Local\agy\bin\agy.EXE` | Native PE `.EXE` (not a `.cmd` shim) |
| **Codex CLI** | `codex-cli 0.180.0` | `C:\Users\huudu\AppData\Local\Programs\OpenAI\Codex\bin\codex.exe` | Native PE `.exe` (not a `.cmd` shim) |

### 3.1 Standard AGY CLI Invocation (`AgyCliAdapter`)
- Default binary: `process.env.AGY_BIN || "agy"` (resolved to the real path via `PATH`/`PATHEXT`).
- Default arguments:
  ```text
  agy --print \
      --output-format json \
      --json-schema <tmpRunDir>/schema.json \
      --disable-slash-commands \
      --mode plan \
      [--model <AGY_MODEL>] \
      [--effort <AGY_EFFORT>] \
      [--sandbox] \
      [...AGY_EXTRA_ARGS] \
      "Read and follow all instructions provided on stdin. Output strictly valid JSON matching the schema."
  ```
- **`--json-schema` flag confirmation:** Confirmed from `agy --help` (`1.6.1`) that `--json-schema` accepts an *inline JSON schema string or a path to a schema file* (`Optional JSON schema string or path to a schema file`). The adapter always writes the schema to `<tmpRunDir>/schema.json` and passes the file path to avoid Windows command-line length and escaping issues.
- **Working directory & prompt transport:** `AgyCliAdapter` always passes `cwd: input.repoPath` to `SubprocessRunner`. The full context prompt (task, repo context, plan, diff, verifyResult, schema retry error) is written to `stdin`, followed immediately by `child.stdin.end()` so the `stdin` reader never hangs.
- **Safety flags:** `--disable-slash-commands` prevents prompts containing `/...` from accidentally triggering a slash command/skill; `--mode plan` keeps AGY in read-only/planning/review mode (can be overridden via `AGY_PLAN_MODE` if needed).
- **Reading JSON output:**
  `agy --output-format json` emits a JSON envelope on `stdout` shaped like:
  `{ conversation_id, status, response, structured_output, duration_seconds, num_turns, usage }`.
  `AgyCliAdapter` extractor logic:
  1. Parse `stdout` as a JSON envelope. If `envelope.status` is not `"SUCCESS"` (when `status` is present), report a detailed error including `stderr`.
  2. If `envelope.structured_output` exists and is not `null`, validate it directly with Zod.
  3. If `structured_output` is absent, extract JSON from `envelope.response` (supports stripping ```` ```json ... ``` ```` fences or finding the outermost JSON object) and validate with Zod.
  4. If `stdout` is not an envelope (e.g., a custom wrapper via `AGY_BIN`), fall back to extracting JSON directly from `stdout`.

### 3.2 Standard Codex CLI Invocation (`CodexCliAdapter`)
- Default binary: `process.env.CODEX_BIN || "codex"`.
- **Notes on version `0.180.0` & preventing approval hangs:** The `--full-auto` flag no longer exists; the valid flag is `-s workspace-write` (plus optional `--approve-for-me`). When `CODEX_APPROVE_FOR_ME=false`, `codex exec` runs headlessly without a TUI so it does not open a TTY approval prompt; combined with calling `child.stdin.end()` immediately after writing the prompt (avoiding the most common hang: waiting for `stdin` EOF) and hard timeout `AGENT_TIMEOUT_MS` + `taskkill /T /F`. If the local `~/.codex/config.toml` sets `approval_policy = "on-request"` with `approvals_reviewer = "user"`, the user can enable `CODEX_APPROVE_FOR_ME=true` or set `approval_policy = "never"` in `config.toml` (or `CODEX_EXTRA_ARGS=--approvals-reviewer auto_review`).
- **Sandbox write-lock on schema retry:** On the initial run (`attempt === 0`), use `-s <CODEX_SANDBOX>` (and `--approve-for-me` if enabled). On retries caused by JSON/Zod schema errors (`attempt > 0`), `CodexCliAdapter` **must force `-s read-only` and omit `--approve-for-me`** to lock writes at the OS sandbox layer, allowing Codex only to inspect the existing workspace and re-emit a valid summary JSON.
- Default arguments:
  ```text
  codex exec \
      -C <repoPath> \
      -s <CODEX_SANDBOX=workspace-write> \
      --ephemeral \
      --color never \
      --output-schema <tmpRunDir>/schema.json \
      -o <tmpRunDir>/last-message.json \
      --json \
      [--approve-for-me] \
      [--model <CODEX_MODEL>] \
      [--effort <CODEX_EFFORT>] \
      [...CODEX_EXTRA_ARGS] \
      -
  ```
- **Prompt transport:** The trailing `-` argument forces `codex exec` to read the entire prompt from `stdin` (confirmed via `codex exec --help`).
- **Reading JSON output:**
  1. Prefer reading `<tmpRunDir>/last-message.json` written by `-o`, extracting JSON, and validating with Zod.
  2. Fallback: if the `-o` file is empty or missing, scan JSONL lines from `stdout` (`--json`) for the agent's final message, then extract JSON and validate with Zod.
- **Strict JSON Schema normalization for OpenAI/Codex:** Before writing `<tmpRunDir>/schema.json`, `toStrictJsonSchema(zodSchema)` uses `z.toJSONSchema(zodSchema)` and recursively ensures every `type: "object"` node has `"additionalProperties": false` and a `"required"` array listing all keys in `properties`.

---

## 4. Project Directory Structure

```text
C:\Workspace\Dev\agy-codex-langgraph\
├── package.json
├── tsconfig.json
├── vitest.config.ts
├── .env.example
├── .gitignore
├── README.md
├── docs/
│   └── superpowers/
│       └── specs/
│           └── 2026-12-28-agy-codex-langgraph-design.md
├── src/
│   ├── config/
│   │   └── env.ts                  # Load & validate environment config with Zod
│   ├── state/
│   │   ├── schemas.ts              # Zod schemas: Plan, CodexResult, VerifyResult, Review, HistoryEntry, Resume payloads
│   │   └── workflowState.ts        # LangGraph Annotation.Root & custom reducers
│   ├── adapters/
│   │   ├── types.ts                # Interfaces AgyAdapter, CodexAdapter, Verifier, AdapterFactory (API-extensible in v2)
│   │   ├── subprocess.ts           # Windows-safe SubprocessRunner (shell:false, resolver, taskkill /T /F)
│   │   ├── tempFiles.ts            # withTempRunDir() creates per-run temp dirs in os.tmpdir() & cleans up in finally
│   │   ├── schemaEnforcer.ts       # toStrictJsonSchema(), extractJsonCandidate(), runWithSchemaRetry(maxRetries=2)
│   │   ├── agyCliAdapter.ts        # Adapter invoking `agy.EXE`
│   │   ├── codexCliAdapter.ts      # Adapter invoking `codex.exe`
│   │   ├── mockAdapters.ts         # MockAgyAdapter & MockCodexAdapter for --dry-run and tests
│   │   └── factory.ts              # Instantiate adapters by mode (`cli` | `mock` | `api` reserved)
│   ├── verify/
│   │   ├── workspaceGuard.ts       # git status --porcelain=v1 -uall -z + SHA-256 baseline + allowedFiles check
│   │   └── verifier.ts             # Run deterministic verify commands + collect & truncate git diff
│   ├── observability/
│   │   └── logger.ts               # Structured super-step logger (node, durationMs, iteration, status, routing)
│   ├── persistence/
│   │   └── checkpointer.ts         # CheckpointerConfig + createCheckpointer() (MemorySaver; SQLite/Postgres-ready interface)
│   ├── nodes/
│   │   ├── agyPlannerNode.ts       # Node 1: produce plan from task + repo context
│   │   ├── humanPlanGateNode.ts    # Node 2: pure interrupt() to approve/edit/reject plan (or bypass when autoApprovePlan)
│   │   ├── codexWorkerNode.ts      # Node 3: capture baseline once, call CodexAdapter, increment iteration
│   │   ├── verifyNode.ts           # Node 4: allowedFiles guardrail + run deterministic verify commands
│   │   ├── agyReviewerNode.ts      # Node 5: compare diff + verifyResult against acceptanceCriteria -> verdict
│   │   └── humanEscalationNode.ts  # Node 6: pure interrupt() handling BLOCKED / maxIterations reached
│   ├── graph/
│   │   ├── routing.ts              # Pure routing functions (routeAfterPlanGate, routeAfterReviewer, routeAfterEscalation)
│   │   └── workflowGraph.ts        # Assemble StateGraph, inject dependencies, compile({ checkpointer })
│   ├── index.ts                    # Public TypeScript API exports
│   └── cli.ts                      # Interactive CLI runner (--dry-run, --auto-approve, --thread-id, --repo, --task)
└── tests/
    ├── state/
    │   └── workflowState.test.ts
    ├── adapters/
    │   ├── subprocess.test.ts
    │   ├── schemaEnforcer.test.ts
    │   └── cliAdapters.test.ts
    ├── verify/
    │   └── workspaceGuard.test.ts
    └── graph/
        └── workflowGraph.test.ts
```

---

## 5. Central State Architecture (`Annotation.Root` + Zod)

### 5.1 Zod Schemas (`src/state/schemas.ts`)

```ts
export const WorkflowStatusSchema = z.enum([
  "PLANNING",
  "AWAITING_APPROVAL",
  "CODING",
  "VERIFYING",
  "REVIEWING",
  "DONE",
  "FAILED",
]);

export const PlanSchema = z.object({
  steps: z.array(z.string().min(1)).min(1),
  allowedFiles: z.array(z.string().min(1)).min(1),
  acceptanceCriteria: z.array(z.string().min(1)).min(1),
});

export const CodexExecutionSchema = z.object({
  status: z.enum(["COMPLETED", "PARTIAL", "FAILED"]),
  summary: z.string().min(1),
  modifiedFiles: z.array(z.string()),
});

export const VerifyResultSchema = z.object({
  passed: z.boolean(),
  exitCode: z.number().int(),
  summary: z.string(),
  rawErrorTail: z.string(),
  outOfScopeFiles: z.array(z.string()).default([]),
});

export const ReviewSchema = z.object({
  decision: z.enum(["APPROVE", "REVISE", "BLOCKED"]),
  issues: z.array(z.string()),
  instructions: z.string(),
});

export const HistoryEntrySchema = z.object({
  timestamp: z.string(),
  node: z.string(),
  iteration: z.number().int().min(0),
  durationMs: z.number().min(0),
  status: WorkflowStatusSchema,
  summary: z.string(),
  decision: z.string().optional(),
});
```

**Normalization constraints for `allowedFiles` in `PlanSchema`:**
Every parsed entry in `allowedFiles` must be a concrete, repo-relative file path:
- Reject absolute paths (`C:\...`, `/...`, `\\...`) and reject `..` segments.
- **Reject glob characters (`*`, `?`)** so validation aligns strictly with `workspaceGuard`'s exact-path matching (no `src/*.ts` or `src/**/*.ts`).
- Normalize `\` separators to `/` and strip leading `./`.

**Zod schemas for `interrupt()` resume payloads:**
- `PlanGateResumeSchema`:
  - `{ action: "approve" }`
  - `{ action: "edit", plan: PlanSchema }`
  - `{ action: "reject", reason?: string }`
- `EscalationResumeSchema`:
  - `{ action: "continue", instructions: string, extraIterations?: number /* default 1, int >= 1 */, addAllowedFiles?: string[] /* union/append into state.plan.allowedFiles, does not replace the existing list */ }`
  - `{ action: "abort", reason?: string }`

### 5.2 LangGraph State Definition (`src/state/workflowState.ts`)

| Field | TS Type | Default | Reducer |
|---|---|---|---|
| `task` | `string` | `""` | Replace (`next ?? prev`) |
| `repoPath` | `string` | `process.cwd()` | Replace (`next ?? prev`) |
| `autoApprovePlan` | `boolean` | `false` | Replace (`next ?? prev`) |
| `plan` | `Plan \| null` | `null` | Replace (`next !== undefined ? next : prev`) |
| `codexResult` | `CodexExecution \| null` | `null` | Replace |
| `workspaceBaseline` | `WorkspaceSnapshot \| null` | `null` | Sticky-once or explicit replace (`prev !== null && next === undefined ? prev : next`) — captured only once before the first `codex_worker` iteration |
| `diff` | `string` | `""` | Replace (truncated to `<= MAX_DIFF_CHARS`) |
| `verifyResult` | `VerifyResult \| null` | `null` | Replace |
| `review` | `Review \| null` | `null` | Replace |
| `humanGuidance` | `string \| null` | `null` | Replace (reset to `null` once `codex_worker` consumes it, or overwritten on a new escalation) |
| `history` | `HistoryEntry[]` | `[]` | **Custom trim reducer:** append `[...prev, ...next]` and keep at most `maxHistoryEntries` recent entries (default `20`, configurable via `createWorkflowState(maxHistoryEntries)` or env `MAX_HISTORY_ENTRIES`) |
| `iteration` | `number` | `0` | Replace (`codex_worker` increments `state.iteration + 1`) |
| `maxIterations` | `number` | `3` | Replace (increased by `extraIterations` when human chooses `continue` from `human_escalation`) |
| `status` | `WorkflowStatus` | `"PLANNING"` | Replace |

---

## 6. Orchestration Graph (StateGraph Topology & Routing)

```mermaid
flowchart TD
    START([START]) --> agy_planner
    agy_planner --> human_plan_gate
    human_plan_gate -->|approve / edit / autoApprovePlan| codex_worker
    human_plan_gate -->|reject -> FAILED| END([END])
    codex_worker --> verify_node
    verify_node --> agy_reviewer
    agy_reviewer -->|"APPROVE & verifyResult.passed === true -> DONE"| END
    agy_reviewer -->|"REVISE (or APPROVE w/ failed verify) & iteration < maxIterations"| codex_worker
    agy_reviewer -->|"BLOCKED or iteration >= maxIterations"| human_escalation
    human_escalation -->|"continue (+extraIterations, guidance)"| codex_worker
    human_escalation -->|"abort -> FAILED"| END
```

### 6.1 Node Contracts

1. **`agy_planner`**
   - Reads `state.task` and a lightweight repo context snapshot (`collectRepoContext(repoPath)`: truncated `git ls-files` list + `package.json` if present; skips binaries and `node_modules`).
   - The `agy_planner` prompt **explicitly instructs**: `allowedFiles` must be a list of concrete relative file paths with **no glob characters (`*`, `?`)**.
   - Calls `agyAdapter.plan(...)` (enforces `PlanSchema`, retries up to 2 times on JSON/Zod failure).
   - Normalizes `plan.allowedFiles`.
   - Returns `{ plan, status: "AWAITING_APPROVAL", history: [...] }`.

2. **`human_plan_gate`** *(Pure node — no side effects before `interrupt()`)*
   - If `state.autoApprovePlan === true`: returns `{ status: "CODING", history: [...] }` without calling `interrupt()`.
   - If `state.autoApprovePlan === false`: calls `const decision = interrupt({ type: "plan_approval", task: state.task, plan: state.plan })`.
   - Validates `decision` with `PlanGateResumeSchema` (note: `interrupt()` must never be wrapped in a `try/catch` that swallows LangGraph control-flow exceptions):
     - `approve`: `{ status: "CODING", history: [...] }`
     - `edit`: normalizes `decision.plan.allowedFiles`, returns `{ plan: decision.plan, status: "CODING", history: [...] }`
     - `reject`: `{ status: "FAILED", history: [...] }`

3. **`codex_worker`**
   - If `state.workspaceBaseline === null`: calls `workspaceGuard.captureBaseline(state.repoPath)` to snapshot initial Git status + SHA-256 hashes (never re-captured on later `REVISE` loops so out-of-scope edits from a prior iteration are never legitimized).
   - Assembles input with `task`, `plan`, `iteration: state.iteration + 1`, `reviewFeedback` (if `state.review` exists), and `humanGuidance` (if present).
   - Calls `codexAdapter.execute(...)` (enforces `CodexExecutionSchema`, retries up to 2 times for parse/Zod errors when exit code is 0).
   - **Error boundary (design decision):**
     - **Codex timeout or process crash (exit code != 0):** Do not auto-retry because Codex may have written partial changes to disk. Instead, convert to `codexResult = { status: "FAILED", summary: "<error/timeout details>", modifiedFiles: [] }`, still increment `iteration`, and **proceed to `verify_node`** so the `allowedFiles` guardrail inspects any partial disk changes and forwards context to `agy_reviewer` / `human_escalation`.
     - **JSON / Zod schema failure after 2 retries (`SchemaValidationError`):** Rethrow to fail the node transparently (per Section 4). For `agy_planner` and `agy_reviewer` (read-only), both timeouts/crashes and `SchemaValidationError` after 2 retries fail the node with a typed error so system failures are never hidden.
   - Returns `{ workspaceBaseline, codexResult, iteration: state.iteration + 1, humanGuidance: null, status: "VERIFYING", history: [...] }`.

4. **`verify_node`** *(100% Deterministic — no LLM calls)*
   - Calls `workspaceGuard.inspectChanges(state.repoPath, state.workspaceBaseline, state.plan.allowedFiles)`.
   - Collects `git diff` (truncated to `MAX_DIFF_CHARS`, default `24_000` chars) even on guardrail violations so `agy_reviewer` has context to instruct fixes/reverts.
   - If a guardrail violation is detected (`outOfScopeFiles.length > 0` or `headChanged === true`):
     - Returns `verifyResult = { passed: false, exitCode: 2, outOfScopeFiles, summary: "Guardrail violation: modified files outside plan.allowedFiles (...)", rawErrorTail: ... }` without running verify commands.
   - If guardrails pass:
     - Runs `verifyCommands` sequentially (fail-fast on first non-zero `exitCode` or timeout), summarizes results, and keeps the trailing `rawErrorTail` up to `MAX_ERROR_TAIL_CHARS` (default `8_000` chars).
   - Returns `{ diff, verifyResult, status: "REVIEWING", history: [...] }`.

5. **`agy_reviewer`**
   - Receives `task`, `plan.acceptanceCriteria`, `plan.allowedFiles`, truncated `diff`, truncated `verifyResult`, `codexResult`, `iteration`, `maxIterations`.
   - Calls `agyAdapter.review(...)` (enforces `ReviewSchema`, retries up to 2 times).
   - **Post-review safety rules:**
     - If `review.decision === "APPROVE"` and `state.verifyResult.passed === true` → `status = "DONE"`.
     - If `review.decision === "APPROVE"` but `state.verifyResult.passed === false` (hallucinated approval): force `review.decision = "REVISE"`, prepend issue `"Verification failed despite APPROVE decision; fix failing verification checks."`, and preserve `verifyResult.rawErrorTail` inside `instructions`.
     - If `review.decision === "BLOCKED"` or `state.iteration >= state.maxIterations` → `status = "AWAITING_APPROVAL"` (preparing to pause at `human_escalation`).
     - Otherwise (`REVISE` and `iteration < maxIterations`) → `status = "CODING"`.

6. **`human_escalation`** *(Pure node — no side effects before `interrupt()`)*
   - Calls `const decision = interrupt({ type: "human_escalation", reason: ..., iteration: state.iteration, maxIterations: state.maxIterations, review: state.review, verifyResult: state.verifyResult, plan: state.plan })`.
   - Validates `decision` with `EscalationResumeSchema`:
     - `continue`: sets `maxIterations = state.maxIterations + (decision.extraIterations ?? 1)`; if `decision.addAllowedFiles` is provided, normalizes and **unions/appends (never overwrites)** them into `state.plan.allowedFiles` so previously edited valid files stay in scope; sets `humanGuidance = decision.instructions`, `status = "CODING"`, and routes back to `codex_worker`.
     - `abort`: sets `status = "FAILED"` and routes to `END`.

### 6.2 Conditional Routing Rules (`src/graph/routing.ts`)
- `routeAfterPlanGate(state)`:
  - `state.status === "FAILED"` → `END`
  - Otherwise → `"codex_worker"`
- `routeAfterReviewer(state)`:
  1. `state.review?.decision === "APPROVE" && state.verifyResult?.passed === true` → `END` *(checked first so passing on the final iteration `iteration === maxIterations` still yields `DONE`)*
  2. `state.review?.decision === "BLOCKED" || state.iteration >= state.maxIterations` → `"human_escalation"`
  3. Otherwise (`REVISE` and `iteration < maxIterations`) → `"codex_worker"`
- `routeAfterEscalation(state)`:
  - `state.status === "FAILED"` → `END`
  - Otherwise → `"codex_worker"`

---

## 7. Adapter Layer & Windows Subprocess Safety

### 7.1 Unified Interfaces (`src/adapters/types.ts`)
```ts
export interface AgyAdapter {
  readonly name: string;
  plan(input: PlanRequest, signal?: AbortSignal): Promise<Plan>;
  review(input: ReviewRequest, signal?: AbortSignal): Promise<Review>;
}

export interface CodexAdapter {
  readonly name: string;
  execute(input: CodexExecuteRequest, signal?: AbortSignal): Promise<CodexExecution>;
}

export interface Verifier {
  captureBaseline(repoPath: string): Promise<WorkspaceSnapshot>;
  verify(input: VerifyRequest, signal?: AbortSignal): Promise<{ diff: string; verifyResult: VerifyResult }>;
}
```
- **Extension point for HTTP API (v2):** `AdapterMode = "cli" | "mock" | "api"`. `factory.ts` accepts `AGY_MODE` / `CODEX_MODE`; for `"api"`, it throws `UnsupportedAdapterModeError("HTTP API adapter mode is reserved for v2; set AGY_MODE=cli or mock.")`. Graph nodes depend only on `AgyAdapter` & `CodexAdapter` and are agnostic to CLI, Mock, or HTTP API implementations.

### 7.2 `SubprocessRunner` (`src/adapters/subprocess.ts`)
- **Always `shell: false`:** Never invoke `cmd.exe /c` with concatenated strings.
- **Safe binary resolution (`resolveExecutable(command)`):**
  1. Support direct override via `AGY_BIN` / `CODEX_BIN` (absolute path or command name).
  2. If given a command name (`agy`, `codex`, `git`, `npm`), search `PATH` in `PATHEXT` order on `win32` (`.EXE`, `.COM`, `.CMD`, `.BAT`).
  3. If the target is a native executable (`.exe`, `.com`, or POSIX binary): spawn `(resolvedPath, args, { shell: false })` directly.
  4. If the target is a `.cmd` / `.bat` on `win32` (e.g., `npm.cmd` during verify commands, or a user pointing `AGY_BIN` at an npm shim):
     - Attempt to parse standard npm/Node shims (locate the `.js`/`.cjs`/`.mjs` script invoked by `node.exe`, e.g., `npm-cli.js` or `node_modules/...`). If the script exists on disk, spawn `process.execPath` directly with `[resolvedScriptPath, ...args]` and `shell: false`.
     - If it is not a valid npm/Node shim, throw a clear `UnsupportedWindowsShimError` asking the user to point the env var at the real `.exe` — **never fall back to `shell: true`**.
- **Hang-proof `stdin` handling:**
  - When a `stdin` payload is provided: write UTF-8 to `child.stdin` and **call `child.stdin.end()` immediately** (with an `EPIPE` error listener so early child exits do not cause unhandled errors).
  - When no `stdin` payload is provided: open `stdio: ["ignore", "pipe", "pipe"]` so the child can never hang waiting for `stdin` EOF.
- **Timeout & Process-Tree Kill on Windows:**
  - Accepts `timeoutMs` and `AbortSignal`.
  - When `timeoutMs` expires or `abort` fires:
    - On `win32`: execute `taskkill /pid <child.pid> /T /F` with `shell: false` (ignoring exit code `128` if the process already exited), waiting up to `3000ms` for `close` so file handles are released.
    - On POSIX: send `SIGTERM` to the process group, followed by `SIGKILL` after `2000ms`.
  - Always returns `{ exitCode, stdout, stderr, timedOut, aborted, durationMs }`, capping in-memory `stdout`/`stderr` (default `2 MB` per stream to prevent OOM).

### 7.3 Temporary File Management (`src/adapters/tempFiles.ts`)
- `withTempRunDir(prefix, async (dir) => ...)`:
  - Creates `path.join(os.tmpdir(), `agy-codex-${prefix}-${randomUUID()}`)`.
  - All `--json-schema`, `--output-schema`, and `-o` files live inside this per-run directory.
  - The `finally` block always runs `fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })` (short retries prevent transient `EBUSY`/`EPERM` errors on Windows right after process exit).

### 7.4 `SchemaEnforcer` (`src/adapters/schemaEnforcer.ts`)
- `runWithSchemaRetry({ schema, maxRetries = 2, invoke, extractCandidate })`:
  - Maximum total attempts: `1 + maxRetries` (= 3 attempts).
  - **Retry scope:** Retry only when JSON parsing or `schema.safeParse()` fails. Do not retry infrastructure failures such as timeouts, `AbortError`, missing binaries, or non-zero exit codes.
  - For `CodexCliAdapter`: when exit code is 0 but the final output fails JSON schema validation, subsequent retries (`attempt > 0`) **must pass `-s read-only` (and omit `--approve-for-me`)** to enforce a sandbox write-lock, while the retry prompt instructs Codex *not to rewrite modified code*, only inspect existing changes and emit the valid summary JSON matching the schema.
  - On schema retry: format Zod errors clearly (`path: message`) and pass them back in `retryFeedback` for the next attempt.
  - If still invalid after the second retry, throw `SchemaValidationError` (with truncated raw output and Zod issue list) so the node fails transparently.
- Flexible JSON extraction prior to validation: (1) direct object (`structured_output`), (2) raw JSON string, (3) markdown code fence ```` ```json ... ``` ````, (4) last balanced top-level `{ ... }` in the text.

---

## 8. `allowedFiles` Guardrail & Deterministic Verifier (`src/verify/`)

### 8.1 Snapshot & Guardrail Check (`workspaceGuard.ts`)
- **Git command:** `git status --porcelain=v1 -uall -z` (NUL-byte `0x00` separated, no escaping of spaces or Unicode/Vietnamese characters).
- **Accurate NUL-delimited parser:**
  - Split the buffer on `0x00`.
  - For each `XY <path>` record:
    - If `X` or `Y` is in `{'R', 'C'}` (rename/copy), consume the next NUL token as `<origPath>` and track both `<path>` and `<origPath>`.
- **`WorkspaceSnapshot` contents (captured once before the first Codex iteration):**
  - `headCommit`: SHA string from `git rev-parse HEAD` (or `null` if the repo has no commits yet).
  - `entries`: `Record<normalizedPath, { statusCode: string; exists: boolean; workingSha256: string | null; stagedBlobHash: string | null }>`
    - `workingSha256`: SHA-256 of the working-tree file contents (or symlink target hash for symlinks; `null` if deleted).
    - `stagedBlobHash`: index blob hash from `git ls-files -s -z` (also detects when Codex edits and `git add`s an already-staged file).
- **Change detection in `verify_node`:**
  1. Check current `HEAD`: if `currentHead !== baseline.headCommit` → guardrail violation (`Codex modified git HEAD`).
  2. Re-capture current status using the same `git status --porcelain=v1 -uall -z` + SHA-256 logic.
  3. A path `p` is flagged as **modified by Codex** in any of 3 cases:
     - `p` is present now but absent from `baseline.entries` (newly created file, or previously clean file now edited/deleted).
     - `p` is present in both, but `statusCode`, `exists`, `workingSha256`, or `stagedBlobHash` changed (catches overwriting pre-existing dirty files!).
     - `p` was in `baseline.entries` but disappeared from the current status (Codex reverted/deleted/committed an initially dirty file).
  4. Match affected files against `plan.allowedFiles` (normalized `/` relative paths; case-insensitive on `win32` after normalization to match NTFS). Any path not in `allowedFiles` is added to `outOfScopeFiles`.

### 8.2 Deterministic Verifier (`verifier.ts`)
- **`diff` collection (strictly scoped to `changedFiles`):**
  - If `changedFiles.length === 0`: `diff = ""` (never run a repo-wide `git diff`).
  - If `changedFiles.length > 0`: run only `git diff HEAD -- <...changedFiles>` (or `git diff -- <...changedFiles>` combined with `git diff --cached -- <...changedFiles>` if the repo has no commits yet), restricted to the exact `changedFiles` touched by Codex relative to `workspaceBaseline`. Pre-existing dirty files **never** consume the `24,000`-character budget sent to `agy_reviewer`.
  - For newly created untracked files in `changedFiles`, append a header + content block (safely truncated, skipping binary files) into `diff` so `agy_reviewer` can inspect them.
  - Truncate total `diff` at `MAX_DIFF_CHARS` (default `24_000` chars) with suffix `[...diff truncated: N chars omitted]`.
- **Running verify commands:**
  - Accepts `verifyCommands: string[]` (defaults from `VERIFY_COMMANDS`, split on `&&` or JSON array; default `["npm run typecheck", "npm test"]`).
  - Safely tokenize each command into `[executable, ...args]` (supports quoted strings, no shell) and execute via `SubprocessRunner` (`shell: false`, `cwd: repoPath`, `timeoutMs: VERIFY_TIMEOUT_MS`).
  - Fail-fast on the first command with non-zero `exitCode` or timeout.
  - Keep the **trailing** `rawErrorTail` up to `MAX_ERROR_TAIL_CHARS` (default `8_000` chars) because compiler/test errors appear at the end of logs.

---

## 9. Persistence, Observability & CLI

### 9.1 Persistence (`src/persistence/checkpointer.ts`)
- Configuration interface:
  ```ts
  export type CheckpointerConfig =
    | { provider: "memory" }
    | { provider: "sqlite"; connectionString: string }
    | { provider: "postgres"; connectionString: string };
  ```
- `createCheckpointer(config): BaseCheckpointSaver`:
  - `"memory"` → returns `new MemorySaver()`.
  - `"sqlite"` / `"postgres"` → throws an error guiding installation of `@langchain/langgraph-checkpoint-sqlite` / `@langchain/langgraph-checkpoint-postgres` and registration of a custom factory (`createCheckpointer(config, customDrivers)`).
- Always pass `{ configurable: { thread_id } }` on `invoke` / `getState` / resume with `new Command({ resume })`.

### 9.2 Observability (`src/observability/logger.ts`)
- Every node is wrapped with `withStepTelemetry(nodeName, logger, fn)`:
  - Measures `durationMs` via `performance.now()`.
  - Emits structured JSON logs (or pretty format when `LOG_FORMAT=pretty`) per super-step:
    `{ timestamp, threadId, node, iteration, maxIterations, durationMs, status, decision, routeTo }`.
  - Never swallows LangGraph interrupt control-flow exceptions (`isGraphInterrupt(err)` → rethrow as-is while logging `paused_at_interrupt`).

### 9.3 CLI (`src/cli.ts`)
- **v1 execution model (design decision):** Because v1 uses `MemorySaver` (in-memory), `src/cli.ts` operates as a **single-process interactive** runner (pausing at `interrupt()` and resuming within the same CLI session via `readline/promises`, without a cross-process `--resume` flag in v1). Cross-process resume works automatically once a SQLite/PostgreSQL checkpointer is plugged into `createCheckpointer()` in v2; in programmatic API & integration tests, pause/resume by `thread_id` is fully verified via `graph.invoke(new Command({ resume }), { configurable: { thread_id } })`.
- Supported flags:
  - `--task "<task description>"`
  - `--repo "<repo path>"` (default `process.cwd()`)
  - `--dry-run` (uses `MockAgyAdapter` + `MockCodexAdapter` + `MockVerifier`; no real CLI calls and no disk writes)
  - `--dry-run-scenario <approve|revise|escalate>` (selects demo scenario for `--dry-run`, default `revise`)
  - `--auto-approve` (sets `autoApprovePlan: true` to bypass `human_plan_gate`)
  - `--max-iterations <n>` (default `3`)
  - `--thread-id <id>` (defaults to a generated UUID; used as checkpointer key and structured log correlation ID)
- Interactive terminal loop:
  1. Call `graph.invoke(initialInput, config)`.
  2. Check `await graph.getState(config)` for pending `tasks[].interrupts`.
  3. If paused at `human_plan_gate`: print `plan` (steps, allowedFiles, acceptanceCriteria), prompt user for `approve` / `edit` / `reject` via `readline/promises`, then resume with `graph.invoke(new Command({ resume }), config)`.
  4. If paused at `human_escalation`: print reason, `review.issues`, `verifyResult.summary`, prompt for `continue` (instructions + extra iterations) or `abort`, then resume with `Command`.
  5. Repeat until no interrupts remain and print the final summary (`status`, `iteration`, `history`).

---

## 10. Verification Strategy (Test Plan)

Uses **Vitest** (native ESM TypeScript) with 4 test groups:

1. **State & Reducers (`tests/state/workflowState.test.ts`):**
   - Verify the `history` reducer appends entries and trims to at most `N` most recent entries.
   - Verify `PlanSchema` rejects absolute paths / `..` in `allowedFiles` and normalizes `\` → `/`.
2. **Subprocess, SchemaEnforcer & CLI Adapters (`tests/adapters/`):**
   - `SubprocessRunner` tests: Windows timeout truly kills child process trees (spawn a node child creating a kept-alive grandchild and verify grandchild dies after timeout), rejects invalid `.cmd` shims with `shell: false`, resolves `npm.cmd` shims to `node.exe`.
   - `SchemaEnforcer` tests: invalid JSON twice then valid on attempt 3 → succeeds and forwards Zod errors in retry feedback; fails all 3 attempts → throws `SchemaValidationError`.
   - `AgyCliAdapter` & `CodexCliAdapter` tests (using fake node binary scripts, zero tokens): verify flags, AGY `structured_output` envelope parsing, Codex `-o` file reading, and **verify temp directories in `os.tmpdir()` are deleted even on subprocess error/timeout**.
3. **Workspace Guardrail & Verifier on Real Git Repos (`tests/verify/workspaceGuard.test.ts`):**
   - Create real temp git repos in `os.tmpdir()` (cleaned in `afterEach`):
     - Files with spaces and Vietnamese Unicode characters (`thư mục/tệp mẫu.ts`) are parsed accurately thanks to `-z`.
     - Pre-existing dirty file outside `allowedFiles` **untouched by Codex** → **PASS**.
     - Pre-existing dirty file outside `allowedFiles` **overwritten by Codex** → **FAIL** via SHA-256 baseline.
     - New untracked file outside `allowedFiles` → **FAIL**.
     - Truncates `diff` and `rawErrorTail` at exact limits.
4. **Graph Integration Tests (`tests/graph/workflowGraph.test.ts`) — 3 required scenarios + edge cases:**
   - **Scenario 1:** Passes on first iteration (`APPROVE` + `verifyResult.passed === true`) → `status === "DONE"`, `iteration === 1`.
   - **Scenario 2:** Iteration 1 returns `REVISE` with feedback → Iteration 2 Codex receives `review.instructions` and fixes code → `APPROVE` → `status === "DONE"`, `iteration === 2`.
   - **Scenario 3:** Reaches `maxIterations` → triggers `interrupt()` at `human_escalation`, verify snapshot contains interrupt payload, resume via `new Command({ resume: { action: "continue", instructions: "...", extraIterations: 1 } })` → Codex receives user guidance → `APPROVE` → `status === "DONE"`.
   - **Additional edge cases:**
     - `human_plan_gate` pauses on `interrupt()` when `autoApprovePlan: false`; resuming with `action: "edit"` updates `allowedFiles` and succeeds.
     - `human_escalation` resuming with `action: "abort"` → `status === "FAILED"`.
     - Safety guardrail: `agy_reviewer` returning `APPROVE` when `verifyResult.passed === false` cannot finish as `DONE` and is forced into revise/escalation.

---

## 11. Environment Variable Matrix (`.env.example`)

| Variable | Default | Description |
|---|---|---|
| `AGY_MODE` | `cli` | `cli` \| `mock` \| `api` (v2) |
| `CODEX_MODE` | `cli` | `cli` \| `mock` \| `api` (v2) |
| `AGY_BIN` | `agy` | Path or command name for AGY CLI |
| `CODEX_BIN` | `codex` | Path or command name for Codex CLI |
| `AGY_MODEL` | *(empty)* | Model override for AGY CLI (`--model`) |
| `AGY_EFFORT` | *(empty)* | Reasoning effort for AGY (`--effort`) |
| `CODEX_MODEL` | *(empty)* | Model override for Codex CLI (`--model`) |
| `CODEX_EFFORT` | *(empty)* | Reasoning effort for Codex CLI (`--effort`) |
| `CODEX_SANDBOX` | `workspace-write` | `read-only` \| `workspace-write` \| `danger-full-access` |
| `CODEX_APPROVE_FOR_ME` | `false` | Enable `--approve-for-me` flag for `codex exec` |
| `AGENT_TIMEOUT_MS` | `180000` | Timeout (ms) per AGY/Codex invocation |
| `VERIFY_COMMANDS` | `npm run typecheck && npm test` | Default verify command list |
| `VERIFY_TIMEOUT_MS` | `120000` | Timeout (ms) per verify command |
| `MAX_ITERATIONS` | `3` | Default maximum fix iterations |
| `MAX_HISTORY_ENTRIES` | `20` | Maximum `history` entries kept in State |
| `MAX_DIFF_CHARS` | `24000` | Max `git diff` length passed to reviewer |
| `MAX_ERROR_TAIL_CHARS` | `8000` | Max trailing `stdout/stderr` length in `rawErrorTail` |
| `CHECKPOINTER_PROVIDER` | `memory` | `memory` \| `sqlite` (v2) \| `postgres` (v2) |
| `LOG_FORMAT` | `pretty` | `pretty` \| `json` |

---

## 12. Open Design Decisions / Builder Defaults
- **Test framework:** Use **Vitest** (fast native ESM + strict TypeScript compatibility, clean snapshot/mock/timeout support).
- **Package manager:** Use **`npm`** (local environment currently has Node `v26.14.0` + `npm 11.21.3`; `pnpm` is not installed).
- **Automatic `git init`:** Initialize a clean Git repo in `C:\Workspace\Dev\agy-codex-langgraph` when starting implementation to support per-task commits and live testing.
- **`VERIFY_COMMANDS` format:** Support user-friendly `cmd1 && cmd2` syntax (split on `&&` outside quotes into sequential fail-fast commands, each executed with `shell: false`) or JSON array `["npm run typecheck", "npm test"]`.
- **Single-process interactive CLI in v1:** Omit cross-process `--resume` flag in v1 because `MemorySaver` lives only in RAM; `--thread-id` serves as checkpointer key and log correlation ID (cross-process resume unlocks in v2 with SQLite/Postgres).
- **Error boundary for `codex_worker`:** Codex timeouts/non-zero exits convert to `codexResult.status = "FAILED"` and still flow through `verify_node` to catch partial out-of-scope edits; schema errors after 2 retries (`SchemaValidationError`) or errors in `agy_planner`/`agy_reviewer` fail the node with a typed error.
- **`addAllowedFiles` in `human_escalation`:** Uses **union/append** semantics into `state.plan.allowedFiles` (never replaces the existing list) to stay consistent with `workspaceBaseline` captured at the start of the workflow.
