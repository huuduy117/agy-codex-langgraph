# Stage 2 Report · 30/12/2026

Reconciled with `tests/state/clarification.test.ts`, the shared test suite, and Studio Chrome. No local tests were run. No additional live AGY calls were made. This change does not yet enable interviews on the workflow.

| Case | Evidence to reconcile |
|---|---|
| 2A | Parse the three branches ask, ready, and blocked, and recover pending questions via MemorySaver |
| 2B | Reject duplicate IDs, nonexistent choices, oversized payloads, stale revisions, criteria with unclear sources, blockers, and conflicts |
| 2C | Edit the first answer after three questions, preserve the old specification and history, and create a new version |
| 2D | Legacy runs without interview use null and do not trigger question turns. Verified legacy adapters and dry-run |
| 2E | Match key-value answers against granted sources. Mismatched revision, conflicts, or missing facts require the user. Identity is determined by the server |
| 2F | CI value defaults to null; passing is not inferred from missing data |

At most one JSON repair retry is allowed. Tests use a fake runner returning a schema error first and a valid result next, requiring Meter to record both turns. Real project questions and answers are excluded from fixtures.

[Initial CI](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52787389620) passed 142/143 tests. Case 2E placed two conflicting sources in a test meant to have only one valid source. The validator rejected it as designed. Kept the code unchanged, fixed the fixture, and added assertions for both cases. [CI after fix](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52787652963) passed 5/5 jobs on 71fb7c8, 143/143 tests, 23 test files, and Chrome passed. Passed 2A–2F and proceed to Stage 3.
