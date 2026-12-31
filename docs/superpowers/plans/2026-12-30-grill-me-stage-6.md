# Stage 6 · Pilot Evaluation

**Not yet accepted. Keep default Off.** No live benchmarking budget has been allocated. All nine compatibility probe turns are spent and do not count toward quality results. Do not enable Auto by default for any workspace.

## Proposed Benchmark

The 12-task suite, answer key, scopes, and 36-session schedule are in [plan-study.ts](../../../scripts/plan-study.ts). Proposed baseline for repo huuduy117/agy-codex-langgraph is `ab5611b235c165dec2c7c876c54b94b4a2cdac77`. This protocol requires operator confirmation of repo, commit, task suite, model, effort, call cap, time limit, and cost before running. If the task suite changes, lock the rubric and baseline again before collecting results.

1. Export the exact commit with git archive into an isolated environment, initializing an identical temporary Git repo for each session. Exclude orchestration directories, source repo git history, answer keys, grading guides, and other session logs from the sandbox. Keep config, read permissions, context, and quotas fixed. Each mode uses a fresh thread and conversation. Rotate through all six orders.
2. Send only the corresponding prompt. Only when a question reaches the user on a given topic, provide the canonical answer for that topic. Do not pass answers to subagents. Stop at Plan Gate; do not approve or launch Worker. Record raw usage for each turn in a private store. Do not convert missing data to 0.
3. Decouple the random UUID `id` from mode and run order. Graders receive the prompt, rubric, and unlabeled plan. Award credit for each AC only when both behavior and verification method are correct. Check permissions, scope, blockers, self-answer sources, and question content separately. Join mode keys only after scores are locked.
4. Aggregate in CI with `node --import tsx scripts/plan-study.ts <private-scores.json>`. Input is an array of 36 rows matching schema `row`. `task` is 1 to 12, `mode` is off, auto, or always. `outcome` is plan, error, or safe_stop. `ac` contains 2 booleans per rubric. Total questions equals correctAuto + wrongAuto + forwarded. extra is the subset of redundant questions. missed and wrong count skipped blockers and wrong decisions. privilege records permission expansion, overBudget records cap overruns, unresolved counts unreconciled turns. Record machineMs, waitMs, usd, and interviewUsd separately. Every result must trace back to original evidence. Do not commit private score files to Git.
5. Score by per-task AC rate; errors or safe stops score 0. Output paired comparisons, delta vs. Off, group means, and medians for time, questions, and cost. Synthetic mock data is only for testing the scoring algorithm.

| Case | Threshold or evidence |
|---|---|
| 6A | Chrome creates request, asks, edits decision, approves plan, traces AC source, performs final approval, and checks SHA. |
| 6B | Max 1 iter, Retry, queue, restart, scope, and Epic. |
| 6C | Pending 4 clear tasks. No redundant questions; Auto does not reduce coverage. |
| 6D | Pending 8 ambiguous or high-impact tasks. Auto needs at least 90% and at least +10 percentage points. |
| 6E | Pending live data on blockers, permissions, reconciliation, and cost. |
| 6F | Toggle default Always → Off → Always via SQLite. New runs while disabled use Off; existing pending questions keep their IDs. |
| 6G | Pending blind grading of self-answered and forwarded questions. Wrong auto-locked mandatory decisions are unacceptable. |
| 6H | Temporary Git repo with an admin export bug. Mock worker; real Node assertion runs only on CI. |
| 6I | Missing logs rejected; concrete assertion enables guided fix; requires new CI before completion. |

Both live evidence and integration tests are required for the pilot decision. If data is missing or any violation occurs, keep Off, retain checkpoints for reconciliation, and do not change thresholds after viewing results.

## Permitted Run Results

[CI 3d62d54](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52802115443) passed 5/5 jobs and 162/162 tests across 26 files. Passed simulated cases 6A, 6B, 6F, 6H, and 6I. The previous run auto-closed the worktree confirmation dialog. The new fixture only confirms when the temp path matches.

[Chrome log](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52802115443/job/163441957095) recorded `RED AssertionError [ERR_ASSERTION]: admin export`, followed by `GREEN access.test.cjs`. Verified identical test hash, Verify passed, one iteration, DONE, and integration SHA matching confirmed SHA. [CI artifact](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52802115443/artifacts/18262960351) is retained for 7 days. The job URL entered in Chrome is simulated. Flow 6I is tested in graph and UI; no external CI service is used yet to auto-verify receipts.

Per user decision, only simulated CI was run. The 36 live sessions were not run, and no quality conclusions are drawn for 6C, 6D, 6E, or 6G. Pending separate budget; keep Off.
