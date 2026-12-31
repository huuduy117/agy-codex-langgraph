# Working on Flow Studio

These instructions apply to agents editing this repository. For the operator workflow see [README.md](README.md). For review and CI see [CONTRIBUTING.md](CONTRIBUTING.md).

## Start with the task

- Read the requested behavior, acceptance criteria, affected files and current Git status. Preserve unrelated edits. Trace callers and existing tests before changing a shared contract.
- Identify the smallest observable behavior that would demonstrate the change. Resolve questions from code and explicit requirements first. Ask about unresolved permissions, scope, data loss or conflicting decisions.
- For a behavior change, write the smallest regression case first, then implement it. Use existing mocks, temporary Git repositories and isolated SQLite files. Keep credentials, paid calls and the operator's live DB out of fixtures.

## Where to change behavior

| Change | Follow the path | Regression coverage |
| --- | --- | --- |
| Questions and answers | `src/state/clarification.ts` → `src/nodes/interview.ts` → `src/graph/workflowGraph.ts` | `tests/graph/interview.test.ts` and `scripts/studio-clarification.ts` |
| New setting or CLI option | `src/config/env.ts`, `.env.example`, `src/cli.ts`, `src/server.ts`, UI defaults | `tests/config` and `tests/cli` |
| Model calls | `src/adapters/types.ts`, concrete and mock adapters, factory, `src/observability/metrics.ts` | `tests/adapters` and `tests/observability` |
| Approval or resume | `src/state/schemas.ts`, graph routes, CLI and HTTP handlers, `web/src/types.ts`, `api.ts` and affected cards | `tests/server/server.test.ts` and `scripts/studio-recovery.ts` |
| Queue, Epic or persistence | `src/server/`, `src/persistence/runStore.ts`, `src/server.ts` | `tests/server` and `scripts/studio-epic.ts` |
| Scope, test evidence or integration | `src/verify/`, `src/nodes/offload.ts` and `integration.ts` | `tests/verify`, `tests/graph/offload.test.ts` and `scripts/studio-handoff.ts` |

Keep public exports in `src/index.ts` consistent when changing a public API. Use TypeScript ESM with `.js` suffixes for relative imports in `src`. Follow the existing React conventions under `web/src`.

## Protect the workflow

- Validate external payloads at the boundary. Keep interrupt handlers replay-safe. Persist decisions before acknowledgement, reject stale versions and preserve the read path for old checkpoints.
- Keep Dry-run on mocks. Keep Clarification Off by default. Never silently fall back from a missing skill or launch a live probe to test a fix.
- Reserve model attempts before sending, including schema retries. Preserve unknown usage and cost as unknown. Do not replay a request with uncertain outcome without explicit confirmation.
- Preserve path containment, exact approved files, workspace isolation and review of changed diffs. Never expand scope automatically or treat plan approval as permission to integrate.
- A CI receipt belongs to its commit, base and test hash. Keep Epic verification separate. Never fabricate passing evidence or weaken assertions to obtain GREEN.

## Verification and handoff

Leave lint, formatting, typecheck, build, browser regression and full suites to CI. Never run repository-wide checks locally. For complex logic only, an affected single test file may be run with minimal output, for example `npx vitest run tests/graph/interview.test.ts --silent --reporter=dot`. Stop on the first unclear failure. Allow at most one explained retry for a known cause. Fix CI failures only from a concrete diagnostic.

Read the diff for correctness, types, secrets and unrelated changes. Report changed files, evidence, skipped checks and risks. Suggest commit and push commands unless authorized to execute them. Keep commits atomic and never push unrelated work.
