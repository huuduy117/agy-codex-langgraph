# Stage 4 Report · 30/12/2026

Chrome in GitHub Actions uses simulated data and a temporary DB. The first run hit a timeout when submitting a task immediately after cancelling an interview. Verified the queue paused as designed and added a Resume queue step. Screenshots of long questions showed the answer input should be moved outside the scroll area.

| Case | Evidence |
|---|---|
| 4A | Select Auto and Always. Do not implicitly submit recommended choices. Free-text input and Ctrl+Enter. |
| 4B | After question 3, reopen question 1, show invalidation warning before confirmation, and create a new specification. |
| 4C | Preserve drafts across task switches and 409 responses. Two tabs updating concurrently and double-submit do not duplicate decisions. |
| 4D | Viewports 1366×768 and 1920×1080, expanded and collapsed; canvas still shows Planner and the submit button remains accessible. |
| 4E | Missing skill, question limit, cancellation, and HTML strings are rendered as plain text. |
| 4F | Subagent sources and version history; RED/GREEN data is displayed when evidence exists. |
| 4G | Synthetic handoff snapshot for Chrome, URL and SHA; report-failure button is disabled without logs and only enabled once file, line, and confirmation are provided. No push from UI. |

CI screenshots are stored in the studio-clarification artifact for 7 days. The browser HTTP 409 test uses a mocked response; the API test uses two real requests. No additional model calls were made.

Passed 4A–4G on [CI 9f6d30b](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52791264613), 5/5 jobs. Received all three screenshots (question, specification, handoff) and verified input placement after a 409 error. Proceed to Stage 5.
