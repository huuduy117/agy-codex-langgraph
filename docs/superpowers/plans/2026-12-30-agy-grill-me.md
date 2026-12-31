# Integrating /grill-me into AGY Planner in Workflow Studio

Plan dated 30/12/2026 · Not yet implemented · Applies to Studio, CLI, single tasks, and Epics.

## Goal and Design Decisions

Reduce the number of business decisions inferred by the Planner on its own. AGY asks questions to a dedicated subagent that has read the codebase and requirements. Only escalate questions with insufficient evidence to the user. LangGraph keeps the answer history, decides when planning is allowed to proceed, and persists waiting state. The user can inspect which requirement each plan criterion originates from.

**The most important unverified point** is whether the installed AGY CLI version properly recognizes the `/grill-me` skill in non-interactive mode, returns JSON matching the schema, and resumes the right conversation across multiple turns. Phase 1 must answer this with a real experiment. Do not mark the integration as successful based only on mock results.

### Existing Behavior to Preserve

- `src/adapters/agyCliAdapter.ts` shares `buildArgs` with `--disable-slash-commands` for both Planner and Reviewer. Keep that flag on both existing paths. Only the clarification adapter is allowed to invoke one fixed skill.
- `src/nodes/agyPlannerNode.ts` currently collects impact and composes Epic criteria. Move the collection step before the Q&A step and reuse the same result for Planner. Preserve missing-context warnings and Epic constraints.
- `src/graph/workflowGraph.ts` has two paths to Planner: from START and after project_rules. Both must go through the same decision point. When rules change, re-check the affected decisions.
- `POST /api/epics/plan` in `src/server.ts` calls AGY directly. Bring the Epic drafting call into the persisted-state and budget-accounting flow in Phase 5.
- Keep the current `PlanSchema` for the final output. The specification is separately versioned data. Do not let answers self-grant permissions, expand allowedFiles, replace Verify commands, or self-approve integration.

### Proposed Modes

| Mode | Behavior | When skill is missing |
|---|---|---|
| Off | Keep the current planning path; do not invoke clarification | Works as before |
| Auto | Use context and rules to skip simple, complete tasks. Invoke the skill when important decisions remain | If asking is required, stop and explain how to proceed |
| Always | Always invoke the skill at least once. Allow concluding that information is already sufficient without forcing redundant questions | Stop before Planner |

Keep the system default at Off during rollout. Default to Auto for the pilot workspace after passing Phase 6. Old runs without this setting continue using Off. Dry-run uses clearly labeled simulated scenarios. Users who want to continue when the skill is missing can create a new run in Off mode. Do not switch modes automatically.

When user input is needed, show one question per turn, 2–4 options when appropriate, and a free-text input field. Allow free-text-only questions if no reliable options exist. Default to at most 8 questions sent to the subagent, including questions escalated to the user. Escalating the same question does not count as an extra turn. Display turns used over the limit without predicting total question count. Every model call, including repairing invalid JSON, counts toward the budget. Only the worker consumes implementation iterations.

```mermaid
flowchart TD
  S[Task or Epic request] --> R[Rules and context]
  R --> M{Mode and clarity}
  M -->|Off or Auto already clear| P[AGY Planner]
  M -->|Needs analysis| G[AGY /grill-me]
  G --> Q{Valid result}
  Q -->|Questions remaining| X[Subagent reads requirements and repo]
  X -->|Valid evidence found| G
  X -->|Missing or conflicting| H[Wait for user]
  H -->|Answer or revise| G
  Q -->|Sufficient data| T[Lock specification version]
  T --> P
  Q -->|Quota exhausted or error| B[Wait for handling]
  B -->|Allowed to continue| G
  P --> A[Approve plan or confirm Epic]
  A -->|Approved task| D[Write tests first per AC]
  D --> E[Implement and self-review diff]
  E --> F[Hand off for user to push or open PR]
  F --> J[Wait for CI on exact commit]
  J -->|Pass| V[Review and final approval]
  J -->|Fail| L[Wait for concrete error log]
  L -->|Evidence provided| K[Fix root cause]
  K --> E
```

### One Subagent Responsible for Answering Clarification

- Select one read-only session per task. Prefer a session that has already analyzed the right requirement, impacted modules, callers, and related tests at the same revision. If no suitable session exists, initialize exactly one session from the collected context. Do not call multiple agents to vote. Record why it was chosen, verify relevance via citations, and refresh when context changes.
- Provide this session with the original requirement, approved decisions, related Epic specification, project rules, documentation, code, and relevant tests. Search further inside the repo when evidence is missing. Isolate this session from the questioning AGY, Worker, and Reviewer. Do not grant permission to edit files, approve plans, run arbitrary commands, or read other workspaces.
- Answer questions about existing behavior or confirmed requirements itself with specific citations. New requirements may intentionally change old behavior. Do not use old tests to reject new requirements. When an unsourced product decision is needed, an unresolved conflict exists, or permissions must change, escalate that exact question to the Action Card with a recommendation and rationale.
- For example, the subagent may cite `src/nodes/codexWorkerNode.ts` to explain when iteration increments. If there is no decision about automatically purchasing extra turns when the budget runs out, the subagent must not agree on its own.

### Shift-left and CI-delegated Testing Policy

Applies to all six implementation phases and the target workflow, including CLI, Studio, Epic, subagent, Worker, Reviewer, Verify, Retry, and Resume. This rule takes precedence over test-execution instructions in older plans. Off only disables Clarification.

1. **Before coding** — Define AC, example inputs, observable outcomes, edge cases, related tests, and the responsible CI job. Write tests first for behavioral changes. Pure refactors keep tests describing behavior. Record appropriate verification methods for docs and visual changes.
2. **Default local behavior** — Only read code and diff, and self-review syntax, types, imports, scope, regression risks, and written tests. Keep Git, diff, allowedFiles, and workspace-rule checks. Do not run repo-wide compiler, build, lint, format, test suite, or browser tests. Do not run them indirectly through scripts, hooks, wrappers, or other agents to bypass this limit.
3. **Single exception** — Only when complex logic needs quick confirmation, record the reason and select exactly one affected file. Use an existing runner with an exact file path; no globs, directories, watch mode, full-suite fallback, or auto-installing dependencies. For example, with installed Vitest: `vitest run --silent --reporter=dot <file.test.ts>`, verifying the filter matches only that file before running. With ESLint: `eslint --quiet <file.ts>`. Cap combined stdout and stderr placed into context at 30 filtered lines while preserving the exit code.
4. **Max Retry = 1** — At most one initial run and one retry for the same check within a task. If the first run fails for an unclear cause, stop immediately and report the file, short error, and what is missing. Retry once only when the cause is clear and fixed. If it still fails, stop. Expected RED on a targeted test also consumes the initial run; GREEN is the final run. Do not reset this limit via Retry +1 iter, switching agents, changing commands, or restarting.
5. **Handoff** — List modified files, summarize changes, note checks run and skipped, and suggest `git add -- <file...>`, `git commit -m "<summary>"`, and `git push -u origin <branch>`. Remind the user to review staged changes. Do not commit, push, or open a PR automatically. If the repo only runs CI on PRs, explicitly note the PR step.
6. **CI** — Run lint, format check, typecheck, build, full suite, Chrome, and regression checks in the pipeline after push or PR. If the runner supports it, run new tests against the base code in a separate checkout to confirm RED with the right assertion, then GREEN on the proposed commit with the same test. Infrastructure failures are not RED. If RED evidence is missing, explicitly state that tests were only written first; do not claim a proven TDD cycle. A separate commit for tests is not required.
7. **Waiting for results** — Distinguish `awaiting_ci` from pass. Only accept required-job evidence matching the exact repo, commit, and reviewed contents. Missing pipeline, missing jobs, cancelled, skipped, stale SHA, or post-push changes do not count as passing. If a provider integration does not exist yet, use an Action Card to accept the run URL, SHA, and human-confirmed result. Do not treat manual reports as automated verification.
8. **CI failure** — Only fix when given a concrete stack trace, failed assertion, or diagnostic with file and line from the failing job. If only a red status is available, ask for the relevant log excerpt and stop. Do not pull the entire log into context. Fix only the failing cause; do not refactor out of scope. Hand off the new diff and wait for a new CI run.

## Shared Acceptance Process

1. Before editing, record HEAD, uncommitted changes, Node, Git, and AGY versions, plus skill source and version. Capture an Off baseline with the same test set. Use a temporary Git repo, isolated DB, separate port, and mock data. Do not use the live Studio DB.
2. Write test cases for each phase. Run only the phase test group and the shared suite on CI. Hand off and wait for results before advancing. Follow the local exception and retry limit above.
3. Self-check and write a sign-off record according to the project owner's choice. Advance only when every criterion in the phase passes. Do not count skipped tests, missing access, or missing budget as passing.
4. Do not spend real quota outside budgeted probes. Agree in advance on repo, model, effort, turn limit, time limit, and cost. Keep this evaluation separate from the previous upgrade plan's 8D comparison.

**Shared CI-only suite** — Identify the actual pipeline and scripts supported by the repo. Configure jobs for lint, format check, typecheck, backend and UI build, full tests, Studio in Chrome, and dry-run revise. If a job is missing, add it or record the gap and remain waiting. Real AGY probes may only use trusted budgeted runners; do not expose secrets to untrusted PR code.

Check both legacy and TDD execution modes. Preserve regression tests for plan approve/revise/reject, Retry +1 iter, Resume queue, restart recovery, changed diff, out-of-scope edits, two tabs, quality checks, final approval, Epic, rules, and budget. The project's most recent baseline is 125 tests; recount when starting implementation.

## 1. Verify /grill-me and the AGY CLI Protocol

**Deliverable:** a decision on whether the skill can be used directly or whether we must stop to resolve compatibility.

- [ ] Identify the pipeline and push/PR triggers, required job list, and where to retrieve SHA and evidence. If no pipeline exists, include CI configuration in the first change. Do not run the shared suite locally as a substitute.
- [ ] Check AGY CLI using the exact binary, account, directory, model, and profile Studio uses. Determine registration method, full name, version, and skill source. Check for name collisions between plugins and workspaces. Only use trusted sources.
- [ ] Create a standalone probe in `scripts/probe-grill-me.ts`. Test direct command, stream-json, and stream-json with a minimal JSON Schema in order. Send an ambiguous task, answer one question, and verify the next question reflects the chosen answer. Cross-check using skill-execution signals from the CLI or filtered tool logs. A plausible answer alone is not enough evidence.
- [ ] Compare two ways of maintaining context. Prefer resending the structured specification and history on each turn. If a conversation ID is needed, use an ID bound specifically to the thread, repo, and decision revision. Do not use `--continue` pointing to the most recent conversation.
- [ ] Test with two workspaces containing distinct marker data. Verify timeout, process cancellation, missing skill, invalid schema, and denied commands. Check Git HEAD, index, tracked files, and untracked files before and after. Separate fixed arguments from user-provided input.
- [ ] Document the proven protocol in writing. If it only works interactively in a terminal, stop the phase. You may propose using approved skill instructions as a separate prompt, but the project owner must re-approve the scope before taking that path.

| Case | Test | Pass criteria |
|---|---|---|
| 1A | Real probe with question and answer | Evidence the skill ran, at least two properly linked turns, and machine-readable output |
| 1B | Missing skill, timeout, invalid output | Clear error classification; neither Planner nor Worker is invoked next; no infinite loop |
| 1C | Two repos and input containing another slash command | No data leakage, no command expansion outside the allowlist, no repo mutations |
| 1D | Inspect args across all three roles | Planner and Reviewer keep slash commands disabled; only Clarification may invoke the skill |
| 1E | Standalone subagent probe with two repos and one underspecified question | Reads the right sources, writes no files, no session cross-talk, escalates the missing-data question to the user |
| 1F | Inspect pipeline config and triggers | Required jobs exist on CI; no local execution required |

**Verification** — CI runs `tests/adapters`, the shared suite, and the separate real probe. Save CLI version, skill name, test matrix, exit codes, billed turn count, and sanitized transcripts. If it does not pass, remove the probe from the main path and stay Off.

## 2. Standardize Questions, Answers, and Task Specification

**Deliverable:** Zod schemas, dedicated adapter, mock scenarios, and shared data contract between backend and UI.

- [ ] Extract `src/state/clarification.ts` and add optional fields to `workflowState.ts`. Store mode, questions presented, limit, revision, source fingerprint, and pending question. Use defaults compatible with old checkpoints.
- [ ] Add `clarify` via a dedicated adapter or optional capability in `src/adapters/types.ts`, `factory.ts`, `agyCliAdapter.ts`, and `mockAdapters.ts`. Reuse schema validation, timeout, abort signal, and NDJSON handling. Default to one retry to repair invalid output; check budget before every call.
- [ ] Split AGY results into `ask`, `ready`, and `blocked`. The server assigns questionId and validates option ID, answer type, and revision. Distinguish evidence-backed subagent answers from direct user decisions. Store `answeredBy`, `sourceRefs`, `contextFingerprint`, and status `answered` or `needs_user`. Verify sources belong to the right repo or requirement, match the revision, and support the conclusion. A recommended option never becomes an answer automatically.
- [ ] Persist specifications as immutable versions. Each AC has an ID and origin. Clearly mark repo facts, user decisions, and assumptions. When editing an earlier answer, create a new revision, retain history, and invalidate dependent answers. If dependencies cannot be determined, re-ask the downstream questions.
- [ ] Block ready if required issues remain, any AC is unverifiable, or unresolved conflicts exist. Limit question, answer, and payload sizes at the API; do not log full transcripts.

| Data | Minimum fields |
|---|---|
| Question | id, revision, topic, text, required, options, optional recommendedId, rationale, fileRefs |
| Answer | questionId, revision, selectedId or text, timestamp, and confirmation source |
| Decision | id, content, source, answer or file reference, validity status |
| TaskSpec | version, objective, inScope, outOfScope, constraints, decisions, assumptions, acceptanceCriteria, edgeCases, dependencies, verification, openQuestions, contextFingerprint |

| Case | Test | Pass criteria |
|---|---|---|
| 2A | Parse all three output types and free-text answers | Valid data round-trips through JSON and checkpoints without loss |
| 2B | Duplicate IDs, fake option, empty text, oversized payload, ready with blocker | Rejected cleanly without writing bad state |
| 2C | Edit the first answer after answering three questions | Old version remains traceable; dependent decisions are not reused |
| 2D | Load old run and run in Off mode | No questions generated; PlanSchema and original call count unchanged |
| 2E | Fake source, wrong revision, evidence contradicting requirement, self-claimed user role | Does not self-lock; answer origin is assigned by the server |
| 2F | Load old state without CI data | Never infers pass from missing results |

**Verification** — CI runs `tests/state tests/adapters tests/config` and the shared suite. Create `tests/state/clarification.test.ts` and sanitized fixtures from Phase 1. On rollback, keep the new data fields and disable the feature for new runs only.

## 3. Orchestrate Q&A in LangGraph, API, and CLI

**Deliverable:** a complete Q&A loop working over API and terminal, testable independently of the UI.

- [ ] In `src/graph/workflowGraph.ts`, `routing.ts`, and `src/nodes/`, add steps for context collection, mode decision, skill invocation, waiting for answers, and specification validation. Separate the AGY-calling node from the `interrupt()` node so answering does not re-bill the question already asked.
- [ ] Auto prefers reading existing files, tests, rules, and APIs. Ask when multiple valid business behaviors exist, or when permissions, data, compatibility, or success criteria are unclear. Record the reason for asking or skipping. If a model is used to classify, count that call toward the budget.
- [ ] Update `src/server.ts`, `src/cli.ts`, `src/config/env.ts`, and `src/server/recovery.ts`. Propose `STUDIO_CLARIFICATION_MODE=off|auto|always`, `STUDIO_CLARIFICATION_MAX_ROUNDS=8`, and matching CLI flags. Persist effective config per run. Include pre-write nodes in recovery checks when no baseline exists yet.
- [ ] Keep lifecycle `paused` and add pendingInterrupt type `clarification`. Use `POST /api/runs/:threadId/resume` with actions answer, revise, or abort. Validate thread, revision, questionId, and status immediately before accepting a decision. Return 400 for invalid payloads and 409 for already-handled or stale questions. Emit updated snapshots over SSE.
- [ ] Enforce limits where execution happens. Replace repo-wide default commands in `src/config/env.ts`, env examples, and `workspaceService.ts` suggestions. Enforce both `verifyCommands` and `gates.checks` in `src/verify/verifier.ts`, including API overrides, old checkpoints, and project rules. Do not forward arbitrary repo commands into CI. Only allow the exception through a file-scoped runner. Constrain agent tool permissions, not just prompts.
- [ ] In `verifyNode.ts` and the graph, keep diff audits independent from CI status. Do not treat an empty command list as pass evidence. Add an awaiting-CI interrupt before final approval; do not auto-trigger Worker when CI fails without logs. Handle CLI, Studio, and Epic.
- [ ] Add the subagent-answering branch before interrupt. Validate the answer and sources before sending back to AGY. If the user revises a decision, update the same session or rebuild from still-valid history. Subagent errors must never become answers.
- [ ] Add TDD state in the graph, `codexWorkerNode.ts`, Codex requests, mocks, and verifier. Record the write-tests step before implementation without requiring local test runs; collect diffs even when the process fails. Record AC, phase, allowed command, exit code, failure reason, and test hash. Preserve PlanSchema by storing AC-to-test mapping separately per plan version. Present it for approval alongside the plan.
- [ ] Currently Worker increments iteration every time the node is entered. Change it to increment once when starting a plan-execution round. RED, GREEN, and refactor steps within that round share the same iteration. Cap calls per step and total budget. Retry +1 iter does not grant extra local checks. Move RED and GREEN execution evidence to CI.
- [ ] When 8 questions are exhausted and blockers remain, pause for the user to revise answers, grant extra rounds per policy, or cancel. Block duplicate question loops when no new information exists. `autoApprovePlan` must never answer on the user's behalf. Never auto-invoke Worker during clarification.
- [ ] Pass the same specVersion to Planner, Worker, Verify, per-part reviewer, summary reviewer, and final approval. Check that specification ACs map into the plan and Verify evidence. If a plan misses required ACs, block before writing. Never treat file lists from the skill as write permissions. Retry keeps the active revision.

| Case | Test | Pass criteria |
|---|---|---|
| 3A | Off, clear Auto, ambiguous Auto, and Always | Follows the right fixture branch; does not ask questions already answered in the repo |
| 3B | Three questions, edit an earlier answer, continue answering, and lock | Planner receives only the latest revision; Worker has not run before approval |
| 3C | Max iter 1, multiple Q&A rounds, then Retry +1 iter | Iteration stays 0 during Q&A; Retry increases implementation limit once |
| 3D | Exhausted turns, schema error, cancel, missing AC, auto-approve enabled | Never skips blockers or auto-moves to DONE; never exceeds limits |
| 3E | Two clients submit the same question concurrently | One decision wins; stale request returns 409; only one next AGY call |
| 3F | Three sourced questions and one new decision | One subagent answers three; only one interrupt; all sources persisted |
| 3G | Bug fixture, green-from-start test, missing dependency, editing test after result | CI confirms RED only on the right behavioral failure against base code; never reuses results for a changed test |
| 3H | Max 1 iter with multiple ACs; attempt deleting test then refactoring | Does not deduct iter per phase; blocks unauthorized test deletion; waits for CI before final approval |
| 3I | Attempt repo-wide commands from config, gate, agent, and API | No repo-wide check process is spawned locally |
| 3J | Complex logic, single file, clear error vs unclear error | Only the exact file, max 30 lines, unclear error stops immediately, clear error retries at most once |

**Verification** — CI runs `tests/graph tests/nodes tests/cli tests/server tests/verify` and the shared suite. Save node traces, revisions, mock call counts, and response codes. If orchestration fails, preserve checkpoints and revert new threads to Off.

## 4. Integrate Task Composer, Action Card, and Canvas

**Deliverable:** a Studio Q&A flow letting users understand why questions are asked, edit decisions, and trace specifications to plans.

- [ ] The handoff Action Card displays files, summary, suggested Git commands, and CI status. On failure, request the minimal log excerpt. While awaiting CI, do not re-run tests or consume iterations.
- [ ] Update `web/src/types.ts`, `api.ts`, and `App.tsx` per the Phase 3 contract. Task Composer lets users choose Off, Auto, or Always before creating a task. Show the persisted mode while running, distinguishing mock from real skill.
- [ ] In `StudioPanel`, keep the Action Card pinned while waiting. Show “Question 2/8”, rationale, sources, recommended option, and free-text input. Support submit, review, revise, and cancel. Never auto-submit an option. Disable submit when empty or processing. Shift the composer's primary action to the pending question.
- [ ] Show history in the expandable right panel. Before editing, clearly indicate which downstream questions may need to be re-answered. After editing, mark stale decisions invalidated. Scope drafts by thread, revision, and questionId. Never leak drafts between tasks.
- [ ] Update `WorkflowCanvas`, `WorkflowNodes`, `RunsAndChecksViews`, and `styles/lunation.css`. Auto-focus the currently asking node when opening the panel. Preserve pan and zoom. Show spec version and link each AC to plan steps, check results, or missing status.
- [ ] On SSE reconnect or API 409, load the latest snapshot and keep the unsent draft separately for user review. Do not auto-resubmit. Ensure Tab order, screen-reader labels, error messages, and focus after advancing questions. Render AGY content as safe text.

| Case | Test | Pass criteria |
|---|---|---|
| 4A | Clear, ambiguous, and free-text-only Dry-runs | Correct mode, question count, and status; no option implicitly confirmed |
| 4B | Edit question 1 after question 3 and view plan | Warning shown before edit; only active decisions appear in the new spec |
| 4C | Two tabs, double-click, dropped SSE, switch tasks and return | Answer accepted once; stale tab updates cleanly; no cross-task draft leaks |
| 4D | Chrome 1366×768 and 1920×1080, keyboard, long questions | Submit stays reachable, no occluded content, related node stays visible |
| 4E | Missing skill, exhausted turns, cancel, and HTML-containing output | Shows proper guidance; does not execute HTML; does not accidentally start Worker |
| 4F | Inspect auto-answered history, edit decision, view RED and GREEN | Clearly shows source, author, and per-AC evidence; only human-needed questions trigger Action Card |
| 4G | Handoff and red CI without logs | Shows files, summary, Git commands; does not auto-push or fix without logs |

**Verification** — Add `scripts/studio-clarification.ts` to `scripts/studio-browser.ts`. CI builds the UI and runs Studio in Chrome plus the shared suite. Save screenshots per state, sanitized browser traces, and 409 responses. On rollback, keep UI compatible for paused runs or provide a CLI answer path before downgrading.

## 5. SQLite Recovery, Queue, Budget, and Epics

**Deliverable:** a Q&A session that survives restarts, enforces cost limits, and preserves all pre-write safety checks.

- [ ] Review `src/persistence/runStore.ts`, checkpointer, and `src/server/recovery.ts`. Use checkpoint as the execution source of truth and snapshots for UI. Store graph version, revision, and processing ID. Persist checkpoint durably before reporting waiting or acknowledging an answer. On startup, rebuild snapshots if out of sync. Test upgrading on a copy of an old DB; preserve the read path for old runs.
- [ ] Record each model request before sending and persist the result by ID. On crash after send but before saving the result, mark as uncertain, block auto-resend, and allow reconciliation or explicit retry confirmation within budget. Do not promise exactly-once billing if the CLI lacks reconciliation. Reuse a conversation only if workspace and revision still match.
- [ ] Re-compare HEAD, context, project rules, skill version, and scope before Resume. When relevant changes occur, re-check affected decisions. After Worker has written files, keep fresh-diff review, require re-confirmation if the diff changed, and block edits outside allowedFiles. Enforce in both `projectRules.ts` and `integration.ts` per existing responsibilities.
- [ ] In `src/server/runQueue.ts`, keep a waiting task's slot for that workspace. Other workspaces continue within concurrency limits. Keep pause rules on failure or stop. Resume queue never auto-answers questions.
- [ ] Route `POST /api/epics/plan` in `src/server.ts` and `src/server/epic.ts` through the same clarification step using a durably stored Epic draft ID. Keep Off response compatibility, add waiting status, and update client `postEpic` for the new mode. Lock the parent spec and approve breakdown before enqueuing child tasks. Children inherit version and relevant ACs and only ask child-specific questions. Editing the parent must block unstarted old breakdowns and require re-approval of affected parts.
- [ ] Persist local check counts per task and file, SHA, job ID, and CI status with the checkpoint. Re-verify on Resume and before integration. Never let child-task results substitute for CI on the integrated Epic.
- [ ] Persist phase, test hash, baseline, and answer origin with the checkpoint. Use the existing Meter for every call including subagent, TDD steps, classification, JSON-repair retries, and Epic planning. Check task and total Epic budgets before sending so two child tasks cannot spend the same remaining budget. In `src/observability/metrics.ts` and logger, separate question count, model calls, iterations, human wait time, and machine time. Keep missing costs as null. Scrub secrets from logs, exports, and traces. Separately identify data stored by the CLI outside SQLite.

| Case | Test | Pass criteria |
|---|---|---|
| 5A | Restart while waiting, right after saving answer, right after receiving result, and with stale snapshot | Restores right revision, never loses acknowledged decisions, never re-calls saved results |
| 5B | Kill process between sending to AGY and writing result | Marks call uncertain; never auto-resends or reports cost as 0 |
| 5C | Upgrade old DB, change rules or HEAD, edit file after diff view, out-of-scope edit | Old runs stay Off; affected parts re-checked; stale diff rejected; scope violation blocked |
| 5D | A1 waiting, A2 queued, B1 different workspace, then A1 fails | B1 can run; A2 waits until valid Resume queue; A1 never auto-approved |
| 5E | Parent Epic asks, restarts, approves, runs two children, then parent spec is edited | No duplicate children; ACs and version preserved; unapproved old breakdown blocked |
| 5F | One turn left, two children call concurrently, parse error and retry | Grants at most one call; never exceeds cap; total sends match mock counter |
| 5G | Plant secret marker in answer; inspect logs and exports | Marker never appears in logs, traces, exports, or other threads |
| 5H | Restart after auto-answer or while awaiting CI; edit test while paused | No duplicate calls; sources and hash re-checked; old RED not reused for changed test |
| 5I | Retry and restart after retry; receive stale CI | No third run spawned; mismatched SHA rejected |

**Verification** — CI runs `tests/server tests/graph tests/observability tests/verify` and the shared suite. Use temporary on-disk SQLite and real process restarts with mock adapters. Extend Studio recovery, budget, rules, and epic scripts. Save reconciliation tables of checkpoints, snapshots, call IDs, and before/after budgets. On rollback, stop creating new clarification runs and keep the DB with a runtime capable of reading existing threads.

## 6. Chrome Testing, Plan Quality Measurement, and Rollout

**Deliverable:** a decision on whether evidence supports enabling Auto for a pilot workspace or whether questioning needs adjustment.

- [ ] On CI, rerun from both a clean DB and an upgraded DB in Chrome. Test single tasks and Epics from creation to final approval. Record blocked branches too. Run Dry-run first to verify flow, then use real AGY within approved scope and budget.
- [ ] Prepare 12 proposed tasks in advance: 4 clear, 4 ambiguous, and 4 high-impact tasks such as permission changes or data migrations. Each task includes a repo at a pinned commit, initial prompt, required decisions, gold answers, ACs, and scope limits. Keep the answer key outside model context.
- [ ] Compare the same task on Off, Auto, and Always in isolated sessions with rotated order, identical model, effort, initial context, and cost cap. That totals 36 planning runs if all execute; each run may invoke models multiple times. Supply gold answers only when a question matching that issue is escalated to the user. The subagent sees only allowed sources, never the hidden key. Measure clarification cost separately. Do not run a real Worker just to score plans.
- [ ] Hide mode labels while scoring. Grade each AC against the independent answer key; count pass only when the plan specifies both correct behavior and verification method. Compute per-task pass rate, then average per group. Failed or unproduced plans score 0; report intentional safe stops separately. Count missed blockers, redundant questions, answers contradicting the key, machine time, wait time, and per-task cost.
- [ ] Lock thresholds before running live probes. The thresholds below are pilot proposals. If Off is already near the ceiling, report actual deltas and review the study design before running again. Do not lower thresholds after seeing results to declare a pass.

| Case | Test | Pass criteria |
|---|---|---|
| 6A | Chrome from task creation, Q&A, edit, approve, Verify, final approval | Reaches DONE; ACs trace to sources and evidence; no blocking UI errors |
| 6B | Max 1 iter, Retry +1 iter, queue, restart, stale diff, out-of-scope, Epic | All regressions pass; Worker never runs while required decisions are missing |
| 6C | 4 clear tasks | Auto asks zero redundant questions on all 4; average AC coverage does not drop vs Off |
| 6D | 8 ambiguous or high-impact tasks | Auto achieves at least 90% average AC coverage and improves by at least 10 percentage points over Off on the combined group |
| 6E | Audit decisions, permissions, and cost | Auto and Always miss no required blockers, grant no extra permissions, exceed no limits, and leave no unreconciled calls |
| 6F | Disable feature while runs are paused, then re-enable | New runs use Off while disabled; existing runs resume at the right version with no lost history or auto-resend |
| 6G | Score auto-answers against hidden key and measure escalations | Never auto-locks a wrong required decision; report correct, wrong, escalated counts and cost separately |
| 6H | Chrome with a sample repo containing a real bug, real verifier tests, and mock Worker | CI records expected RED log, GREEN on same test, and passing Verify within Max 1 iter |
| 6I | CI not yet run, failed without log, failed with assertion, green fix | Waits in the right state; only fixes with evidence; enables final approval only when new CI passes |

**Verification** — CI runs the shared suite, all relevant 1A–5I cases, and the real comparison table. Save per-task reports with paired deltas, median question count, time and cost, and failures with causes. A small sample only informs a pilot decision. Mocks do not prove AGY quality. Without real data, mark unaccepted and keep Off.

### Rollout and Rollback

Once all six phases pass, enable Auto for one pilot workspace. Monitor missed blockers, plan revisions, redundant questions, recovery errors, and cost. If any out-of-scope write, lost answer, unintended duplicate call, or budget overrun occurs, stop issuing affected new turns, preserve checkpoints for reconciliation, and switch new runs back to Off. Expand only after issues are reproduced, fixed, and re-tested.

### Sign-off Template Used After Each Phase

| Field | What to record |
|---|---|
| Checkpoint | Phase, date, commit, runtime, CLI and skill versions, mock or real mode |
| Results | Each case ID, expected, actual, pass or fail, sanitized evidence path |
| Regression | SHA, CI job link, local exceptions and retry count, commands run, totals passed/failed/skipped, and delta vs prior baseline |
| Cost | Question count, model calls, retries, iterations, known cost, and unreconciled calls |
| Decision | Pass and advance or stop at current phase, rationale, fixes needed, re-run results |
