# Stage 1 Report · 30/12/2026

**Passed 1A–1F after independent reconciliation.** CI ad79778 passed 5/5 jobs. Proceed to Stage 2. Do not rerun AGY.

## Baseline & Reference

- Repo `huuduy117/agy-codex-langgraph`, branch `main`, initial baseline `6d1576c`. Dev machine runs Node 26.14.0, Git 2.56.1.windows.1. CI runs Node 22.
- [Verification 400f099](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52676667471) passed 5 jobs after rerunning the lint job that hit ECONNRESET. Fixed errors from prior logs regarding Linux paths, repo-dependent checkpoint fixtures, React Flow IDs, form labels, hooks, parameter types, formatting package, and probe error handling.
- [Live probe on 400f099](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52676684775/job/163020601820) ended red with `unconfirmed_skill` after all 9 AGY processes exited 0. The historical GitHub conclusion is unchanged. NDJSON output only contained init, step_update, and result. Independent CLI evidence is the printmode.go line from the runner log, matched via the first 16 characters of the SHA-256 of cascade_id against conversation_id for each turn. Model self-reporting is not used.
- [CI reconciliation on ad79778](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52786692650) uses the filtered `tests/adapters/grill-job.txt` and `tests/adapters/grill-print-mode.json`. Directly checked all 9 records from the live run. No prompts were replayed. The `--log-file` logging branch for future probes has not been run live yet.
- Used 9/9 turns, built-in AGY 1.6.5, default model and effort. No cost data available. No local tests, lint, compiler, build, or Chrome were run. The temporary Windows runner has unregistered itself.

## Reconciliation

| Case | Evidence |
|---|---|
| 1A | 7 turns expanded the system-source `grill-me` skill. 3 pairs: direct, stream-json, and stream-json with schema. Each follow-up question differs from the previous one and correctly records the meaning of choice A. Turn 9 resumes the session from turn 7 correctly. |
| 1B | CI fixtures verify timeout, cancellation, missing command, rejection, and invalid output. On error, execution stops and workspace changes are checked. |
| 1C | 2 temporary repos, distinct markers, data containing /other. Only one system command was expanded per question turn. HEAD, index, tracked, and untracked files were checked after each call with no workspace_changed or cross_workspace. |
| 1D | CI verifies the disabled flag on Planner, Reviewer, and reader sessions. Only the interview session passes the fixed command. |
| 1E | Two reader turns with slash commands disabled; each turn reads the correct marker and file, does not speculate about retention, and returns needs_user. |
| 1F | 5 jobs on push, also configured for pull_request. The PR trigger has not been run separately. |

## Protocol

Use stream-json with schema and resend structured history so it does not depend on the latest session. Can recover using an ID bound to the exact thread and repo. Do not use `--continue`. Only recognize system expansion events sourced from the CLI. The `unconfirmed_skill` error occurs only after the data, isolation, and session-resume checks in `matrix`. Independent reconciliation covered the missing evidence.
