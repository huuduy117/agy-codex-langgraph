# Stage 5 Report · SQLite, Budget, and Epic

Applies to Studio, with a single coordinator holding the SQLite lock. Tests use temporary Git and SQLite databases with mock adapters. The user's DB is never opened. [Initial run](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52799600911) passed 156 tests and Chrome. [Extended run](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52800043792) added two SQLite cases.

| Case | Before | After and verification condition |
|---|---|---|
| 5A | Snapshot lost state and pending question. Planner saved result, but graph step failed before checkpoint. | Restore exact ID and revision from checkpoint. Key result by thread, step namespace, and request hash. Total Planner sends across two DB opens equals 1. |
| 5B | Process stopped inside Planner adapter after recording attempt ID. | After restart: still 1 call, 1 incomplete, cost null. Missing ID confirmation returns 409. After confirmation: 2 calls with distinct IDs. Stopped worker also requires diff review. |
| 5C | DB copy missing results table and run missing version. Changed HEAD, rules, modified file after preview, and out-of-scope edits. | Legacy runs stay Off even when the new default is Always. Block stale sources, stale diffs, or out-of-scope changes. After fixing scope, diff must be reviewed again. |
| 5D | A1 waiting, A2 same workspace, B1 different workspace. | B1 completes; A2 stays waiting after restart and when A1 fails. Of two Resume queue requests, only one is accepted. |
| 5E | Parent Epic waits then restarts. | Preserve question ID; approve decomposition before creating children. Resubmission does not create duplicates. Children receive assigned revision and ACs. Changing the parent archives the old version, cancels unstarted work, and requires re-approval of the new version. Does not automatically revert integrated commits. |
| 5F | Two children request the last turn concurrently, plus a schema-error retry. | Grants 1/1. Separate schema-error case counts 2/2. Group quota covers parent, children, and replacements. Does not infer cost when data is missing. |
| 5G | Answers tagged with a marker. | Marker does not appear in step logs or usage reports. Rejects interviews when external tracing env vars are enabled. |
| 5H | SQLite waiting for CI; test file is modified. | Preserve version and hash across restart. Block stale evidence and do not spawn a new Worker turn. |
| 5I | Second run of the file is already recorded. | Reopening DB still blocks a third run. Reject commits with a different tree. Epic CI requires a dedicated job URL and the integration SHA. |

## Operational Limitations

Detailed snapshots, checkpoints, and result tables may contain private content. Use Studio only on trusted machines. Restrict read permissions on the DB and backups. Reporting APIs export metrics only. AGY and Codex may retain session history and logs in their own profiles, outside SQLite cleanup scope. System skill fingerprinting relies on CLI installation, file size, and mtime, and cannot detect provider-side changes that keep the binary identical. Unreconciled costs remain null. Operators must verify job URLs, results, and SHAs before confirming. Exactly-once billing is not guaranteed.

To roll back, set the default to Off for new runs, back up the DB with the server stopped, and keep a runtime capable of reading graph v2 for paused sessions.

Fixed two Chrome errors where restart reused a closed connection and concurrent approval of the same version returned 409. Passed 5A–5I per [CI ab5611b](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52801002224), 5/5 jobs, 159 tests, and Chrome. Proceed to Stage 6.
