# Workflow Studio Upgrade Acceptance Record

Per the [8-phase plan](2026-12-29-workflow-studio-large-projects.md). The implementing engineer performed self-verification as chosen by the project owner. No independent review has been conducted yet. Initial baseline was HEAD `6d1576c2` with existing uncommitted changes, Node 26.14.0, Git 2.56.1.windows.1, Windows PowerShell, and Chrome. The user's live database was not used for interruption testing.

## Baseline

- 84/84 tests across 11 files. Typecheck, backend build, web build, Chrome, CLI Dry-run revise DONE 2/3, and `git diff --check` all passed.
- Local baseline source code was saved at `dist/acceptance/baseline/source` during work, not committed to Git. Do not rely on HEAD alone to reproduce this version.
- Test scenarios use mock adapters, temporary repos, and isolated SQLite databases. Validation against external repos, task suites, and real agent budgets awaits designation by the project owner. Images and logs in `dist` may be overwritten on subsequent runs.

## 1. Scope Analysis

| Case | Evidence |
|---|---|
| 1A | Test failed before the fix because `src/z.ts` was not found. After the fix, found all of `src/z.ts`, `src/handler.ts` via alias, and `src/chi trả.test.ts` via indirect import, with stable, repeatable results across 1.000 files. |
| 1B | Fixture with circular imports, Unicode files, large files, aliases, fake credentials, and a 10-byte budget. Emits warnings; missing requested files or dependencies prevent auto-approval. Source contents are not passed into context. |
| 1C | CLI and Chrome display reference files separately. Rejection does not invoke the worker. Narrowing the list to only `invoice.ts` was verified directly at the worker. Screenshot `dist/impact.png`. |
| R1–R6 | In addition to the legacy Studio scenario, `scripts/studio-recovery.ts` uses a child process exiting with code 42 mid-Worker or mid-Verify. Verifies stale diffs, out-of-scope files, HTTP 409, call counts, and contents after Resume. Server tests also cover live PID, missing baseline, and changed HEAD. |

Fixed a bug where the previewer also read new out-of-scope files when a valid file was present. Retested with marker text in the out-of-scope file, verifying both the UI and API response. Screenshot `dist/scope-blocked.png`. Static analysis limits and recovery steps are documented in README.

**Phase 1 passed** · 89/89 tests passed, none skipped. Typecheck, server build, UI build, Chrome, CLI Dry-run revise DONE 2/3, and `git diff --check` passed. Re-run after fixing diff filtering and verifying CLI auto-approval compatibility. Local logs in `dist/acceptance/phase1/`.

## 2. Evidence Checks

| Case | Evidence |
|---|---|
| 2A | Before the fix, all 4 new cases failed. Blocked empty configuration, worker PARTIAL/FAILED even when Reviewer returns APPROVE, command timeouts, and failing exit codes. |
| 2B | First command passed, contract test failed due to missing `x.txt`. Creating the file and re-checking produced a passing result under a new version. |
| 2C | A command exiting 0 that wrote out-of-scope `other.txt` was blocked. Verifier only accepts commands from configuration; step names in the plan do not become commands. |
| 2D | After modifying a file between two confirmations, the graph re-ran Verify without calling the worker a second time. Chrome reloaded at the waiting step, entered evidence, and checked Checks. Screenshot `dist/acceptance-checks.png`. |

`STUDIO_GATES` configuration in README is optional for server or CLI. Manual evidence is the user's attestation for the inspected revision. Selecting the right business verification commands still requires the project owner.

**Phase 2 passed** · 94/94 tests passed, none skipped. Typecheck, server build, UI build, Chrome, CLI Dry-run revise DONE 2/3, and `git diff --check` passed. When adding a bad CLI input case, rebuilt and re-ran 34/34 tests across CLI, verify, graph, and config, including the new case. Total of 95 distinct cases verified. Local logs in `dist/acceptance/phase2/`.

## 3. Isolated Git Worktrees

| Case | Evidence |
|---|---|
| 3A | Rejects a dirty workspace without confirmation. A writes then fails; B receives the exact clean commit contents after Resume queue. Compared HEAD, index tree, Git status, and user file contents before/after. |
| 3B | Restarting at the approval step preserves the same worktree. Switching branches or moving the directory causes POST resume to return 409. Restoring the exact location allows only one of two concurrent requests to be accepted. |
| 3C | Paths with spaces and subdirectories use the root queue lock. Cleanup is rejected when active or when unsaved changes exist. Clean worktree cleanup preserves the branch. Tested setup with a mock runner, verifying lockfile, npm flags, and isolated data variables. |
| 3D | Reopened a DB containing completed and pending sessions with isolation disabled. Enabling isolation kept old sessions readable and completable at their original paths. |

Does not auto-install dependencies or delete user data. Isolation of external services depends on how the test program uses environment variables. Networked `npm ci` has not yet been run inside a sample worktree.

**Phase 3 passed** · 99/99 tests passed, none skipped. Typecheck, server build, UI build, Chrome, CLI Dry-run revise DONE 2/3, and `git diff --check` passed. Additionally verified CLI initializing a worktree in a dirty repo with a real file-reading command and PORT, DONE 1/3. Chrome confirmed the worktree path after both restarts, with source files preserved. Screenshot `dist/worktree.png`. Local logs in `dist/acceptance/phase3/`.

## 4. Full Review by File and Module

Same HEAD, compatible SQLite schema. Set `STUDIO_GATES` and a 24.000-character limit. Real Git in a temporary directory. Mocked AGY and Codex adapters. Before the fix, case 4A falsely reported DONE despite two planted errors in the file.

| Case | Evidence |
|---|---|
| 4A | `tests/verify/diffCoverage.test.ts` places `BORDER_ERROR` at offset 23.997 and `TAIL_ERROR` past 100.000 characters. Caught both issues even when the summary returned APPROVE. |
| 4B | Compared Git rename old/new, checked both index contents and subsequent edits. Duplicate IDs, missing files, read errors, and binary files cannot auto-approve. CLI adapter test verifies chunk IDs in both prompt and response. |
| 4C | Stopped the reviewer after the first chunk and recreated the graph. Recovery skips re-reading when the version matches, re-reads when the file changes, and writes code only once. Standalone `node client.cjs` test detected an `api.cjs` contract change. |

Module units are identified by file path. Findings include chunk location, decision, and remediation. Manual checks rely on what the owner confirms. Each re-Verify re-reviews all chunks to avoid retaining stale dependent results.

Regression R6 hit a bug in Chrome when history loaded slowly. Before the fix, the first response arriving after New task cleared tab 2's selection. The test now holds the `GET /api/runs` response until "Keep my draft" is entered. After the fix, initial selection and a new-draft request are distinguished, and the draft remains visible after approving in tab 1. Verify, adapters, and graph groups passed 55/55.

**Phase 4 passed** · 105/105 tests passed, none skipped. Typecheck, server build, UI build, Chrome, CLI Dry-run revise DONE 2/3, and `git diff --check` passed. Self-verified on 29/12/2026, 22:00 UTC+7. Chrome opened the final chunk at 95.975, confirming `LAST_SECTION` and 5/5 chunks with results after two restart cases. Tested internally on a separate branch; disable `STUDIO_GATES` for new runs to roll back. Local logs in `dist/acceptance/phase4/`.

## 5. Final Approval and Controlled Integration

Same HEAD and SQLite. Temporary Git repo, local branch, configured with `STUDIO_WORKTREES`, `STUDIO_GATES`, and `STUDIO_FINAL_REVIEW`. Mocked AGY and Codex services. Before the change, case 5A returned DONE instead of `AWAITING_FINAL`. Graph/server/CLI groups passed 48/48 after implementation.

| Case | Evidence |
|---|---|
| 5A | `tests/graph/finalApproval.test.ts` auto-approves the plan and recreates the graph with the same checkpoint. Reject leaves HEAD unchanged and keeps worktree files intact. Requesting changes invalidates prior results; at the iteration limit it only waits for a decision to increment iter. |
| 5B | `tests/server/integration.test.ts` checks stale versions, local files, and candidate edits. API returns 409. Graph checks whether the target branch advanced and refuses integration until rebuilt, tested, reviewed, and confirmed on the new version. Other files on the target are preserved. |
| 5C | Simulated interruption by failing before and after the Git write node. Recreated the graph, restored the checkpoint, and verified exact SHA and commit count. Chrome restarted the SQLite server while awaiting approval; two tabs submitted concurrently and received 202 and 409. A separate run `ccc5c42e-fd39-4796-9736-b76776bae7b9` moved from `be2a11d1` to `dd447d39` exactly once. |
| 5D | Integration command passed in the task worktree and failed in the candidate checkout. API rejected, CLI asked to reselect, and Chrome disabled the integrate button. Rejection kept HEAD unchanged. |

Test scope is a single local Studio with one user holding repo write access. Git locking covers Studio-managed tasks. Physical power loss, external Git hooks, or multiple users mutating the branch concurrently with other tools have not been tested. Reverse changes via a separate revert task. Stop accepting new tasks and keep the old configuration until reconciliation completes before turning off the flag.

**Phase 5 passed** · 113/113 tests passed, none skipped. Typecheck, server build, UI build, Chrome, CLI Dry-run revise DONE 2/3, and `git diff --check` passed. Self-verified 29/12/2026 22:17 UTC+7. First run had 112 pass, 4A timed out at 30s. Skipped index lookup for untracked files, used a separate 60s limit for 4A and capped Vitest at four workers, then re-ran all. Screenshots `final-before.png`, `final-after.png`, `integrated.png`, and `failed-candidate.png`. Tested only with human approval on local Git. Local logs in `dist/acceptance/phase5/`.

## 6. Epics and Dependency-Based Orchestration

Same HEAD; dependency data lives in SQLite snapshots, writing related threads in a single transaction. Enabled `STUDIO_FINAL_REVIEW` and set slots to 2 for a diamond graph. Initial failing test picked D before A when D appeared first in the list.

| Case | Evidence |
|---|---|
| 6A | `tests/server/dependencies.test.ts` rejects cycles, duplicates, self-references, missing targets, and missing criteria. `scripts/studio-epic.ts` submits an invalid graph, leaving 0 rows. Concurrent submission of two valid copies with the same ID returns 200/201 and exactly 4 threads. |
| 6B | In a separate Chrome run, A integrated `e5514d7f`, then B and C started 24 ms apart. B failed, C stopped after the worker. Resume queue kept D in queued. C wrote code only once. |
| 6C | C integrated `e4378075`, B was replaced via the UI and integrated `2aaa4757`, and D ran exactly once. Reloaded snapshot when D became eligible in the SQLite test. Chrome restarted the real server while D awaited approval. Commit D `f8b818f9` contains all predecessor history. Overall command returned 1, keeping the Epic out of DONE. |
| 6D | Separately tested overlapping files, overlapping resources, separate workspaces, and FIFO. Regression cases R2 preserved the single-slot flow. |

Planner uses sequential steps as the initial proposal. The reviewer enters relationships and resources in JSON before queuing. Not yet tested with real-project databases and external resources. Can fall back to standalone tasks or a single slot without deleting history.

**Phase 6 passed** · 116/116 tests passed, none skipped. Typecheck, server build, UI build, Chrome, CLI Dry-run revise DONE 2/3, and `git diff --check` passed. Self-verified 29/12/2026 22:26 UTC+7. Chrome opened D on the second tab after restart. Screenshots `epic-blocked.png`, `epic-resumed.png`, `epic-overall.png`. Limited to internal testing; prefer a single execution slot. Local logs in `dist/acceptance/phase6/`.

## 7. Project Rule Sources

Same HEAD; snapshots and checkpoints add source, scope, Git blob, and version. `STUDIO_RULES` configuration only allows files from the test repo. Before the fix, case 7A received no sources. Nodes/adapters/server groups passed 67/67 before adding the uncommitted-file edit case.

| Case | Evidence |
|---|---|
| 7A | `tests/nodes/projectRules.test.ts` uses two Git roots with identical file names, different UI guidelines, unrelated API docs, and an expired ADR. Planner, Worker, per-chunk reviewer, and summary reviewer all receive the same version ID. |
| 7B | Changed `AGENTS.md`, approved the old plan, and recreated the graph. Divergent rules between two sources blocked the worker. In Chrome, modified the doc then restarted SQLite during a conflict, closed the task, reopened, fixed the source, ran Reload rules, and reconfirmed. Only one worker round executed. |
| 7C | Text asking to skip Verify, add commands, or expand scope does not change test configuration or allowed files. An architecture command executed via Node detected a forbidden import and passed after refactoring to an API call. |

Automatic conflict detection is limited to `@require` directives. The sample checker does not yet resolve TypeScript aliases or dynamic imports. Enable only for an approved repo file list. Disable after finishing or reconciling old runs.

**Phase 7 passed** · 120/120 tests passed, none skipped. Typecheck, server build, UI build, Chrome, CLI Dry-run revise DONE 2/3, and `git diff --check` passed. Self-verified 29/12/2026 22:35 UTC+7. Chrome verified conflict, restart, re-checking sources, and re-approving the plan. Screenshots `rules-sources.png`, `rules-conflict.png`, `rules-refreshed.png`. Enabled internally with per-repo approval. Local logs in `dist/acceptance/phase7/`.

## 8. Measurement and Controlled Trial

Resumed after a quota interruption on 30/12/2026. Same HEAD; SQLite schema adds a history index and graph version 1 for new runs. Executed on Windows 10.0.26300, Intel Core i5-12450H, and Node v26.14.0. Test budgets use sample data. All AGY and Codex calls in automated tests are mocked.

| Case | Result |
|---|---|
| 8A | `tests/observability/metrics.test.ts` checks a mock clock, schema retries, samples missing tokens and cost, Epic totals, and thresholds for turns, tokens, USD, and time. `tests/server/history.test.ts` blocks the worker at 1 turn, reopens a DB copy with a cap of 6 turns, and completes after 5 turns including retries. |
| 8B | `scripts/studio-load.ts` creates 10.000 history records and 100 pending tasks across 10 workspaces, reading 50 runs per page. Measured from calling server creation to health response in the running Node process. Limits: 5.000 ms per startup and 500 ms p95 for 100 reads. |
| 8C | Backup taken with the server closed contains 10.100 rows. After restore, each workspace has one run awaiting approval and nine tasks queued. API refuses to delete pending runs or accept wrong confirmation. Expired-record cleanup tests ran only against a temporary DB. |
| 8D | Awaiting designation of repo, commit, tasks, independent tests, model, effort, and budget. No real comparison pairs exist yet; 7-day regression tracking has not started. |

The [20-pair comparison table](2026-12-29-workflow-studio-pairs.csv) splits evenly across four groups and alternates execution order. Inputs and expected answers must be locked before running. Use an independent copy of the same commit for each run. Retain failed runs and leave missing costs blank. Evaluate against the thresholds locked in the plan. Do not count mock test runs toward comparison results.

**Passed 8A–8C within mock scope. Phase 8 is not yet accepted.** Self-verified 30/12/2026 08:36 UTC+7. 125/125 tests across 21 files, none skipped. Typecheck, server and UI builds, Chrome with `STUDIO_LOAD_TEST=1`, CLI Dry-run revise DONE 2/3, and `git diff --check` all exited 0. Vite warns about a JS chunk larger than 500 kB.

Three readiness times were 410,33 ms, 186,50 ms, and 441,43 ms. Page read p95 was 40,36 ms. SQLite size 43.118.592 bytes, peak Node process RSS 391.897.088 bytes. Chrome verified R1–R6, final approval, Epic, rules, and budgets while the process served an additional 1.203 background reads. The load server and UI test servers used separate DBs. Do not extrapolate these results to real repos. Local reports, logs, and screenshots are in `dist/acceptance/phase8/`, including `load.json`, `usage.png`, `budget.png`, and `budget-resumed.png`.

Not expanded beyond internal testing. Budgets are counted per workflow run and do not yet include Planner requests proposing an Epic before queuing. To roll back, stop accepting new tasks, keep existing configuration while draining old checkpoints, and back up the DB while Studio is closed. Never auto-delete history.
