# Stage 3 Report · 30/12/2026

[First CI run](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52789265737) reported a regression in the fixture testing integration candidates via CLI. Separated the simulated test suite from the default execution path. The real CLI waits for CI confirmation and does not use mock configuration to bypass this gate.

| Case | Reconciliation |
|---|---|
| 3A | Off goes straight through, Auto only skips low-risk tasks with clear criteria, Always interviews. Verified CLI and env configuration. |
| 3B | Edit the first decision, re-ask downstream questions, and pass only the effective revision into the Planner prompt. |
| 3C | Asking does not consume an iter; both Codex steps share one iter. Preserved the Retry +1 iter regression. |
| 3D | Duplicate questions, exhausted turns, invalid schema, or cancellation do not auto-implement. Mandatory ACs are merged into the plan and checked before writing. |
| 3E | REST accepts one of two concurrent requests, returns 409 for stale versions, and 400 for spoofed payloads. |
| 3F | Three sourced events through the same reader role; one question lacking evidence is handed to the user. History is resent structurally. |
| 3G | Temporary repo on CI proves the expected assertion failure, then turns green with the same test file. Blocks infrastructure errors and mismatched evidence hashes. |
| 3H | Checks test-writing step output, catches changes outside tests or test edits during the code step. Waits for CI evidence bound to the exact Git tree and parent before DONE. |
| 3I | Checks scope via Git; does not execute commands in Verify configuration or gates on the production path. Restricts worker shell tools. |
| 3J | Checks only one changed file on explicit request, fixed runner, max 30 lines, one explained retry. Records the attempt before launching. |

CI evidence for the target task is confirmed by the user with URL and SHA. The server validates the Git tree and parent, and does not yet automatically verify job status with the provider. Tests running on GitHub use fake adapters and temporary repos; no additional live AGY/Codex calls were made. No local tests were run.

[Second CI run](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52789680126) passed 153/154 tests; the CLI fixture checking manual revision evidence still needed its own test suite. Provided a dedicated fixture and kept all assertions unchanged. [CI 33d81de](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52789902772) passed 5/5 jobs, 154/154 tests, and Studio Chrome. Passed 3A–3J; proceed to Stage 4.
