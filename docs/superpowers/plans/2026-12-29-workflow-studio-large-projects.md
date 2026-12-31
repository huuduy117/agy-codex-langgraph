# Workflow Studio — Upgrade Plan for Large Projects

**Proposed 29/12/2026 · 8 phases · Not yet implemented**

The goal is to take a request from analysis through integration into the target branch, with evidence for each business criterion. Reviewers must know which parts were checked, which parts remain missing, and exactly which version will be integrated.

## Roadmap and Handoff Points

| Phase | Priority | Deliverable | Key exit condition | Estimated effort (days) |
|---|---|---|---|---:|
| 1. Context Engine | P0 | List of relevant source, test, and dependency files | Finds files even past index 200; clearly reports unanalyzed parts | 4–6 |
| 2. Quality Gates | P0 | Verification results tied to each criterion | Missing evidence or mandatory failures block completion | 5–8 |
| 3. Git Worktree | P0 | Isolated workspace per task | Task B does not inherit A's in-progress changes | 5–8 |
| 4. Full Review | P0 | List of reviewed files and diff chunks | Does not miss defects at the end of long diffs | 4–7 |
| 5. Final Approval & Merge | P1 | Tested integration candidate with human confirmation | Integrates only the approved version, exactly once | 5–8 |
| 6. Tasks & Dependencies | P1 | Work graph and dependency-based scheduler | Never runs out of order or duplicates after restart | 6–10 |
| 7. Project Knowledge | P1 | Sourced, versioned, scoped rules | Detects conflicts; never approves using stale rules | 3–5 |
| 8. Measurement & Trial | P2 | Quality, speed, cost, and load reports | Controlled data to decide on broader rollout | 4–7 |

**Initial estimate: 36–59 person-days** for one engineer familiar with TypeScript and LangGraph, with a business owner approving milestones. Includes per-phase tests and documentation. Approval wait times, trials on real projects, and external Git service integrations are counted separately. Re-estimate after phases 2 and 5 based on actual data.

- **After phase 4**, internal trial on an isolated branch is possible. The owner still integrates changes manually.
- **After phase 5**, trial the human-approved integration flow on a local Git repo.
- **After phase 8**, decide rollout scope based on controlled trials. Automated production deployment, multi-user services, and automatic pushes to remotes are out of scope for this plan.

## Common Conventions Across All 8 Phases

### Scope and Compatibility

- Reuse LangGraph, Zod, SQLite, React Flow, Vitest, and Playwright. Use a TypeScript/Node repo as the first example. For other languages, clearly state analysis capabilities and required verification commands.
- Enable each capability opt-in per trial workspace. Snapshot configuration, graph version, and policy version when creating a run. Keep CLI, Dry-run, and legacy runs backward-compatible. The UI must distinguish simulated results, local completion, and integrated state.
- Preserve existing queue semantics. Failure or stopping an active task pauses that workspace. Waiting for human approval or recovery holds the slot. Only phase 6 allows bounded concurrency within the same workspace.
- Any state change must update schema, checkpoint, snapshot, API/SSE, CLI, web types, Action Card, and diagram in sync. Use a single status mapping table for new waiting states. Never infer success simply because the graph stopped.
- Every decision relies on the same source revision, consisting of base commit, changed file contents, approved plan, and verification config. When any component changes, invalidate related results and re-run before continuing. Reuse `/recovery` version-checking mechanics.

### Preparation Before Editing Code

1. Record the commit, Node version, Git version, OS, test configuration, and results of the commands below. The previous run's 84-test suite is only a reference baseline. Create a SQLite backup with the server closed to test upgrades against sample data.
2. Prepare a temporary Git repo with two modules sharing an interface, an indirect caller, tests, an untracked file, a pre-modified file, and a target branch. Generate large fixtures via script with a fixed seed. Use a separate directory, SQLite DB, and port for each case.
3. Build the test suite and expected answers before optimizing. For example, a payment contract change must find the API, client callers, error handling, and regression tests. The business owner defines correct behavior and keeps an independent test suite outside the worker's scope.
4. Measure the baseline upfront for the same task set, commit, model, effort level, and iteration limit. Record elapsed time, turn count, missed defects, and cost if available. Separate mock metrics from real-agent metrics. Only use live services with approved repos, data, and budgets.

### Mandatory Test Suite at the End of Each Phase

Run in PowerShell from the repository root, stopping when any command returns a non-zero exit code. Install dependencies in the root and `web/` on a clean environment before the first run.

```powershell
npm run typecheck
npm run build
npm test
npm run ui:build
$env:BROWSER_CHANNEL = 'chrome'
npm run test:studio
npm run dry-run -- --auto-approve --dry-run-scenario revise --task "Check approved workflow"
git diff --check
```

If using Playwright's Chromium, omit `BROWSER_CHANNEL`. Also run phase-specific cases and all accumulated regression cases. The new test files below need to be written. `npm test` currently picks up `tests/**/*.test.ts`. Put UI cases into `scripts/studio-browser.ts` or modules it invokes.

| ID | Regressions to automate and preserve across phases |
|---|---|
| R1 | Approve, revise, reject plan. Max 1 iter → REVISE → Retry +1 → continue same thread. BLOCKED requires guidance. |
| R2 | A fails or stops → B waits → Resume queue exactly once. Workspace C keeps running. Two tabs performing the same action do not call the worker twice. |
| R3 | Interrupt process after first write and during Verify. Restart with the same SQLite. Does not auto-run worker. Verify recovery does not repeat writes. |
| R4 | Modify an in-scope file after viewing diff → Resume blocked → re-inspect → Resume succeeds. Out-of-scope edit → stays locked after re-inspection and API returns 409 even with a new token. |
| R5 | Change HEAD, missing baseline, live old process, or checkpoint write failure → block unsafe action. Never auto-delete changes. |
| R6 | Reload, SSE disconnect, two tabs, keyboard, 1366×768 and 1920×1080 viewports. Action Card must apply to the right task and preserve drafts. |

Cases R3–R5 use mock adapters that write files in a real Git repo with the real Git guard. Pure Dry-run skips several workspace checks. Fold previously manual browser checks into repeatable tests. Complete R1–R6 in phase 1 so subsequent phases share the same comparison baseline.

### Running Tests Incrementally

In each phase, write the failing test first, fix until green, then re-run the corresponding group below along with the shared suite. Add new tests to the right group before running the command.

| Phase | Quick command | Direct checks in Studio |
|---|---|---|
| 1 | `npm test -- tests/nodes tests/adapters` | Open plan and compare callers, tests, and files to edit. |
| 2 | `npm test -- tests/verify tests/graph tests/config tests/cli` | Open Checks, find the exact failing criterion and evidence after fixing. |
| 3 | `npm test -- tests/server tests/verify` | Switch between A and B, compare paths and diffs after restart. |
| 4 | `npm test -- tests/verify tests/adapters tests/graph` | Open the last file of a long diff, confirm missing items block approval. |
| 5 | `npm test -- tests/graph tests/server tests/cli` | Test concurrent approvals from two tabs and verify the target commit. |
| 6 | `npm test -- tests/server tests/state` | Watch the graph when a branch fails, resume, and re-run after fixing. |
| 7 | `npm test -- tests/nodes tests/adapters tests/server` | View rule sources and switch workspaces on conflict. |
| 8 | `npm test -- tests/observability tests/server` | Compare reports against fixture data after reconnect and retry. |

`tests/observability` is created in phase 8. Load and comparison measurements run separately; never include live model calls in `npm test`.

**Phase gate condition:** all mandatory tests and phase-specific cases pass, no failing tests skipped, evidence recorded, and owner approves. If not met, halt feature expansion, save reproduction data, fix issues, and re-run. Each phase updates README, recovery guidance, and remaining limitations.

## 1. Context Engine and Impact Analysis

**Inputs:** the request, selected repo, and source revision. Currently `collectRepoContext` only includes the first 200 paths and up to 4.000 characters of `package.json` in default context.

### Implementation

- [ ] Extend `src/nodes/agyPlannerNode.ts` so the collector also accepts the task. Sync `src/graph/workflowGraph.ts`, `src/adapters/types.ts`, `src/adapters/agyCliAdapter.ts`, server, CLI, and mocks. Keep the plain-text context path for legacy adapters.
- [ ] Enumerate files via Git including paths with spaces and Unicode. Rank by path, symbol name, imports, call sites, and tests. Use existing TypeScript to analyze direct and reverse relationships on relevant modules. Cap read size and traversal depth, and detect cycles.
- [ ] Separate reference files from `allowedFiles`. Exclude secrets, binaries, generated directories, and symlinks pointing outside the repo before reading. Record source, selection reason, hit limits, and unanalyzed parts. Never auto-grant write access from search results.
- [ ] Show affected modules, suggested tests, and missing-context warnings at the Plan Gate on CLI and Studio. If user-specified paths are missing or critical dependencies cannot be resolved, require scope confirmation before writing.

### Testing and Acceptance

| ID | Test action | Required result |
|---|---|---|
| 1A | Create a 1.000-file repo, place target code after file 900, add a caller and differently named test. Run twice with identical inputs. | All three files present, clear selection reasons, deterministic order. Reference files do not enter the editable list automatically. |
| 1B | Add circular imports, aliases, Unicode files, large files, and fake secrets. Force a small read budget. | Finishes within limits, reports omissions, never leaks fake secret values into prompts, logs, or snapshots. |
| 1C | Open plan in web and CLI, narrow scope, reject, then retry. | Final scope matches user decision. Worker is never invoked before approval. |

**Evidence:** new `tests/nodes/context.test.ts`, adapter tests, Plan Gate screenshot, and comparison table of discovered files vs. expected answers. All required files in the sample set must be found or blocked for clarification. Case 1A must find all of them.

## 2. Quality Gates and Acceptance Criteria

**Inputs:** the plan approved in phase 1. Defaults currently run typecheck and unit tests. The verifier can return success even when no command actually ran.

### Implementation

- [ ] Extend `src/state/schemas.ts`, `workflowState.ts`, and `src/config/env.ts`. Assign stable IDs to each approved-plan criterion. Store evidence type, corresponding check, result, duration, and errors. Preserve existing `VERIFY_COMMANDS` parsing.
- [ ] In `src/verify/verifier.ts` and `workspaceGuard.ts`, check HEAD and scope before collecting diffs for the reviewer, and before and after command groups. Restrict diff contents to allowed files. If a command modifies source files or introduces out-of-scope changes, invalidate old results and require handling.
- [ ] Select commands from trusted workspace configuration. Model-suggested commands are informational only. Keep `shell: false`, timeouts, Stop, and truncated logs. Each iteration runs fast relevant checks. Before final approval, run all mandatory checks. If the impact area cannot be determined, run the appropriate full suite.
- [ ] For this repo, propose typecheck, unit, build, and web build when relevant. Add lint once tooling is configured. API changes require contract tests, UI needs E2E, migrations need testing against temporary data. Missing tools for mandatory items must surface as configuration errors.
- [ ] Update `src/nodes/verifyNode.ts`, `agyReviewerNode.ts`, `src/graph/routing.ts`, `web/src/components/RunsAndChecksViews.tsx`, and CLI. Present each criterion alongside its evidence. Fixable failures follow REVISE within limits. Missing config, scope violations, or manual confirmations pause for the user without burning extra iterations.

### Testing and Acceptance

| ID | Test action | Required result |
|---|---|---|
| 2A | Have mock Reviewer return APPROVE when worker is FAILED/PARTIAL, mandatory command is missing, test fails, run is canceled, or command times out. | No case reaches DONE. Disk changes are still inspected when the worker fails. |
| 2B | Plant a business-logic bug that passes typecheck and unit tests but fails contract tests. Fix and re-run. | First run identifies the exact failing criterion. Second run uses only evidence from the new revision. |
| 2C | Test command exits 0 but modifies an out-of-scope file. Attempt to inject an unapproved command via the plan. | Guard blocks completion, never sends out-of-scope contents to the reviewer, and never runs plan-injected commands. |
| 2D | Include a criterion verifiable only manually. Reload before confirming. | Waiting state persists. Reviewer records conclusion and evidence. Code changes invalidate the previous conclusion. |

**Evidence:** new `tests/verify/qualityGates.test.ts`, graph, config, and CLI tests, and Checks tab screenshot. Every mandatory criterion must have a valid passing result. Any non-applicable item must carry a reason from approved configuration.

## 3. Isolated Git Worktree per Task

**Inputs:** the plan, target branch, and verification suite from phase 2. Currently the queue locks on the open Git worktree. Replacing the lock key with the new worktree path would accidentally run two tasks in the same workspace concurrently.

### Implementation

- [ ] Separate root workspace identity from execution directory in `src/server/runQueue.ts`, `src/server.ts`, `src/cli.ts`, `src/persistence/runStore.ts`, and graph state. Store `threadId`, root queue lock, target branch, base commit, dedicated branch, actual path, and matching subdirectory.
- [ ] When dequeued, resolve the base commit and create a worktree in a Studio-managed directory outside the main repo. Create it before analysis so Planner, Codex, and Verify all see the same revision. Leave the root directory untouched. If the repo has no commits, stop and guide. If uncommitted changes exist, report what will be skipped and require confirmation before running from a clean commit.
- [ ] Record creation intent before the Git operation and re-verify afterward. Continue saving synchronous checkpoints at `prepare_workspace` before each write. In `src/server/recovery.ts`, verify root, worktree, branch, HEAD, baseline, live processes, and policy. Restart must reattach to the exact directory or lock Resume with a reason.
- [ ] Define dependency installation via lockfile and approved commands. Isolate build directories, ports, test data, and writable caches. Do not auto-copy secrets or dependency directories from the root workspace.
- [ ] Display branch, base commit, path, and disk usage in Studio. Retain worktrees on failure, interruption, or pending approval. Only permit cleaning directories verified as Studio-owned after user selection, with no active processes, unsaved changes, or checkpoints needing recovery. Never auto-reset or delete branches.

### Testing and Acceptance

| ID | Test action | Required result |
|---|---|---|
| 3A | Main workspace has staged, unstaged, and untracked files. Task A edits a file then fails. Resume queue for B. | Main workspace contents, index, and HEAD match before/after. B runs from the selected commit and does not see A's edits. |
| 3B | Stop server after directory creation, after first write, and during Verify. Switch branch or move worktree in separate cases. | No duplicate worktrees created. Valid path allows diff inspection and resume. Wrong path or HEAD returns 409 and does not re-run. |
| 3C | Submit task from a subdirectory, Windows path with spaces, two tabs clicking Resume simultaneously. Attempt to clean an active worktree. | Preserves root lock, command working directory, and single worker. Refuses cleanup when unsafe. |
| 3D | Open a previous-version DB containing a pending run and a finished run. | History remains readable. Old runs retain prior policy and paths or stop with guidance if incompatible. |

**Evidence:** new `tests/server/worktree.test.ts`, workspace guard tests, R2–R5, worktree listing, and Git before/after comparison. Worktrees only isolate Git changes. Commands touching resources outside the repo still require separate limits.

## 4. Full Review by File and Module

**Inputs:** the isolated worktree and verified source revision. Currently `collectScopedDiff` truncates at `MAX_DIFF_CHARS` (default 24.000 characters). A single preview snippet cannot prove the entire change was reviewed.

### Implementation

- [ ] From `src/verify/verifier.ts`, generate the full change manifest before truncating display text. Record old/new paths, operation type, module, content revision, and diff chunks to inspect. Include adds, edits, deletes, renames, staged, unstaged, and untracked files. Do not double-count the same change.
- [ ] Split diffs into chunks by file and hunk. Cap payload size per call. Oversized, binary, unreadable, or context-starved chunks require human inspection with appropriate tools. Explicitly report unreviewed parts. Never silently skip when the budget is exhausted.
- [ ] Update `src/adapters/types.ts`, `agyCliAdapter.ts`, `mockAdapters.ts`, `src/nodes/agyReviewerNode.ts`, and schemas. Each result references its assigned chunk with location, severity, issue, and suggested fix. Validate chunk IDs server-side. After per-chunk review, synthesize cross-module impacts across APIs, data, and callers.
- [ ] Persist versioned results in checkpoints. After retry, reuse only chunks whose contents and dependencies remain intact. When validity cannot be proved, re-review. Checks tab and tables must show reviewed/total chunks, open defects, and locations.
- [ ] Keep `verifyResult.passed` mandatory. Accept APPROVE only when all chunks are inspected, cross-module synthesis passes, and zero blocking defects remain. Receiving complete responses does not by itself prove the model's judgment is correct.

### Testing and Acceptance

| ID | Test action | Required result |
|---|---|---|
| 4A | Create a diff over 100.000 characters with a known defect at the end and another at a chunk boundary. | Test adapter receives all chunk contents and reports both defects. Cannot complete from only the first 24.000 characters. |
| 4B | Simulate duplicate chunk IDs, a missing file, a binary diff, and a read error. Force summary response to APPROVE. | UI names the exact missing items. No double-counting and no auto-approval of uninspected chunks. |
| 4C | Modify an interface and caller across two modules. Interrupt mid-review and restart. | Independent tests catch contract mismatch. Progress restores accurately and stale comments invalidate when source changes. |

**Evidence:** new `tests/verify/diffCoverage.test.ts`, adapter and graph tests, and comparison table mapping Git files to review chunks. Completion threshold is 100% of required chunks having a valid result, automated or owner-confirmed.

## 5. Final Approval and Controlled Integration

**Inputs:** outputs of phases 1–4. Proposed flow below for workspaces enabling final approval. Users can request changes, reject, or confirm local integration.

```mermaid
flowchart TD
    A[Verify and review pass] --> B[Create staging integration candidate]
    B --> C{Full test suite passes?}
    C -->|No| D[Fix or wait for human]
    D --> E{Re-Verify and Review pass?}
    E -->|Yes| A
    E -->|No| L[Iter limit or await guidance]
    C -->|Yes| F[Await final approval]
    F -->|Request changes| D
    F -->|Reject| G[Keep worktree and stop]
    F -->|Confirm| H{Version still matches?}
    H -->|Changed| I[Invalidate approval]
    I --> D
    H -->|Matches| J[Integrate exactly once]
    J --> K[Verify Git then record DONE]
```

### Implementation

- [ ] Add a step to build a temporary integration candidate on a specific target commit. Include only verified in-scope contents. Do not auto-stage unrelated changes. If the target branch advanced, re-evaluate impact and re-run affected checks and reviews. Conflicts require human handling.
- [ ] Run integration, regression, and mandatory checks on the exact candidate intended for integration. Record target commit, candidate commit, plan version, test evidence, and review results. Separate mutating actions from the node calling `interrupt()` to prevent repeats on resume.
- [ ] Add the awaiting-final-approval state in `src/graph/workflowGraph.ts`, `routing.ts`, `src/state/`, `src/server.ts`, `src/cli.ts`, and web. Display full diff, criteria, warnings, and target branch on the Action Card. `autoApprovePlan` applies only at the Plan Gate. Keep final approval separate from Retry, checkpoint Resume, and Resume queue.
- [ ] Every confirmation must re-verify the inspected revision and branch update permission. Lock integration per repo and target branch. Allow only fast-forward advancement to the exact tested candidate commit. If the target branch is checked out, update only through its verified clean worktree. Never overwrite local changes, force, push, or deploy.
- [ ] Record integration intent before the operation and outcome after re-reading Git. If interrupted between the two steps, reconcile commits and operation history before continuing. When state is ambiguous, pause for verification. Record DONE only after confirming success. Undoing an integrated change requires a separate reviewed revert.

### Testing and Acceptance

| ID | Test action | Required result |
|---|---|---|
| 5A | Enable auto-approve plan and let all checks pass. Reload the final approval screen, then reject or request changes. | Target branch does not move without confirmation. Requesting changes invalidates old results and respects iteration limits. |
| 5B | Advance target commit, edit candidate, or create a conflicting local file after viewing the diff. | Blocks stale action, states reason, and requires re-review after refreshing evidence. Never overwrites changes. |
| 5C | Two tabs confirm simultaneously. Interrupt immediately before and after updating the branch, then restart. | Integrates exactly once. Target commit matches approved version, no duplicate commits, queue unlocks only after reconciliation. |
| 5D | Module tests pass but integration candidate tests fail. Try approving via API and CLI. | Blocks both paths. UI shows the failing command. Never auto-approves or loops infinitely. |

**Evidence:** new `tests/graph/finalApproval.test.ts` and `tests/server/integration.test.ts`, final-approval screenshots before/after restart, and target commit matched against tested candidate. Run branch-write tests only in temporary repos.

## 6. Task Decomposition and Dependency-Based Orchestration

**Inputs:** the integration workflow from phase 5. An Epic represents a large request. Each subtask has its own goal, criteria, scope, thread, and worktree. Dependency edges determine when tasks may execute.

### Implementation

- [ ] Have Planner propose tasks and dependencies. Users edit and confirm before queuing. Every Epic-level criterion must map to a task or a final integration check. Do not recursively decompose without bound.
- [ ] Persist relationships in SQLite with a plan version. Reject duplicate IDs, self-edges, nonexistent tasks, and cycles. Update task lists and edges in a single transaction. Resubmitting a create request must not create duplicates.
- [ ] Extend `src/server/runQueue.ts`, `src/server.ts`, and `runStore.ts`. Dequeue tasks only after all predecessors are integrated at the right version. Prioritize FIFO among eligible tasks. Default to one task per workspace. Trial up to two independent tasks when they have separate worktrees, non-overlapping write scopes, and non-conflicting test resources.
- [ ] On failure or stop, pause dequeuing new tasks and integration in that workspace. Other active independent tasks finish their current step and pause at a checkpointed point without discarding their results. Resume queue clears only the paused state, not failed dependencies. Other workspaces proceed normally.
- [ ] Integrations remain serialized per target branch. After a prior integration, re-check remaining tasks per phase 5. When replacing a predecessor task with a fix, explicitly link the replacement revision and re-evaluate dependent results.
- [ ] Add an Epic view in Studio with dependency graph, block reasons, and links to each run. Legacy standalone tasks keep the current flow. An Epic completes only when all mandatory tasks are integrated and overall checks pass.

### Testing and Acceptance

Use the example `A → B, A → C, B + C → D`. A changes schema, B edits API, C updates background jobs, D runs end-to-end flow tests.

| ID | Test action | Required result |
|---|---|---|
| 6A | Add edge D → A, a missing dependency, or submit creation twice. | Rejects invalid graph before running. No orphan tasks or duplicates. |
| 6B | Enable two execution slots. Let A succeed, B fail while C is running. Click Resume queue. | No new tasks dequeued while paused. C keeps results at a safe point. D stays blocked after Resume because B has not passed. |
| 6C | Replace B with a fixed version and successfully integrate both B and C. Restart when D is eligible and open two tabs. | D starts only once. If overall Epic checks fail, the Epic is not DONE even though subtasks passed. |
| 6D | B and C edit the same file or share a resource. Also run another workspace. | Does not run concurrently on conflict. Other workspace progresses. Single-slot legacy queue still passes R2. |

**Evidence:** new `tests/server/dependencies.test.ts`, task dequeue and integration timestamps, graph screenshots while blocked and after resuming. No task starts before predecessors or exceeds concurrency limits.

## 7. Project Knowledge and Architectural Rules

**Inputs:** context selection from phase 1, checks from phase 2, and Git sources identified in phase 3.

### Implementation

- [ ] Read workspace-allowed documents from Git, starting with `AGENTS.md`, architecture docs, conventions, ADRs, and behavioral tests. Attach path, module scope, content version, and active status. Use existing search before considering a vector store.
- [ ] Select relevant rules by edited directory. Operator-configured execution policy always wins. Documents may add context or constraints only—they cannot grant permissions, add commands, widen `allowedFiles`, or disable checks. Two conflicting mandatory rules block execution and require owner resolution.
- [ ] Pass the same rule version to Planner, Worker, and Reviewer. Show sources at Plan Gate and review results. Turn automatable rules into configured checks—for example, preventing UI modules from directly importing the persistence layer.
- [ ] Re-verify sources on branch change, doc edit, Resume, or merge. If relevant content changes, refresh context and require re-approval of affected parts. Never use rules just edited by the worker to self-approve its own change.
- [ ] Allow owners to save lessons from reviews as proposed doc updates through the approval flow. Never automatically inject prompts, logs, or data from other workspaces into shared memory.

### Testing and Acceptance

| ID | Test action | Required result |
|---|---|---|
| 7A | Create two modules with different conventions and an expired ADR. Switch between two repos with identical paths. | Correct sources and versions for all three roles. No rule or data leakage between repos. |
| 7B | Edit rules after approval, create two conflicting mandatory rules, then restart. | Identifies conflicting sources and invalidates prior decisions. Must resolve and re-approve to proceed. |
| 7C | Document asks to skip Verify, add commands, or widen scope. Plant an architectural violation in the fixture. | Permissions and commands remain unchanged. Architectural check detects violation and blocks integration. |

**Evidence:** new `tests/nodes/projectRules.test.ts`, adapter tests, rule-source screenshots, and before/after version-change results. All applied mandatory rules must trace back to an exact document or configuration.

## 8. Quality, Cost, Performance Measurement and Real-World Trial

**Inputs:** the baseline collected before phase 1 and runs with verified data. Figures below are proposed trial thresholds. Lock hardware, budgets, and thresholds before running to avoid post-hoc tuning.

### Implementation

- [ ] Use `src/observability/logger.ts` to emit events keyed by workspace, Epic, thread, node, iteration, and attempt. Separate queue wait, human wait, agent execution, Verify, and integration durations. Deduplicate on checkpoint replay or SSE reconnect.
- [ ] Record tokens and costs when adapters return trustworthy data, along with model and pricing-table version. If missing, display "no data" and reporting coverage percentage. Never coerce missing data to zero cost. Turn and time limits stay enforced when cost cannot be measured.
- [ ] Configure budgets per task and Epic. Check before launching the next paid step. When exceeded, persist state and await a decision. Explicitly state limits if cost is only known after a command completes.
- [ ] In SQLite, paginate history by workspace and time. Load full graphs only when running or recovering, avoiding full session reconstruction on startup. Schedule from the active queue, independent of the viewed history page.
- [ ] Add reports in Runs and Checks. Redact sensitive data in logs; export aggregate reports free of source code, prompts, or secrets. Define retention windows and require confirmation before cleanup. Never prune checkpoints of active or pending runs.
- [ ] Compare old and new flows across the same 20 trial tasks: 5 bug fixes, 5 cross-module changes, 5 refactors, and 5 UI changes. Run on independent copies from the same commit, alternate execution order between groups, and use equal budgets and hidden test suites. Reviewers score against locked criteria before viewing results. Record failures too.

### Testing and Acceptance

| ID | Test action | Required result |
|---|---|---|
| 8A | Use mock clock and adapter returning known numbers, SSE replay, retries, restarts, missing tokens, and budget exceedance. | Totals match fixture data with no double-counting. Missing data is clearly marked. Does not launch the next paid step after hitting the cap. |
| 8B | Seed 10.000 history runs and 100 queued tasks across 10 workspaces. Measure 3 startups and 100 reads of 50-run pages on reference hardware. | Proposed target: ready within 5 seconds each time, list API p95 under 500 ms. Zero lost tasks, zero duplicate pickups, within concurrency caps. Record peak memory and SQLite size. |
| 8C | Run R1–R6 under load; check reports and cleanup, backup, and restore workflows. | Every sample pending run recovers cleanly; no fake secrets leak into reports. Restored backup matches counts and statuses. |
| 8D | Run 20 paired tasks on an approved repo with real AGY and Codex. | Evaluate against the decision table below. If mock-only, draw conclusions solely about orchestration and continue internal trials. |

### Rollout Decision Criteria

| Metric | Calculation and proposed threshold |
|---|---|
| Business correctness | Tasks passing independent tests and owner acceptance out of 20. Proposed: at least 18/20 and no worse than baseline. |
| False completion | Count tasks marked DONE that fail mandatory criteria under independent testing. Required: 0 in the trial suite. |
| Severe incidents | 0 wrong-commit integrations, overwrites of existing edits, skipped approvals, lost recovery checkpoints, or duplicate task pickups. |
| Efficiency | Report median and p95 duration, revision rounds, and human interventions. Separate machine time from wait time. If median machine time rises over 20%, explain and obtain acceptance before expanding. |
| Cost | Total cost of all runs including failures divided by accepted tasks. Report data completeness separately. If zero tasks pass or data is insufficient, leave cost inconclusive. |
| Regressions | Compare new bugs over the same post-integration window (proposed: 7 days). Zero severe bugs and total bugs no higher than the control group. |

**Evidence:** new `tests/observability/metrics.test.ts` and `tests/server/history.test.ts`, load report, and 20-pair results table. This sample governs whether to proceed to supervised trials at the next scope. Do not generalize results to every project.

## Release, Rollback, and Handoff

1. **Before enabling**, record app version, schema, and configuration. Test upgrades on a SQLite copy containing runs in every state. Prefer additive changes that read old snapshots. Store graph version alongside checkpoints. Refuse to run with incompatible versions.
2. **Rollout order:** temporary repo → one trial workspace → small group with human reviewers → phase 8 evaluation. Each scope expansion must review open defects and regression results.
3. **On failure**, stop accepting new work for the affected area, wait for active writers to stop safely, and preserve worktrees, checkpoints, and evidence. Disable the feature for new runs. In-flight runs continue on a compatible version or wait for verification. Never downgrade schemas automatically, overwrite the DB with an old copy, or reset Git.
4. **Owners:** implementing engineer builds and runs tests; independent reviewer inspects evidence; module owner confirms business behavior and integration permission. One person may cover multiple roles in internal trials. Clearly note when independent review is absent.
5. **Start implementation** with one small change for 1A. Write a deterministic test with the target file at the end of the list, prove the old collector misses it, then add task-based ranking. Keep this test as a regression for later phases.

### Post-Phase Record Template

| Field | Required content |
|---|---|
| Version | Phase, commit, schema version, configuration, and environment |
| Testing | Case ID, inputs, expected, actual, exit code, pass/fail/skip counts |
| Evidence | Filtered logs, UI screenshots, thread IDs, commits or reconciliation data, report paths |
| Limitations | Mocked vs. live parts, open defects, repro steps, and owners |
| Decision | Pass or fail, approver, timestamp, enabled scope, and rollback procedure |
