# Agent Crew & Nightshift Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Selectively integrate strong mechanisms from `hongbietcode/agent-crew` and `nightshift` into Flow Studio (`agy-codex-langgraph`) to improve review quality, optimize cost per task complexity, support non-blocking queues, accumulate cross-task lessons, quickly import Markdown checklists, and expand to multiple runtimes while preserving Flow Studio's deterministic orchestrator architecture and safety guards.

**Architecture:** Implement across **3 independent Phases** (each Phase is a separate PR with its own tests and no breaking changes to existing features): Phase 1 tightens Reviewer/Worker prompts, adds cost-tier Model Routing, and adds fan-out rules for the Epic Planner; Phase 2 adds Parked Queue mode on isolated worktrees, a 5-level remediation ladder + untrusted cross-task `epicNotes` memory, and a Markdown checklist import parser; Phase 3 expands multi-runtime support with `ClaudeCliAdapter` going through the same adapter interface, `schemaEnforcer`, and `WorkspaceGuard`.

**Tech Stack:** TypeScript (ESM, `.js` suffix for relative imports in `src/`), Node.js >= 22, LangGraph.js (`@langchain/langgraph`), Zod v4, SQLite (`@langchain/langgraph-checkpoint-sqlite`), React + `@xyflow/react` (`web/`), Vitest.

**Source reference:** Comparative analysis with `hongbietcode/agent-crew` (`skills/agent-crew/SKILL.md`, `plugins/nightshift/README.md`, `plugins/nightshift/agents/reviewer.md`, `plugins/nightshift/rules/shift.md`).

## Global Constraints

- **Architecture & Invariants (`AGENTS.md`):** Keep Dry-run on mock adapters; keep Clarification default `off`; preserve `WorkspaceGuard`, exact `allowedFiles` (forbid `*`/`?` globs, absolute paths, `..`), and keep plan approval separate from local integration (`STUDIO_FINAL_REVIEW`).
- **Backward Compatibility:** Every new field on `RunSnapshot`, `EpicSchema`, `PlanSchema`, `CodexExecutionSchema`, or `ReviewSchema` must be optional and have a safe read path for old checkpoints/SQLite snapshots in `src/persistence/runStore.ts`.
- **Untrusted Context:** All learned notes (`epicNotes`) or imported Markdown checklist contents must be labeled as untrusted data (similar to `rulesPrompt` in `src/nodes/projectRules.ts`) — never auto-register shell/CI commands, grant permissions, or widen file scope.
- **ESM & Windows:** Relative imports in `src/` keep the `.js` suffix; all CLI subprocesses go through `runSubprocess` (`shell: false`, close `stdin` immediately, kill process trees with `taskkill /T /F` on Windows).
- **CI-first Verification (`AGENTS.md`):** Locally, only run the single affected test file using `npx vitest run <test-file> --silent --reporter=dot`. Leave lint, format, typecheck, build, browser regression, and the full suite to CI (`.github/workflows/ci.yml`).
- **Scope Hygiene:** Do not replace `StateGraph`/SQLite with terminal scraping; do not let workers choose file scope or commit/push past approval gates.

## Review Focus

1. **Old snapshots in SQLite:** `RunStore.load()` and resume must work normally when old snapshots lack `tier`, `parked`, `parkedReason`, `epicNotes`, `learned`, `remediationLevel`, or `runtime` — verified in Task 1.2, Task 2.1, and Task 2.2.
2. **Model Routing precedence:** Manual overrides from UI/CLI (`agentConfigs`) must always beat `tier` presets, and AGY models with effort suffixes must still pass through `resolveCompatibleAgyEffort()` so no conflicting `--effort` flag is passed — verified in Task 1.2.
3. **Parked Queue safety:** Allow a later task to run while an earlier task is `parked` only when **both enable isolated worktrees (`isolate: true`)** and **have no overlapping `depends`, `files`, or `resources`**; tasks sharing the base repo must never jump ahead — verified in Task 2.1.
4. **Injection protection for Checklists & `epicNotes`:** Never parse `check:` lines from Markdown checklists into auto-executed commands; keep them only as text acceptance criteria for operator approval, and wrap `epicNotes` with an untrusted header plus line/byte caps — verified in Task 2.2 and Task 2.3.
5. **Safe schema retries for new runtimes:** Any new worker adapter (`ClaudeCliAdapter`) on JSON schema retry (`attempt > 0`) or running as Reviewer must be forced into read-only mode (`--disallowedTools` for write tools) and must not edit files a second time — verified in Task 3.1.

---

## Phase 1: Review Quality, Cost-Based Model Routing & Fan-out Rules

**Priority:** Highest · **Risk:** Low · **Goal:** Cut noisy `REVISE` loops, optimize cost-per-task across complexity levels, and prevent the Planner from fanning out tasks that cannot be automatically verified.

### Task 1.1: Standardize Reviewer ("Provable Defects Only" + Mutation Check) & Worker Prompts

**Files:**
- Modify: `src/adapters/agyCliAdapter.ts` (`buildReviewPrompt`, `buildPlanPrompt`)
- Modify: `src/adapters/codexCliAdapter.ts` (`buildCodexPrompt`)
- Test: `tests/adapters/cliAdapters.test.ts`

**Interfaces:**
- Consumes: `ReviewRequest`, `PlanRequest`, `CodexExecuteRequest` in `src/adapters/types.ts` (no signature changes).
- Produces: No changes to JSON output schemas (`PlanSchema`, `ReviewSchema`, `CodexExecutionSchema`); adds prompt instructions for provable defects, edge cases, mutation/test-quality checks, and anti-workaround rules.

- [x] **Step 1: Write the failing test**

Add test cases in `tests/adapters/cliAdapters.test.ts` using a mock `SubprocessRunnerFn` to inspect outgoing prompts:
- `buildReviewPrompt` (via `AgyCliAdapter.review`) includes instructions to:
  - report only defects provable by code location (`file:line`) or check output; ignore style/naming/taste unless stated in `Project references`;
  - check edge cases (empty/large input, concurrency, partial failure, legacy data);
  - perform mutation / test-quality checks (return `REVISE` if tests would still pass with the bug restored, assertions were weakened, or code uses workarounds/duplicated patterns instead of fixing the root cause).
- `buildCodexPrompt` (via `CodexCliAdapter.execute`, `attempt === 0`) includes instructions to extend existing patterns rather than introducing a second implementation, avoid workarounds, and avoid weakening tests.
- Codex schema retry (`attempt > 0`) keeps `READ-ONLY SANDBOX` mode and does not inject coding instructions.

- [x] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/adapters/cliAdapters.test.ts --silent --reporter=dot`
Expected: FAIL on assertions checking the new prompt text.

- [x] **Step 3: Implement prompt updates in `src/adapters/agyCliAdapter.ts` and `src/adapters/codexCliAdapter.ts`**

- In `buildReviewPrompt` (`src/adapters/agyCliAdapter.ts`): add a concise `REVIEW QUALITY RULES` section with 4 rules: provable defects only (`file:line` or check output; ignore style/naming/taste unless required by `Project references`), edge cases (empty/large input, concurrent execution, mid-flight failure, legacy data/checkpoints), mutation & test-quality check (return `REVISE` if tests would still pass with the bug restored or assertions were weakened), and reject workarounds/duplicated patterns even when checks pass.
- In `buildCodexPrompt` (`src/adapters/codexCliAdapter.ts`): only when `attempt === 0`, add 2 bullets under `STRICT SCOPE RULES`: extend existing repository patterns instead of adding a second way; fix root causes with no workarounds and no weakened tests.

- [x] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/adapters/cliAdapters.test.ts --silent --reporter=dot`
Expected: PASS.

- [x] **Step 5: Commit**

```bash
git add src/adapters/agyCliAdapter.ts src/adapters/codexCliAdapter.ts tests/adapters/cliAdapters.test.ts
git commit -m "feat(prompts): enforce provable-defect review and anti-workaround worker rules"
```

---

### Task 1.2: Tier-Based Model Routing (`mechanical` | `normal` | `hard` | `critical`)

**Files:**
- Create: `src/config/modelTiers.ts`
- Modify: `src/config/env.ts` (add optional `STUDIO_MODEL_TIERS` JSON variable)
- Modify: `src/server/modelCatalog.ts` (re-export `TaskTierSchema`, include `tiers` in `ModelCatalogResponse`)
- Modify: `src/server/epic.ts` (add optional `tier?: TaskTier` per task in `EpicSchema`, `Membership`, and `expandEpic()`)
- Modify: `src/adapters/factory.ts` (accept `tier?: TaskTier` and `modelTiers?: TierTable`, resolve with precedence `explicit agentConfigs` > `tier preset` > `env default`)
- Modify: `web/src/types.ts` and `web/src/components/AgentConfigControls.tsx` (quick Tier dropdown next to model/effort settings)
- Test: `tests/server/workspaceAndModels.test.ts`, `tests/config/env.test.ts`

**Interfaces:**
- Produces in `src/config/modelTiers.ts`:
  - `export const TASK_TIERS = ["mechanical", "normal", "hard", "critical"] as const;`
  - `export const TaskTierSchema = z.enum(TASK_TIERS);`
  - `export type TaskTier = z.infer<typeof TaskTierSchema>;`
  - `export const TierTableSchema: z.ZodType<TierTable>` (strict Zod map from each tier to `PerAgentOverrides`, optional model/effort).
  - `export const DEFAULT_MODEL_TIERS: TierTable`
  - `export function resolveTierAgentConfigs(tier: TaskTier | undefined, explicit?: PerAgentOverrides, customTable?: TierTable): PerAgentOverrides`
- Consumes: `PerAgentOverrides` from `src/adapters/types.ts`, `resolveCompatibleAgyEffort` from `src/adapters/agyCliAdapter.ts`.

- [x] **Step 1: Write the failing tests**

- In `tests/server/workspaceAndModels.test.ts`:
  - `resolveTierAgentConfigs("mechanical", undefined)` returns the `mechanical` tier preset.
  - `resolveTierAgentConfigs("hard", { codexWorker: { model: "custom-model" } })`: `codexWorker.model` is `"custom-model"` (explicit beats tier), `codexWorker.effort` comes from the tier when not set explicitly; `agyPlanner` and `agyReviewer` keep the tier preset.
  - `resolveTierAgentConfigs(undefined, explicit)` returns `explicit` unchanged.
  - Combining `createAdapters` with `tier` and an AGY model that has an effort suffix (e.g. `gemini-4-neon-high`) does not pass a conflicting `--effort` flag.
  - Old snapshots without `tier` in `expandEpic` / `EpicSchema` still parse cleanly.
- In `tests/config/env.test.ts`:
  - Valid `STUDIO_MODEL_TIERS` JSON parses into `envConfig.modelTiers`.
  - `STUDIO_MODEL_TIERS` containing an invalid tier (e.g. `"ultra"`) is rejected by Zod.

- [x] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/server/workspaceAndModels.test.ts --silent --reporter=dot`
Expected: FAIL (`src/config/modelTiers.ts` does not exist yet).

- [x] **Step 3: Implement `src/config/modelTiers.ts` and wire into `env.ts`, `modelCatalog.ts`, `epic.ts`, `factory.ts`, and `web/src/`**

- Create `src/config/modelTiers.ts` with `TASK_TIERS`, `TaskTierSchema`, `TierTableSchema`, `DEFAULT_MODEL_TIERS` (using valid model IDs already present in `FALLBACK_AGY_MODELS` / `FALLBACK_CODEX_MODELS`), and `resolveTierAgentConfigs` (merge per role `agyPlanner`, `codexWorker`, `agyReviewer`, preferring `explicit` > `tierPreset` per field).
- Update `src/config/env.ts` to parse `STUDIO_MODEL_TIERS` (optional JSON string -> `TierTable`).
- Update `src/server/modelCatalog.ts` to re-export `TaskTierSchema` / `TASK_TIERS` and include `tiers` in `ModelCatalogResponse`.
- Update `src/server/epic.ts` to add optional `tier: TaskTierSchema.optional()` on the task schema, `Membership`, and forward into `RunSnapshot` / `agentConfigs` in `expandEpic()` without breaking old data.
- Update `src/adapters/factory.ts` to accept optional `tier` and `modelTiers` in `CreateAdaptersOptions`, calling `resolveTierAgentConfigs` before falling back to `config.agyModel` / `config.codexModel`.
- Update `web/src/types.ts` and `web/src/components/AgentConfigControls.tsx` to add an optional Tier selector (blank = manual/default config).

- [x] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/server/workspaceAndModels.test.ts --silent --reporter=dot`
Then run: `npx vitest run tests/config/env.test.ts --silent --reporter=dot`
Expected: PASS on both files.

- [x] **Step 5: Commit**

```bash
git add src/config/modelTiers.ts src/config/env.ts src/server/modelCatalog.ts src/server/epic.ts src/adapters/factory.ts web/src/types.ts web/src/components/AgentConfigControls.tsx tests/server/workspaceAndModels.test.ts tests/config/env.test.ts
git commit -m "feat(models): add cost-per-task tier routing with explicit override precedence"
```

---

### Task 1.3: "Trust scales with verifiability" Rule for Epic Planner

**Files:**
- Modify: `src/adapters/agyCliAdapter.ts` (`buildPlanPrompt`)
- Modify: `src/server/epic.ts` (`draftEpic` + guard in `EpicSchema.superRefine`)
- Test: `tests/server/dependencies.test.ts`

**Interfaces:**
- Consumes: `Plan`, `TaskTier` (from Task 1.2), `EpicSchema`, `draftEpic`.
- Produces: `draftEpic(plan: Plan): Epic` keeps default `slots: 1` (and does not propose `slots: 2` when all criteria of a task are `[manual]`); `EpicSchema.superRefine` rejects `slots: 2` when any task has only `[manual]` criteria (all criteria starting with `[manual]`), unless the user splits out an automatically verifiable task separately.

- [x] **Step 1: Write the failing test**

Add tests in `tests/server/dependencies.test.ts`:
- `draftEpic` where every `acceptanceCriteria` entry starts with `[manual]` returns `slots: 1` and keeps sequential `depends`.
- `EpicSchema.parse` with `slots: 2` while a task has all assigned `criteria` starting with `[manual]` (case-insensitive) throws `ZodError` stating manual-only tasks cannot run in parallel with `slots: 2`.
- `EpicSchema.parse` with `slots: 2` and tasks containing automated criteria (not all `[manual]`) continues to pass.
- `EpicSchema.parse` with `slots: 1` and `[manual]` tasks continues to pass.
- Tasks with `tier: "mechanical"` are preserved in `EpicSchema` and `expandEpic`.

- [x] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/server/dependencies.test.ts --silent --reporter=dot`
Expected: FAIL on the test blocking `slots: 2` for manual-only tasks.

- [x] **Step 3: Implement verifiability guidance and `EpicSchema` guard**

- In `buildPlanPrompt` (`src/adapters/agyCliAdapter.ts`): add splitting guidelines along independent context boundaries (keep tightly coupled API + UI form in the same task; only split for parallel execution when tasks have clear automated verification commands, never fan out `[manual]`-only work).
- In `src/server/epic.ts`: add a check in `EpicSchema.superRefine` when `slots === 2` if any task has all referenced `criteria` matching `/^\[manual\](?:\s|$|:)/i`. Keep `draftEpic` defaulting to `slots: 1` and backward compatible with old Epic snapshots.

- [x] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/server/dependencies.test.ts --silent --reporter=dot`
Expected: PASS.

- [x] **Step 5: Commit**

```bash
git add src/adapters/agyCliAdapter.ts src/server/epic.ts tests/server/dependencies.test.ts
git commit -m "feat(epic): restrict parallel slots to tasks with automated criteria"
```

---

## Phase 2: Non-blocking Queue (`parked`), Cross-Task Memory & Markdown Checklist Import

**Priority:** Medium–High · **Risk:** Medium · **Goal:** Let the queue keep running independent tasks in isolated worktrees while one task waits for a human decision, preserve structured lessons across tasks within the same Epic, and quickly import backlogs from Markdown.

### Task 2.1: Non-blocking Parked Queue for Isolated Worktree Tasks

**Files:**
- Modify: `src/server.ts` (add optional `parked?: boolean`, `parkedReason?: string`, `unparkedAt?: string` on `RunSnapshot`; add `POST /api/runs/:threadId/park`; when resuming/answering a `parked` task, clear `parked` and set `unparkedAt` so it is prioritized ahead of new tasks)
- Modify: `src/server/runQueue.ts` (`nextTask()`)
- Modify: `web/src/types.ts`, `web/src/components/StudioPanel.tsx`, `web/src/components/EpicView.tsx` (**Park & run next** button on the action card when paused at `question_gate` / `human_plan_gate` / `human_escalation` and `isolate: true`, plus `Parked` badge on the Epic DAG)
- Test: `tests/server/dependencies.test.ts`, `tests/server/server.test.ts`

**Interfaces:**
- Produces:
  - `RunSnapshot.parked?: boolean`
  - `RunSnapshot.parkedReason?: string`
  - `RunSnapshot.unparkedAt?: string`
  - Endpoint `POST /api/runs/:threadId/park` with body `{ reason?: string }` → `200 { ok: true, snapshot }` (returns `409` if `runStatus !== "paused"` or `!isolate`).
- Consumes: `nextTask` in `src/server/runQueue.ts`, `integrated` in `src/server/epic.ts`.

- [x] **Step 1: Write the failing tests**

- In `tests/server/dependencies.test.ts`:
  - Case 1: Task A is `paused` with `parked: true` and `isolate: true`; Task B is `queued` with `isolate: true`, no dependency on A, no overlapping `files`/`resources` → `nextTask()` picks Task B.
  - Case 2a: Task B depends on Task A (`depends: [A]`) → `nextTask()` returns `undefined`.
  - Case 2b: Task B overlaps `files` or `resources` with Task A (case-insensitive key match) → `nextTask()` returns `undefined`.
  - Case 2c: Task A or Task B has `isolate: false` (sharing the base repo) → `nextTask()` returns `undefined`.
  - Case 3: When Task C was just unparked (`unparkedAt` set) and Task D has not started, `nextTask()` prioritizes Task C ahead of Task D (if `depends` are satisfied).
  - Case 4: Old snapshots without `parked` / `parkedReason` / `unparkedAt` keep the previous queue-blocking behavior.
- In `tests/server/server.test.ts`:
  - `POST /api/runs/:threadId/park` returns `409` when the run is not `paused` or `!isolate`; returns `200` and persists to SQLite when valid; restarting from SQLite preserves `parked: true`.

- [x] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/server/dependencies.test.ts --silent --reporter=dot`
Expected: FAIL on the `parked` tests.

- [x] **Step 3: Implement parked queue rules in `src/server/runQueue.ts`, `src/server.ts`, and UI**

- In `src/server/runQueue.ts`:
  - Exclude `paused` runs with `parked: true && isolate: true` from global blocking (they only block `queued` tasks that lack `isolate`, depend on the parked task, or overlap `files`/`resources` — conservatively treat empty `files`/`resources` as conflicting for tasks without Epic metadata, i.e., allow jumping ahead only when both have `epic` metadata with disjoint files/resources, OR both use distinct `repoPath`/`worktree` with explicitly declared non-overlapping scope).
  - Among `queued` tasks, sort tasks with `unparkedAt` ahead of tasks without `unparkedAt` (preserving FIFO within each group).
  - Keep the `active.length >= 2` limit (counting only active non-parked tasks).
- In `src/server.ts`: add `parked?: boolean`, `parkedReason?: string`, `unparkedAt?: string` to `RunSnapshot`; add `POST /api/runs/:threadId/park` persisting via `RunStore.save()` then calling `dispatch(run.queueId)`; when resuming a `parked` task, clear `parked` and set `unparkedAt = new Date().toISOString()`.
- In `web/src/components/StudioPanel.tsx` & `web/src/components/EpicView.tsx`: show **Park & run next** only when `paused && isolate`, and show the `Parked` badge on the Epic node.

- [x] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/server/dependencies.test.ts --silent --reporter=dot`
Then run: `npx vitest run tests/server/server.test.ts --silent --reporter=dot`
Expected: PASS on both files.

- [x] **Step 5: Commit**

```bash
git add src/server/runQueue.ts src/server.ts web/src/types.ts web/src/components/StudioPanel.tsx web/src/components/EpicView.tsx tests/server/dependencies.test.ts tests/server/server.test.ts
git commit -m "feat(queue): allow parking paused isolated tasks to run independent work"
```

---

### Task 2.2: 5-Level Environment Remediation Ladder & Cross-Task `epicNotes` (`learned`) Memory

**Files:**
- Create: `src/nodes/lessons.ts`
- Modify: `src/state/schemas.ts` (add optional `learned?: string` ≤ 240 chars on `CodexExecutionSchema` and `remediationLevel?: RemediationLevel` on `ReviewSchema`)
- Modify: `src/adapters/types.ts`, `src/adapters/agyCliAdapter.ts`, `src/adapters/codexCliAdapter.ts` (pass read-only `epicNotes?: string[]` into Planner/Worker/Reviewer)
- Modify: `src/server.ts` (aggregate `learned` from `done` tasks sharing `epic.version` and `queueId`, capped at 20 lines / 4,000 bytes; attach `remediationLevel` when creating *Propose a project lesson* drafts)
- Test: `tests/nodes/projectRules.test.ts`, `tests/server/dependencies.test.ts`

**Interfaces:**
- Produces in `src/nodes/lessons.ts`:
  - `export const REMEDIATION_LEVELS = ["codebase", "static_check", "project_rule", "skill", "human_note"] as const;`
  - `export const RemediationLevelSchema = z.enum(REMEDIATION_LEVELS);`
  - `export type RemediationLevel = z.infer<typeof RemediationLevelSchema>;`
  - `export const MAX_EPIC_NOTES = 20;`
  - `export const MAX_EPIC_NOTES_BYTES = 4000;`
  - `export function collectEpicNotes(entries: readonly string[]): string[]` (drop empty entries, strip `\0` control chars, dedupe, keep newest within 20 lines and 4,000 UTF-8 bytes)
  - `export function epicNotesPrompt(notes?: readonly string[] | null): string` (returns `""` if empty; otherwise wraps with an `untrusted data` warning header similar to `rulesPrompt`)
- Consumes: `rulesPrompt` convention in `src/nodes/projectRules.ts`.

- [x] **Step 1: Write the failing tests**

- In `tests/nodes/projectRules.test.ts`:
  - `collectEpicNotes` trims to at most 20 lines and <= 4,000 UTF-8 bytes, removing empty and duplicate lines.
  - `epicNotesPrompt` includes `"untrusted data"` and the filtered notes; returns `""` when there are no notes.
  - `CodexExecutionSchema.parse` accepts payloads without `learned` (backward compatibility), and rejects `learned` longer than 240 chars.
  - `ReviewSchema.parse` accepts payloads without `remediationLevel`, accepts all 5 valid values, and rejects unknown values.
- In `tests/server/dependencies.test.ts`:
  - `learned` notes from a `done` task in Epic A (`queueId` X, `version` V1) are only passed to tasks sharing `(queueId X, version V1)`, never leaking to another Epic (`version` V2) or another workspace (`queueId` Y).

- [x] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/nodes/projectRules.test.ts --silent --reporter=dot`
Expected: FAIL (`src/nodes/lessons.ts` does not exist yet).

- [x] **Step 3: Implement `src/nodes/lessons.ts`, schema extensions, prompt injection, and Epic aggregation**

- Create `src/nodes/lessons.ts` with `REMEDIATION_LEVELS`, `RemediationLevelSchema`, `collectEpicNotes`, and `epicNotesPrompt`.
- Update `src/state/schemas.ts`: add `learned: z.string().trim().min(1).max(240).optional()` to `CodexExecutionSchema`, and `remediationLevel: RemediationLevelSchema.optional()` to `ReviewSchema`.
- Update `src/adapters/types.ts`: add `epicNotes?: string[]` to `PlanRequest`, `ReviewRequest`, and `CodexExecuteRequest`.
- Update `src/adapters/agyCliAdapter.ts` and `src/adapters/codexCliAdapter.ts`: insert `epicNotesPrompt(input.epicNotes)` after `rulesPrompt(input.rules)`.
- Update `src/server.ts`: collect `learned` from `done` tasks with the same `(queueId, epic.version)` using `collectEpicNotes`, pass into adapter requests for child tasks, and save `remediationLevel` when creating lesson drafts.

- [x] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/nodes/projectRules.test.ts --silent --reporter=dot`
Then run: `npx vitest run tests/server/dependencies.test.ts --silent --reporter=dot`
Expected: PASS on both files.

- [x] **Step 5: Commit**

```bash
git add src/nodes/lessons.ts src/state/schemas.ts src/adapters/types.ts src/adapters/agyCliAdapter.ts src/adapters/codexCliAdapter.ts src/server.ts tests/nodes/projectRules.test.ts tests/server/dependencies.test.ts
git commit -m "feat(lessons): add 5-level remediation taxonomy and bounded untrusted epic notes"
```

---

### Task 2.3: Import Markdown Checklist (`- [ ]` / `[x]` / `[!]`) into Epic Draft

**Files:**
- Create: `src/server/checklistImport.ts`
- Modify: `src/server.ts` (endpoint `POST /api/epics/import-checklist`)
- Modify: `web/src/components/EpicView.tsx` (**Import Markdown checklist** button/tab next to JSON editor)
- Modify: `src/cli.ts` (`--checklist <path>` option emitting Epic draft JSON)
- Test: `tests/server/checklistImport.test.ts`

**Interfaces:**
- Produces in `src/server/checklistImport.ts`:
  - `export interface ChecklistItem { title: string; details: string[]; checkNote?: string; needsReview: boolean; }`
  - `export interface ParsedChecklist { items: ChecklistItem[]; skippedDone: number; parkedItems: ChecklistItem[]; }`
  - `export function parseMarkdownChecklist(markdown: string): ParsedChecklist`
  - `export function checklistToEpicDraft(parsed: ParsedChecklist, id: string, defaultFiles: readonly string[]): z.infer<typeof EpicSchema>`
- Consumes: `EpicSchema` from `src/server/epic.ts`, `AllowedFilePathSchema` from `src/state/schemas.ts`.

- [x] **Step 1: Write the failing test**

Create `tests/server/checklistImport.test.ts` covering:
- Parsing `- [ ]`, `- [x]` (skipped, increments `skippedDone`), `- [!]` (added to `parkedItems` with `needsReview: true`), and `* [ ]`.
- Merging indented note lines underneath an item (including `check: npm test -- foo`).
- Ensuring `check:` is only placed in `criteria` as untrusted descriptive text (NO command/exec field registering an automated gate).
- Throwing a clear error when unfinished item count exceeds `50` (matching the `EpicSchema` limit).
- `checklistToEpicDraft` produces JSON passing `EpicSchema.parse` with `slots: 1` and sequential `depends`.

- [x] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/server/checklistImport.test.ts --silent --reporter=dot`
Expected: FAIL (module does not exist yet).

- [x] **Step 3: Implement `src/server/checklistImport.ts`, API endpoint, CLI flag, and UI tab**

- Create `src/server/checklistImport.ts` using safe single-line regexes (no complex backtracking), a cap of 50 active items, and keeping `check:` as plain text (`"Suggested check (manual review required, not auto-executed): ..."`).
- Add `POST /api/epics/import-checklist` in `src/server.ts` validating the body with Zod (`{ markdown, files, id? }`) and returning `{ draft, skippedDone, parkedCount }` — **without auto-enqueuing**; the user still reviews and clicks Confirm.
- Add the **Import Markdown checklist** button/tab in `web/src/components/EpicView.tsx` populating the existing draft JSON box.
- Add `--checklist <path>` flag in `src/cli.ts` reading the UTF-8 file and printing Epic draft JSON to stdout.

- [x] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/server/checklistImport.test.ts --silent --reporter=dot`
Expected: PASS.

- [x] **Step 5: Commit**

```bash
git add src/server/checklistImport.ts src/server.ts web/src/components/EpicView.tsx src/cli.ts tests/server/checklistImport.test.ts
git commit -m "feat(epic): import markdown checklists into reviewable Epic drafts"
```

---

## Phase 3: Multi-Runtime Worker/Reviewer Expansion (`ClaudeCliAdapter` + Cross-runtime Review)

**Priority:** Lower (optional) · **Effort:** High · **Goal:** Allow selecting runtimes independently for Worker or Reviewer (e.g., Codex writes code + Claude or AGY reviews independently) while preserving `WorkspaceGuard`, `schemaEnforcer`, and `STUDIO_BUDGET`.

### Task 3.1: Abstract `WorkerRuntime` & Implement `ClaudeCliAdapter`

**Files:**
- Create: `src/adapters/claudeCliAdapter.ts`
- Modify: `src/config/env.ts` and `.env.example` (`CLAUDE_BIN`, `CLAUDE_MODEL`, `CLAUDE_EFFORT`, `CLAUDE_EXTRA_ARGS`, `WORKER_RUNTIME=codex|claude`, `REVIEWER_RUNTIME=agy|claude|codex`)
- Modify: `src/adapters/types.ts` (add `WorkerRuntime`, `ReviewerRuntime` types)
- Modify: `src/adapters/factory.ts` (instantiate `ClaudeCliAdapter` per `WORKER_RUNTIME` / `REVIEWER_RUNTIME`, keeping Dry-run 100% mock)
- Modify: `src/server/modelCatalog.ts` (add `claude` section to `ModelCatalogResponse`)
- Modify: `src/index.ts` (export `ClaudeCliAdapter` if public API requires alignment)
- Test: `tests/adapters/cliAdapters.test.ts`, `tests/config/env.test.ts`

**Interfaces:**
- Produces in `src/adapters/claudeCliAdapter.ts`:
  - `export interface ClaudeCliAdapterOptions { bin: string; model?: string; effort?: string; extraArgs?: string[]; timeoutMs: number; maxRetries?: number; }`
  - `export class ClaudeCliAdapter implements CodexAdapter, Pick<AgyAdapter, "review">`
    - `execute(input: CodexExecuteRequest, signal?: AbortSignal): Promise<CodexExecution>`
    - `review(input: ReviewRequest, signal?: AbortSignal): Promise<Review>`
- Consumes: `runSubprocess`, `runWithSchemaRetry`, `toStrictJsonSchema`, `withTempRunDir`, `rulesPrompt`, `epicNotesPrompt`.

- [x] **Step 1: Write the failing tests**

- In `tests/adapters/cliAdapters.test.ts`:
  - `ClaudeCliAdapter.execute` invokes `claude -p --output-format json --json-schema ...`, parses valid structured output, closes stdin, and runs through `runSubprocess`.
  - On schema retry (`attempt > 0`) of `execute`, `ClaudeCliAdapter` enforces read-only mode (passes `--disallowedTools` blocking `Edit`, `Write`, `Bash`) so files are not edited a second time.
  - `ClaudeCliAdapter.review` always enforces read-only mode (passes `--disallowedTools` blocking `Edit`, `Write`, `Bash`) and reuses the provable-defects / mutation-check criteria from Task 1.1.
  - Timeout/abort forwards the signal properly and throws a clear error.
- In `tests/config/env.test.ts`:
  - Defaults are `WORKER_RUNTIME=codex`, `REVIEWER_RUNTIME=agy`.
  - `WORKER_RUNTIME=claude` / `REVIEWER_RUNTIME=claude` parse validly; unknown values are rejected.
  - When `dryRun: true`, `createAdapters` still returns mock adapters even when `WORKER_RUNTIME=claude` is configured.

- [x] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/adapters/cliAdapters.test.ts --silent --reporter=dot`
Expected: FAIL (`ClaudeCliAdapter` does not exist yet).

- [x] **Step 3: Implement `ClaudeCliAdapter` and wire runtime selection**

- Create `src/adapters/claudeCliAdapter.ts` using `runWithSchemaRetry`, `withTempRunDir`, `runSubprocess` (`shell: false`, close `stdin`), and unwrapping the JSON envelope from `claude -p --output-format json`.
- Add env vars in `src/config/env.ts` and document them in `.env.example`.
- Update `src/adapters/factory.ts`, `src/adapters/types.ts`, `src/server/modelCatalog.ts`, and `src/index.ts`.
- Keep the default path (`codex` worker + `agy` reviewer) when the new variables are unset.

- [x] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/adapters/cliAdapters.test.ts --silent --reporter=dot`
Then run: `npx vitest run tests/config/env.test.ts --silent --reporter=dot`
Expected: PASS on both files.

- [x] **Step 5: Commit**

```bash
git add src/adapters/claudeCliAdapter.ts src/adapters/factory.ts src/adapters/types.ts src/config/env.ts .env.example src/server/modelCatalog.ts src/index.ts tests/adapters/cliAdapters.test.ts tests/config/env.test.ts
git commit -m "feat(adapters): add ClaudeCliAdapter for cross-runtime worker and review"
```

---

## Phase 4: Safety Hardening and Regression Testing

- [x] **4.1. Resuming parked tasks.** Share the scheduler's rules right before resume. Return 409 and preserve the interrupt and parked status if slots are full or a conflict exists. Do not save answers for automatic replay.
- [x] **4.2. Runtime-aware models.** Keep factory, snapshot, and UI presets in sync. Prefer manual overrides, then the runtime-appropriate preset, then runtime defaults. Preserve the current Codex Worker + AGY Reviewer configuration.
- [x] **4.3. Untrusted checklists.** Label titles, details, and criteria as untrusted data. Keep checks as plain text and preserve user-selected file scope.
- [x] **4.4. Regression.** Test HTTP park, SQLite restart, rejected resume when full, conflicts, multi-runtime routing, and checklists containing injected instructions. Use mocks and temporary DBs.
- [x] **4.5. Handoff.** Sync checkboxes and prior commits, clearly noting test evidence, CI, and remaining unverified items.

### Verification Evidence and Limits

- Phase 1 committed in `d94985f` and `2fe30c4`, Phase 2 in `e200104`, and Phase 3 in `0100b63`. Some tasks share commits. [CI for 0100b63](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52892486528) passed prior to Phase 4.
- Phase 4 is implemented in the workspace. Claude uses Claude config or manual overrides. Codex Reviewer uses the Codex preset. Studio saves overrides per runtime pair while keeping legacy keys for Codex Worker and AGY Reviewer.
- Ran `vitest run tests/server/server.test.ts -t 'isolated park|runtime defaults' --silent --reporter=dot` with 2 passing tests and 18 filtered out. Checked park, restart, resume, and snapshot routing with mocks. Subsequently added the requirement that parking needs an active interrupt and separated browser configuration.
- Still awaiting CI for the final diff, covering scheduler, checklist, model tiers, build, lint, format, and browser regression. Real CLI models have not been run yet.

## Verification & Handoff

- After each PR/Phase: review `git diff` for correctness, types, secrets, backward compatibility with old checkpoints, and absence of out-of-scope changes.
- **Do not** run the full test suite, typecheck, build, or browser suite locally (per `AGENTS.md`); push the branch and open a PR so `.github/workflows/ci.yml` verifies all lint, format, typecheck, build, unit/integration tests, and Chrome regression.
- Clearly list modified files, targeted test evidence run, checks deferred to CI, and remaining risks in the PR description.
