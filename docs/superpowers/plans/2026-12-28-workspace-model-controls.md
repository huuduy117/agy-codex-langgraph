# Workspace Manager & Per-Agent Model/Effort Controls Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task with strict TDD and fresh verification.

**Goal:** Add a local Workspace Manager (saved workspaces, in-app folder browser, Git + verify command inspection) and independent per-agent `model` + `effort` overrides (`AGY Planner`, `Codex Worker`, `AGY Reviewer`) across backend APIs, LangGraph adapter wiring, and the Lunation React Flow UI.

**Architecture:** Extract `workspaceService.ts` and `modelCatalog.ts` under `src/server/` to keep `src/server.ts` focused; add optional `agyReviewer` to `AdapterBundle` and `WorkflowGraphDeps` for zero breaking changes; wire new APIs into React components (`WorkspaceSwitcher`, `FolderBrowserModal`, `AgentConfigControls`) adhering to the Lunation matte-charcoal palette.

**Tech Stack:** TypeScript (strict ESM), Node.js 26, Zod v4, LangGraph.js, Vitest, React 19, Vite 6, `@xyflow/react`, Lucide React.

**Spec:** `docs/superpowers/specs/2026-12-28-workspace-model-controls-design.md`

## Global Constraints
- Server binds strictly to `127.0.0.1`; `SubprocessRunner` stays strictly `shell: false`.
- Existing 59 Vitest tests, CLI (`src/cli.ts`), and `createWorkflowGraph()` callers remain 100% backward compatible.
- Effort levels match `agy.EXE --effort`: `none | low | medium | high | xhigh | max` (plus unset = CLI/env default).
- UI adheres to Lunation neutral ramp (`#19191C`, `#18181A`, `#161618`, `#2A2A2E`, `#DC7D56`), 4px grid, sentence case, and zero visual slop.

## Review Focus
1. `GET /api/fs/list` on nonexistent path, file path (not directory), or unreadable system directory must return clean HTTP 400/404 or skip unreadable children without crashing the server.
2. `POST /api/workspaces/inspect` on a non-Git directory or an empty Git repo (unborn `HEAD`) must return `isGitRepo: false` or `branch: null` cleanly rather than throwing 500.
3. `GET /api/models` when `agy models` fails, times out, or emits stderr noise (`Fetching available models...`) must fall back cleanly and never return 500.
4. `wrapAdaptersForStreaming` in `src/server.ts` must dispatch `agy_reviewer` calls to `rawAdapters.agyReviewer ?? rawAdapters.agy`, not accidentally drop the reviewer's dedicated model/effort override.
5. `POST /api/runs` with `dryRun: false` and an invalid/nonexistent `repoPath` must reject early with HTTP 400 instead of failing mid-graph.

---

### Task 1: Workspace Service & Model Catalog Backend Modules

**Files:**
- Create: `src/server/workspaceService.ts`
- Create: `src/server/modelCatalog.ts`
- Test: `tests/server/workspaceAndModels.test.ts`

**Interfaces:**
- Produces `listDirectoryEntries(targetPath?: string): Promise<FsListResult>`
- Produces `inspectWorkspace(targetPath: string, runner?: SubprocessRunnerFn): Promise<WorkspaceInspection>`
- Produces `EFFORT_LEVELS`, `EffortLevelSchema`, `AgentRuntimeConfigSchema`, `RunAgentConfigsSchema`, `parseAgyModelsOutput`, `parseCodexConfigToml`, `createModelCatalogService`

- [ ] **Step 1:** Write failing unit tests in `tests/server/workspaceAndModels.test.ts` covering:
  - `listDirectoryEntries` on a temp directory with nested folders (one containing `.git`, one plain), invalid/non-directory path rejection (`FsPathError` with `statusCode: 400`).
  - `inspectWorkspace` on (a) real temp Git repo with dirty file + `package.json` (`typecheck` + `test` scripts -> `suggestedVerifyCommands`), (b) non-Git folder (`isGitRepo: false`), (c) nonexistent path (`exists: false`).
  - `parseAgyModelsOutput` filtering `Fetching available models...` noise and deduplicating tab-separated models.
  - `parseCodexConfigToml` reading top-level `model` and `model_reasoning_effort` while ignoring comments and nested `[table]` sections.
  - `createModelCatalogService` caching CLI responses, supporting `forceRefresh`, and falling back cleanly on CLI failure.
- [ ] **Step 2:** Run `npx vitest run tests/server/workspaceAndModels.test.ts` and verify RED failure.
- [ ] **Step 3:** Implement `src/server/workspaceService.ts` and `src/server/modelCatalog.ts`.
- [ ] **Step 4:** Re-run `npx vitest run tests/server/workspaceAndModels.test.ts` and verify GREEN pass.

---

### Task 2: Per-Agent Adapter Factory, Graph Wiring & HTTP Endpoints

**Files:**
- Modify: `src/adapters/types.ts`
- Modify: `src/adapters/factory.ts`
- Modify: `src/graph/workflowGraph.ts`
- Modify: `src/server.ts`
- Test: `tests/adapters/cliAdapters.test.ts`
- Test: `tests/server/server.test.ts`

**Interfaces:**
- Consumes: `workspaceService.ts`, `modelCatalog.ts`
- Produces:
  - `AdapterBundle.agyReviewer?: AgyAdapter`, `WorkflowGraphDeps.agyReviewer?: AgyAdapter`
  - `CreateAdaptersOptions.agentConfigs?: PerAgentOverrides`
  - HTTP endpoints: `GET /api/models`, `GET /api/fs/list`, `POST /api/workspaces/inspect`
  - Extended `POST /api/runs` accepting `agentConfigs` & `verifyCommands`, returning resolved values on `RunSnapshot`.

- [ ] **Step 1:** Add failing tests:
  - In `tests/adapters/cliAdapters.test.ts`: `createAdapters` builds distinct `agy` (Planner), `agyReviewer` (Reviewer), and `codex` (Worker) adapters with independent `--model` and `--effort` overrides; `createWorkflowGraph` invokes `agyReviewer` on review step while invoking `agy` on plan step.
  - In `tests/server/server.test.ts`: `GET /api/models`, `GET /api/fs/list` (valid + invalid path 400), `POST /api/workspaces/inspect`, `POST /api/runs` with `agentConfigs` + `verifyCommands` persisted on snapshot, and `POST /api/runs` rejecting nonexistent `repoPath` with HTTP 400 when `dryRun: false`.
- [ ] **Step 2:** Run Vitest on those two files and verify RED failure.
- [ ] **Step 3:** Update `src/adapters/types.ts`, `src/adapters/factory.ts`, `src/graph/workflowGraph.ts`, and `src/server.ts` (including fixing `wrapAdaptersForStreaming` to delegate `review` to `agyReviewer ?? agy`).
- [ ] **Step 4:** Run full `npm test` and `npm run typecheck` and verify GREEN pass.

---

### Task 3: Frontend API Client, Workspace Switcher & Folder Browser Modal

**Files:**
- Modify: `web/src/types.ts`
- Modify: `web/src/api.ts`
- Create: `web/src/components/FolderBrowserModal.tsx`
- Create: `web/src/components/WorkspaceSwitcher.tsx`
- Modify: `web/src/styles/lunation.css`

**Interfaces:**
- Produces `fetchModelCatalog`, `listDirectory`, `inspectWorkspaceApi` in `web/src/api.ts`.
- Produces `SavedWorkspace`, `WorkspaceSwitcher`, and `FolderBrowserModal` components.

- [ ] **Step 1:** Extend `web/src/types.ts` and `web/src/api.ts` with workspace, directory listing, model catalog, and per-agent config types and fetch helpers.
- [ ] **Step 2:** Build `FolderBrowserModal.tsx` (drive chips, parent navigation, filter input, Git repo badges, select button) and `WorkspaceSwitcher.tsx` (top-navbar popover with saved workspace list, Git status inspection, per-workspace `verifyCommands` editor, direct path add + Browse trigger).
- [ ] **Step 3:** Add Lunation-consistent CSS styles in `web/src/styles/lunation.css` (matte charcoal surfaces, `1px` hairlines, 4px grid, no glows/gradients).

---

### Task 4: Per-Agent Model & Effort UI Controls + Canvas Integration

**Files:**
- Create: `web/src/components/AgentConfigControls.tsx`
- Modify: `web/src/components/WorkflowCanvas.tsx`
- Modify: `web/src/components/StudioPanel.tsx`
- Modify: `web/src/components/RunsAndChecksViews.tsx`
- Modify: `web/src/App.tsx`

**Interfaces:**
- Consumes `ModelCatalog`, `RunAgentConfigs`, `WorkspaceSwitcher`, `FolderBrowserModal`.
- Connects canvas sub-node clicks (`agy_planner_model`, `codex_worker_model`, `agy_reviewer_model`) to inline model/effort editors in `StudioPanel`, plus quick 3-agent modal from composer/settings, and updates canvas sub-node labels + `RunsView` metadata.

- [ ] **Step 1:** Create `AgentConfigControls.tsx` (reusable single-agent Model + Custom Model + Effort editor + 3-agent modal view).
- [ ] **Step 2:** Update `WorkflowCanvas.tsx` so the 3 circular sub-nodes show effective model & effort (truncated cleanly, zero overlap).
- [ ] **Step 3:** Update `StudioPanel.tsx`, `RunsAndChecksViews.tsx`, and `App.tsx` to persist workspaces & agent configs in `localStorage`, wire `WorkspaceSwitcher` into navbar, wire `Agents` button in composer + Settings rail button, and display inline per-agent config in `Inspect` tab.
- [ ] **Step 4:** Build backend + frontend (`npm run typecheck`, `npm run build`, `npm --prefix web run build`) and confirm zero errors.

---

### Task 5: Full Verification, Live Browser QA & Local Commit

- [ ] **Step 1:** Run full test suite (`npm test`), backend typecheck/build, and frontend build.
- [ ] **Step 2:** Start local UI server on a fresh port and verify interactively via browser subagent:
  - Open Workspace Switcher → open Folder Browser modal → inspect a real folder → add/switch workspace and verify Git branch/verifyCommands display.
  - Open Agents Model & Effort modal + click circular sub-nodes (`agy_planner_model`, `codex_worker_model`, `agy_reviewer_model`) → choose distinct models & efforts (including a custom model) → verify canvas sub-node labels update immediately.
  - Launch a dry-run flow with the configured workspace & agent overrides → verify `POST /api/runs` succeeds, `RunSnapshot` displays chosen models/efforts, and zero console errors occur.
- [ ] **Step 3:** Fix any visual/functional defects found in live QA, re-run full verification, and commit cleanly on `main`.
