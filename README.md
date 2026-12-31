<div align="center">

# ⚡ Flow Studio

**Multi-Agent Coding Workflows with Guardrails You Can Actually Audit.**

Orchestrate **Antigravity (AGY)**, **Codex**, and **Claude Code** on a durable **LangGraph.js** state machine—with exact-file scope locks, hash-verified tests, replay-safe human approvals, crash recovery, and zero-trust CI handoffs.

[![Node.js 22+](https://img.shields.io/badge/node-%3E%3D22-339933?style=flat-square&logo=node.js&logoColor=white)](package.json)
[![LangGraph.js](https://img.shields.io/badge/LangGraph.js-1.1-1C3C3C?style=flat-square)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white)](tsconfig.json)
[![Zod v4](https://img.shields.io/badge/Zod-v4-3E67B1?style=flat-square)](package.json)
[![SQLite Checkpointer](https://img.shields.io/badge/state-SQLite%20Durable-003B57?style=flat-square&logo=sqlite&logoColor=white)](src/persistence/checkpointer.ts)

[**60s Quickstart**](#-try-it-in-60-seconds-zero-tokens) · [**Why Flow Studio?**](#-why-this-exists) · [**Architecture**](#-architecture) · [**Real CLI Setup**](#-run-with-real-clis) · [**Advanced Workflows**](#-advanced-workflows) · [**Contributing**](CONTRIBUTING.md) · [**Security**](SECURITY.md)

</div>

---

## 🔥 Why This Exists

Autonomous coding agents are brilliant—until they touch files outside the task, rewrite tests to make themselves pass, burn your budget in a retry loop, or crash mid-edit with no way to recover.

**Flow Studio** turns ad-hoc agent prompts into a **verifiable engineering pipeline**: separate the **Planner**, the **Worker**, and the **Reviewer**, lock down exactly what can be edited, and make every state transition replay-safe and inspectable in a visual DAG UI or CLI.

| Without guardrails | With Flow Studio |
| --- | --- |
| Agent silently edits 14 unrelated files | **`WorkspaceGuard`** enforces exact `allowedFiles` (no globs, no `..`, no absolute paths) using `git status --porcelain=v1 -uall -z` + SHA-256 baselines |
| Agent weakens a failing test to turn GREEN | **Hash-locked tests**: Worker writes tests first, test file hashes are locked across implementation, and CI receipts bind to commit SHA + base + test hash |
| Process crashes → half-edited mystery state | **SQLite checkpointing + recovery UI** shows exact diffs against `HEAD`, flags uncertain external calls, and resumes safely without blind retries |
| Endless retry loops drain API credits | **Hard budget guardrails** (`STUDIO_BUDGET`) reserve model attempts *before* sending—including schema retries—and preserve unknown usage as `unknown` |
| Blindly trusting "LGTM" from a single model | **Role separation across runtimes**: mix AGY, Codex, and Claude Code with independent model & effort tiers per role |
| No visibility until the diff lands | **Workflow Studio** (React + `@xyflow/react`) streams every super-step live over SSE with interactive plan, review, escalation, and CI gates |

---

## 🚀 Try It in 60 Seconds (Zero Tokens)

Dry-run mode uses deterministic mock adapters (`MockAgyAdapter`, `MockCodexAdapter`, `MockVerifier`). **No logins, no API keys, no cost.**

**Requirements:** Git, Node.js 22+, npm.

```sh
git clone https://github.com/huuduy117/agy-codex-langgraph.git
cd agy-codex-langgraph
npm ci
npm ci --prefix web
npm run ui
```

1. Open **[http://127.0.0.1:5173/](http://127.0.0.1:5173/)**
2. Click **New task → Dry-run (Mock) → Scenario: `approve` → Clarify: `Always`**
3. Uncheck **Auto-approve plan**
4. Enter `"Improve Dry-run instructions in README.md"` and click **Launch workflow run**
5. When asked a clarifying question, enter `"Add a runnable example and how to recognize DONE"` and click **Send answer**
6. Open **View plan**, inspect `AC1`, and click **Approve plan** → watch the graph hit **`DONE`** in one loop

### Or run straight from your terminal

```sh
# 1. Approve on the first pass (auto-approve plan)
npm run dry-run -- --auto-approve --dry-run-scenario approve --task "Add validation to login API"

# 2. REVISE on pass 1 → Worker fixes feedback → APPROVE on pass 2
npm run dry-run -- --auto-approve --dry-run-scenario revise --task "Optimize config parser"

# 3. Interactive Human-in-the-Loop (plan gate + max-iterations escalation)
npm run dry-run -- --dry-run-scenario escalate --max-iterations 2 --task "Refactor cache layer"
```

---

## 🧠 Architecture

Every workflow run is a deterministic **LangGraph.js `StateGraph`** with strict Zod v4 schemas, conditional routing, and replay-safe `interrupt()` gates.

```mermaid
flowchart TD
    START([START]) -->|Off| agy_planner
    START -->|Auto / Always| requirements_context
    requirements_context -->|clear| agy_planner
    requirements_context --> clarify
    clarify -->|ready| agy_planner
    clarify -->|ask| read_requirement
    read_requirement -->|verified| clarify
    read_requirement -->|needs user| question_gate
    question_gate -->|answer| clarify
    agy_planner -->|Epic draft| END
    agy_planner --> human_plan_gate
    human_plan_gate -->|approve / edit / autoApprovePlan| prepare_workspace
    prepare_workspace -->|Real CLI| write_tests --> codex_worker
    prepare_workspace -->|Dry-run| codex_worker
    human_plan_gate -->|reject -> FAILED| END([END])
    codex_worker --> verify_node
    verify_node --> agy_reviewer
    agy_reviewer -->|Approved Dry-run| END
    agy_reviewer -->|Approved Real CLI| prepare_ci --> await_ci
    await_ci -->|failed with log| human_escalation
    await_ci -->|passed| final_gate
    final_gate -->|integrate| END
    await_ci -->|passed without final review| END
    agy_reviewer -->|"REVISE & iteration < maxIterations"| prepare_workspace
    agy_reviewer -->|"BLOCKED or iteration >= maxIterations"| human_escalation
    human_escalation -->|"continue (+extraIterations, guidance, addAllowedFiles)"| prepare_workspace
    human_escalation -->|"abort -> FAILED"| END
```

---

## ✨ What Makes It Different

- **🛡️ Exact-File Containment (`WorkspaceGuard`)** — Every plan specifies exact relative repo paths. Globs, absolute paths, and `..` traversal are rejected by Zod before the worker ever executes.
- **🔒 Hash-Locked Test Evidence & CI Handoff** — In Real CLI mode, approved test files are written first and their hashes stay locked across implementation. The workflow verifies Git scope and waits for real CI receipts matching the exact commit SHA, base, and RED→GREEN evidence.
- **🔀 Multi-Runtime Role Separation** — Configure **AGY**, **Codex**, and **Claude Code** independently per role (`Planner`, `Worker`, `Reviewer`) with dynamic model discovery and effort levels (`none` → `max`).
- **💬 Smart Clarification Interview** — Optional per-task `Off | Auto | Always` mode (default: `Off`). A read-only requirement reader resolves facts already in the repo before bothering you; only genuine ambiguities hit the human `question_gate`. Editing an earlier answer invalidates dependent decisions cleanly.
- **♻️ Durable State, Queues & Crash Recovery** — Every snapshot, config, log, queue order, and LangGraph checkpoint persists in SQLite (`~/.agy-codex/studio.sqlite`). Independent workspaces run in parallel while each Git worktree gets its own serialized FIFO queue.
- **🪟 Hardened Windows & Cross-Platform Execution** — Always spawns with `shell: false`, closes `stdin` immediately to prevent EOF hangs, validates `.cmd`/`.bat` shims instead of falling back to a shell, and kills full process trees on timeout (`taskkill /T /F` on Windows).
- **🎯 Schema Enforcement with Safe Retries** — Structured outputs are validated against strict Zod v4 JSON Schemas (`runWithSchemaRetry`, max 2 retries). On schema retry, Codex is automatically downgraded to **`-s read-only`**.
- **📊 Cost, Budget & Exportable Reports** — Track calls, duration, tokens, and USD (when adapter metadata provides pricing) without fabricating estimates. Export full run reports via UI or `GET /api/runs/<threadId>/report`.

---

## 🖥️ Workflow Studio

Run the API/SSE bridge (`127.0.0.1:4380`) + React canvas (`http://127.0.0.1:5173`) together:

```sh
npm run ui
```

Or build and serve everything from one port (`http://127.0.0.1:4380`):

```sh
npm run ui:build
npm run server
```

Highlights inside Studio:
- **Live DAG Canvas** (`@xyflow/react`) — Watch active nodes, visited edges, and pinned human gates update in real time.
- **Multi-Workspace Manager** — Switch between saved repos, browse local directories (`/api/fs/list`), and inspect live Git branch/dirty status (`/api/workspaces/inspect`).
- **Per-Agent Model & Effort Picker** — Click any sub-node (`Planner`, `Worker`, `Reviewer`) or open **Models** to override model & reasoning effort independently.
- **Diff, Checks & Logs** — Inspect diffs filtered to `changedFiles`, verify scope & chunked reviews, and review structured step logs.
- **Replay-Safe HITL** — Decisions persist before acknowledgement; stale versions are rejected; old checkpoints stay readable.

---

## 🔧 Run with Real CLIs

Copy `.env.example` to `.env`:

```sh
cp .env.example .env
```

```powershell
# PowerShell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

| Variable | Default | Purpose |
| --- | --- | --- |
| `AGY_MODE` / `CODEX_MODE` | `cli` | `cli` \| `mock` \| `api` (reserved for v2) |
| `AGY_BIN` / `CODEX_BIN` | `agy` / `codex` | Explicit path to the real CLI executable |
| `AGY_MODEL` / `AGY_EFFORT` | *(empty)* | Override `--model` / `--effort` for AGY |
| `CODEX_MODEL` / `CODEX_EFFORT` | *(empty)* | Override `--model` / `--effort` for Codex |
| `CODEX_SANDBOX` | `workspace-write` | `read-only` \| `workspace-write` \| `danger-full-access` (schema retries always force `read-only`) |
| `CODEX_APPROVE_FOR_ME` | `false` | Pass `--approve-for-me` for auto-review approval in `codex exec` |
| `STUDIO_CLARIFICATION_MODE` | `off` | Default clarification mode (`off` \| `auto` \| `always`) |
| `STUDIO_CLARIFICATION_MAX_ROUNDS` | `8` | Max clarifying questions per run |
| `AGENT_TIMEOUT_MS` / `VERIFY_TIMEOUT_MS` | `180000` / `120000` | Timeout before killing the entire process tree |
| `STUDIO_DB_PATH` | `~/.agy-codex/studio.sqlite` | Override local SQLite path (keep outside repo) |

Launch against a real repository:

```sh
npm run cli -- --repo "/path/to/your-repo" --task "Fix null handling in src/auth.ts"
```

> **Windows tip (`codex-cli 0.180.0+`):**
> The `--full-auto` flag was removed in newer releases. `CodexCliAdapter` passes `-s workspace-write` and closes `stdin` immediately (`child.stdin.end()`). If your `~/.codex/config.toml` sets `approval_policy = "on-request"` with `approvals_reviewer = "user"`, enable `CODEX_APPROVE_FOR_ME=true` in `.env` or pass `CODEX_EXTRA_ARGS=--approvals-reviewer auto_review`.

---

## 🧩 Advanced Workflows

<details>
<summary><b>Isolated Git Worktrees & Final Local Integration</b> (<code>STUDIO_WORKTREES</code>, <code>STUDIO_FINAL_REVIEW</code>)</summary>

Set `STUDIO_WORKTREES` to a directory outside all repositories before starting Studio or the CLI. Each Real CLI task gets its own `studio/...` branch from `HEAD` without copying secrets or private configs.

Optional `STUDIO_NPM_CI=true` runs `npm ci --ignore-scripts --no-audit --no-fund` inside trusted repos containing a `package-lock.json` before planning.

When `STUDIO_FINAL_REVIEW=true` (requires `STUDIO_WORKTREES` and `STUDIO_GATES`), Studio prepares a candidate commit using a temporary index with only approved files, verifies Git scope & CI receipts on that exact candidate SHA, and waits for explicit **`Integrate locally`** (`fast-forward` only—never force-pushes, never auto-merges on plan approval, never deploys).

</details>

<details>
<summary><b>Epics & Task Dependency Graphs</b></summary>

With final review enabled, open **Epics** in Studio to break a large goal into up to 50 dependent tasks—either proposed by the AGY Planner or imported as JSON:

```json
{
  "id": "billing-1",
  "slots": 1,
  "criteria": ["Invoice API stays compatible"],
  "tasks": [
    { "key": "A", "task": "Update schema", "depends": [], "files": ["schema.ts"], "resources": ["db"], "criteria": [1] },
    { "key": "B", "task": "Update API", "depends": ["A"], "files": ["api.ts"], "resources": ["db"], "criteria": [1] }
  ]
}
```

Tasks sharing files or named resources serialize automatically; set `slots: 2` only when test environments are truly isolated. Each sub-task carries its own Epic CI receipt on the candidate SHA, and **Replace failed task** spins up a scoped recovery thread while preserving downstream dependencies.

</details>

<details>
<summary><b>Project Rules & Architectural Boundary Checks</b> (<code>STUDIO_RULES</code>)</summary>

Bind allowed rule documents per Git root (max 16 files, 48 KB total, text files from the current commit only):

```powershell
$env:STUDIO_RULES='[{"root":"C:/Workspace/billing","sources":[{"path":"AGENTS.md"},{"path":"docs/architecture.md","scope":"src/ui"},{"path":"docs/adr/001.md"}]}]'
```

Documents marked `Status: superseded`, `deprecated`, `obsolete`, `retired`, or `@inactive` are excluded automatically. Conflicting `@require key=value` rules block execution until resolved. Pair with `scripts/check-boundaries.mjs` in CI to enforce import boundaries between modules.

</details>

<details>
<summary><b>Required Checks, Scope Analysis & Chunked Diff Review</b> (<code>STUDIO_GATES</code>)</summary>

Declare the repository's CI checks before creating Real CLI tasks:

```powershell
$env:STUDIO_GATES='{"checks":[{"name":"Types","command":"npm run typecheck"},{"name":"Unit","command":"npm test"},{"name":"Build","command":"npm run build"},{"name":"Web","command":"npm run ui:build","paths":["web/"]}],"manual":[]}'
```

- **Static scope analysis** scans the Git index (up to 4,000 files / 128 KiB each / 8 MiB total, 3 dependency hops) to flag related callers, tests, and unresolved imports at the Plan Gate—while keeping write permissions strictly limited to `allowedFiles`.
- **Chunked full-diff review** splits large changes into bounded chunks (up to 24,000 chars per chunk, 64 chunks / 1 MiB budget) with synthesis. Binary files, read errors, or over-budget diffs require explicit human confirmation.

</details>

<details>
<summary><b>Budgets, Reports, History & Recovery</b> (<code>STUDIO_BUDGET</code>, <code>STUDIO_RETENTION_DAYS</code>)</summary>

```powershell
$env:STUDIO_BUDGET='{"task":{"calls":8,"ms":600000},"epic":{"calls":40}}'
$env:STUDIO_RETENTION_DAYS='30'
```

- `calls` counts every model invocation, including schema retries.
- `ms` tracks measured agent, verify, and integration time; `tokens` and `usd` are optional caps.
- Export run reports from **Runs** / **Checks** or `GET /api/runs/<threadId>/report`.
- History defaults to 50 runs per page (`queueId`, `before`, `limit` 1–100, `offset`) and is never auto-deleted. Protected runs (waiting, queue-blocking, Epic-owned, or holding a worktree) cannot be purged.
- **Database safety:** SQLite stores prompts, logs, and diffs unencrypted—never put secrets in prompts or check commands, and run only in a trusted local environment.

</details>

---

## 📁 Project Layout

```text
src/
├── adapters/      # AGY, Codex, Claude Code & Mock adapters, schema retry, safe subprocess runner
├── config/        # Zod env validation & per-role model tier tables
├── graph/         # Pure conditional routing & LangGraph.js StateGraph assembly
├── nodes/         # Clarify, Planner, Worker, Verify, Reviewer, Rules, Lessons, Integration
├── observability/ # Structured super-step logger & metrics/budget tracking
├── persistence/   # MemorySaver / SQLite checkpointer & Studio run store
├── server/        # Queues, recovery, Epics, worktrees, model catalog, workspace service
├── state/         # Zod v4 schemas, clarification state & LangGraph Annotation.Root
├── verify/        # WorkspaceGuard, deterministic verifier, coverage & targeted test runner
├── cli.ts         # Single-process interactive CLI
├── index.ts       # Public TypeScript API exports
└── server.ts      # HTTP/SSE bridge & production UI server
web/src/           # React + @xyflow/react Workflow Studio UI
scripts/           # Dev launcher, boundary checker & Studio acceptance scripts
tests/             # Vitest unit & integration suites
```

---

## 🧪 Verification & Contributing

CI (`.github/workflows/ci.yml`) runs lint, formatting, typecheck, build, full test suites, and Playwright browser regressions.

For local verification of a single affected test file:

```sh
npx vitest run tests/graph/interview.test.ts --silent --reporter=dot
```

See [**CONTRIBUTING.md**](CONTRIBUTING.md) for the PR workflow, [**AGENTS.md**](AGENTS.md) for repository guardrails and architecture rules, [**SECURITY.md**](SECURITY.md) for reporting vulnerabilities, and the [**Grill-Me Stage 6 Pilot Report**](docs/superpowers/plans/2026-12-30-grill-me-stage-6.md) for design & acceptance history.

---

<div align="center">

**Built for teams that want agentic speed *and* engineering proof.**

If Flow Studio saved you from a runaway agent diff, consider giving it a ⭐ on GitHub.

</div>
