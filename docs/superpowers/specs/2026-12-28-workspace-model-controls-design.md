# Brief Design: Workspace Manager & Per-Agent Model/Effort Controls

- **Date:** 2026-12-28
- **Project:** `C:\Workspace\Dev\agy-codex-langgraph`
- **Status:** Approved
- **Scope:** Extend the local HTTP/SSE backend bridge (`src/server.ts`), adapter factory/graph, and Lunation React Flow UI (`web/`) to manage multiple local workspaces and independently configure `model` + `effort` for the 3 agents (`AGY Planner`, `Codex Worker`, `AGY Reviewer`).

---

## 1. Goals & Context

### Intent & Why
In v1, `repoPath` was a text input hidden when `Dry-run` was enabled, `verifyCommands` was fixed globally via `.env`, and `AGY_MODEL` / `AGY_EFFORT` / `CODEX_MODEL` / `CODEX_EFFORT` could not be changed in the UI (and Planner and Reviewer shared a single `AgyAdapter` instance). This upgrade lets users switch/add local workspaces with Git inspection and per-repo verify commands, and tune model/effort independently per agent before each run while keeping the clean Lunation aesthetic intact.

### CLI Reality Verified Locally
- `agy.EXE models` outputs a tab-separated `id\tDisplay Name` list (23 available models: `gemini-4-neon-*`, `gemini-4-carbon-*`, `gemini-helium-*`, `gemini-4-hydrogen-*`, `gemini-pro-orchestrator*`, `claude-opus-5-5-*`, `claude-sonnet-5-5-*`).
- `agy.EXE --effort` accepts `none | low | medium | high | xhigh | max`.
- `codex.exe` accepts `-m/--model` and `--effort`; local defaults live in `~/.codex/config.toml` (`model = "gpt-6.3-astra"`, `model_reasoning_effort = "medium"`).

### Non-Goals & Constraints
- No external network exposure: all new endpoints (`/api/fs/list`, `/api/workspaces/inspect`, `/api/models`) run only on the `127.0.0.1`-bound server.
- Maintain 100% backward compatibility with CLI (`src/cli.ts`), `createWorkflowGraph()`, and all 59 existing tests.
- Do not cram 6 static dropdowns into the composer; preserve the clean, flat, minimal 4-zone Lunation layout.

---

## 2. Chosen Approach

1. **Workspace Picker:** Chose **in-app Folder Browser modal + direct path input** via `GET /api/fs/list` and `POST /api/workspaces/inspect`, storing the workspace list in `localStorage`. Rejected Windows native `FolderBrowserDialog` because it easily loses window focus and cannot be automated in headless browsers.
2. **Agent Model & Effort UX:** Chose **attaching controls directly to the 3 circular canvas sub-nodes (`Inspect` tab) + a quick popover/modal trigger for all 3 agents from the composer**, instead of placing 6 static selects at the bottom of the Studio panel and breaking Lunation's proportions.

---

## 3. Detailed Design

### 3.1 Backend
- **`src/server/workspaceService.ts`:**
  - `listDirectoryEntries(targetPath?)`: lists drives (Windows) or subdirectories along with an `isGitRepo` flag (checks existence of `.git`), returning `{ currentPath, parentPath, drives, entries }`.
  - `inspectWorkspace(targetPath)`: verifies existence/directory status, runs `git rev-parse` + `git status --porcelain=v1 -uall -z` to obtain `isGitRepo`, `gitRoot`, `branch`, `dirtyCount`, and reads `package.json` to suggest `suggestedVerifyCommands`.
- **`src/server/modelCatalog.ts`:**
  - Standard schemas `EffortLevelSchema` (`none | low | medium | high | xhigh | max`), `AgentRuntimeConfigSchema`, `RunAgentConfigsSchema`.
  - `parseAgyModelsOutput(stdout)` & `parseCodexConfigToml(raw)`.
  - `createModelCatalogService(...)`: invokes `agy models` with timeout + in-memory cache + safe fallback; reads `~/.codex/config.toml` + fallback Codex model list.
- **Adapter Factory & Graph (`src/adapters/types.ts`, `src/adapters/factory.ts`, `src/graph/workflowGraph.ts`):**
  - Add `PerAgentOverrides` to `CreateAdaptersOptions`, enabling independent creation of `agy` (Planner), `agyReviewer` (Reviewer when configured differently from Planner), and `codex` (Worker) with distinct `model` & `effort`.
  - Add optional `agyReviewer?: AgyAdapter` to `WorkflowGraphDeps` (falls back to `deps.agy`).
- **HTTP Bridge (`src/server.ts`):**
  - Add `GET /api/models` (`?refresh=1`), `GET /api/fs/list`, `POST /api/workspaces/inspect`.
  - Extend `GET /api/health` to also return `agyModel`, `agyEffort`, `codexModel`, `codexEffort`.
  - Extend `POST /api/runs` to accept `agentConfigs` and `verifyCommands`; fail-fast `400` if `dryRun === false` and `repoPath` does not exist or is not a directory; store effective `agentConfigs` and `verifyCommands` in `RunSnapshot`.

### 3.2 Frontend (`web/src/`)
- **`WorkspaceSwitcher.tsx` + `FolderBrowserModal.tsx`:**
  - Mounted directly on the top-left breadcrumb (`Workspace / AGY · Codex Flow`), displaying active repo name + branch/dirty indicator.
  - Persists workspace list (`id`, `name`, `repoPath`, `verifyCommands`) in `localStorage`, supporting quick switch, add via path input or in-app folder browser, Git check + suggested verify commands, per-workspace `verifyCommands` editing, and deletion.
- **`AgentConfigControls.tsx` + `StudioPanel.tsx` + `WorkflowCanvas.tsx`:**
  - Persists `agentConfigs` (`agyPlanner`, `codexWorker`, `agyReviewer`) in `localStorage`.
  - Allows selecting models from the dynamic `/api/models` list **or entering a custom model name**, paired with an `Effort` dropdown (`Default | none | low | medium | high | xhigh | max`) and a refresh button.
  - Editable directly by clicking each circular canvas sub-node (`Inspect` tab) or opening the quick **Agents** panel from the composer / Settings icon on the left rail.
  - The 3 circular canvas sub-nodes clearly display the active model + effort labels.
