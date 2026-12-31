# Contributing to Flow Studio

Flow Studio coordinates a planner, a coding worker, Git scope checks and a reviewer. A human can clarify requirements, approve a plan, inspect changes and confirm CI results. The [Vietnamese guide](README.md) covers operation. [AGENTS.md](AGENTS.md) maps source files to tests and lists the invariants to preserve.

## First run without model credentials

Use Git, Node.js 22 or later and npm. With repository access, start from a fresh checkout.

```sh
git clone https://github.com/huuduy117/agy-codex-langgraph.git
cd agy-codex-langgraph
npm ci
npm ci --prefix web
npm run ui
```

Open [Studio](http://127.0.0.1:5173/). The UI proxies requests to [API health](http://127.0.0.1:4380/api/health). For a CLI-only demo, skip the web install and UI server and use this command from the repository root.

```sh
npm run dry-run -- --clarification off --auto-approve --dry-run-scenario approve --task "Document the queue"
```

In Studio, select **New task**, **Dry-run (Mock)**, **Scenario: approve**, **Clarify · Auto** and leave **Auto-approve plan** unchecked. Compare two prompts in separate runs.

1. Enter `Improve the Dry-run guide in README.md.` and add a second line starting with `AC: Show how to start a simulated workflow and recognize DONE.` Expect plan review directly.
2. Repeat with just the first line. Expect a question before plan review. Answer it and check that the answer appears in the acceptance criteria.

Approve each simulated plan to finish it before starting the next. Expect DONE in one iteration. The mock plan uses example files. It does not implement the requested feature. Real CLI can change files and spend model quota. Keep it disabled for this walkthrough.

If the UI cannot reach the API, check both terminal URLs. Set `UI_API_PORT` in the shell before starting both processes if changing ports. Only one Studio process may own a database. Use a separate `STUDIO_DB_PATH` outside the checkout for experiments.

## Propose a change

- Search existing [issues](https://github.com/huuduy117/agy-codex-langgraph/issues) first. For bugs include the commit, OS, Node version, mode, minimal reproduction, expected and actual behavior. Use synthetic prompts and sanitized diagnostics. Follow [SECURITY.md](SECURITY.md) for sensitive reports.
- For features, describe who benefits, one observable success case, one failure case and any data compatibility implications. Small documentation corrections can go straight to a PR.
- Start a branch from current `main`, for example `git switch -c fix/queue-resume`. Use a fork if permitted and appropriate. Keep a single purpose per commit, for example `fix(queue): retain paused workspace after restart`. Include the regression case with its fix.
- Preserve both npm lockfiles. Update the relevant one only when dependencies change. Update configuration examples and user-facing instructions with behavior changes.

## Evidence for review

Read the staged diff with `git diff --cached`. Push the topic branch to a remote you can write to, for example `git push -u origin HEAD`, then open a PR targeting `main`. Link the issue and describe how a reviewer can observe the result.

[Verification](.github/workflows/ci.yml) runs on pushes and PRs. Check all five jobs on the submitted commit. They cover lint, whitespace, types and builds, the Vitest suite, and Chrome regression. The format job checks whitespace and final newlines. Follow the [local verification limits](AGENTS.md#verification-and-handoff). For CI failures, cite the failed assertion or diagnostic and fix only the cause.

For test-first work, record the intended failing assertion on the base and the passing result with the same test on the candidate when available. A green PR alone does not establish the earlier failure. Label missing evidence as pending. The separately dispatched AGY probe requires an authorized operator, trusted runner and explicit budget. It is outside routine contributor CI.
