# UI Design: Lunation-Inspired Workflow Studio for AGY + Codex (LangGraph.js)

- **Date:** 2026-12-28
- **UI reference:** Lunation · Node editor (`#19191C` matte charcoal + 45° hatched canvas + `#DC7D56` warm terracotta accent + 4-zone IDE shell)
- **Architecture:** Option A — Local Node HTTP/SSE Bridge (`src/server.ts`, pure `node:http`, bound to `127.0.0.1`) + standalone React 19 / TypeScript / Vite / `@xyflow/react` / `lucide-react` frontend in `web/`

---

## 1. Visual Direction (Unslop + Lunation Principles)
- **Product:** Visual studio for orchestrating the AGY + Codex LangGraph.js workflow, letting software engineers track plans, `allowedFiles` scope, real diffs, and HITL `interrupt()` approvals.
- **Character:** `calm, exact, tactile`
- **World:** Night-shift drafting table — matte charcoal base (`#19191C`), ultra-fine 45° diagonal hatch (`#19191C`/`#202024`, 11px pitch) exclusively for the canvas region, flat right panel (`#161618`), `1px solid #2A2A2E` hairlines, a single warm terracotta accent (`#DC7D56`), and inverted black-and-white pills (`#EBEBEF`/`#171719`).
- **Moments:**
  1. Node graph canvas following Lunation's minimal grammar: D-shaped Trigger (`Task Trigger`), horizontal Agent cards (`AGY Planner`, `Codex Worker`, `AGY Reviewer`) connected by vertical dashed lines down to circular lavender sub-nodes (`AGY CLI/Mock`, `Codex CLI/Mock`), rounded square tiles (`Human Plan Gate`, `Verify Node`, `Human Escalation`, `Done`, `Failed`), ochre sticky note (`Guardrails`), smooth Bézier edges (highlighted coral along traversed branches), and floating capsule `Working... | Stop` / `Paused at interrupt`.
  2. Right-docked `Workflow Studio` panel featuring the `Run | Inspect` toggle, `#2E2E32` prompt card, live checklist trace, inline HITL approval cards (`human_plan_gate` & `human_escalation`) pre-validated with Zod, and a new-run composer.
- **Signature:** Two-edge grammar (solid Bézier for data flow + vertical dashed line from Agent to Model/CLI sub-node) + D-shaped trigger + coral status dot.

---

## 2. Backend Bridge (`src/server.ts`)
- **Local-only security:** Always bind `127.0.0.1` (default port `4317`, configurable via `UI_API_PORT`), CORS limited to local origins (`http://127.0.0.1:5173`, `http://localhost:5173`), body limit `512 KB`.
- **Endpoints:**
  - `GET /api/health` — default environment metadata (`repoPath`, `maxIterations`, `verifyCommands`, `agyMode`, `codexMode`).
  - `GET /api/runs` — list of in-memory runs (newest first).
  - `POST /api/runs` — start a new `threadId` on `createWorkflowGraph()` (supports both `dryRun: true` with 3 scenarios `approve | revise | escalate` and `dryRun: false` wired to real CLIs + `DeterministicVerifier`), plus optional `stepDelayMs` for dry-run demos.
  - `GET /api/runs/:threadId` — full snapshot (`runStatus`, `activeNode`, `visitedNodes`, `visitedEdges`, `state`, `pendingInterrupt`, `logs`).
  - `GET /api/runs/:threadId/events` — SSE stream (`snapshot`, `step`, `interrupt`, `complete`, `error`, 20s heartbeat).
  - `POST /api/runs/:threadId/resume` — pre-validate with `PlanGateResumeSchema` or `EscalationResumeSchema` **before** calling `graph.invoke(new Command({ resume }))` (returns `400` with Zod errors on invalid payloads so the `MemorySaver` session is never corrupted).
  - `POST /api/runs/:threadId/stop` — trigger `AbortController.abort()` propagated down to `SubprocessRunner` (`taskkill /T /F` on Windows) and transition the run to `stopped`.
  - `DELETE /api/runs/:threadId/logs` — clear execution logs (wired to the `Clear execution` button in the bottom Logs bar).
  - Serve static `web/dist` when built for production.

---

## 3. Frontend 4-Zone Shell (`web/`)
1. **Left Icon Rail (48px, `#18181A`):** New run, Runs list, Editor canvas, Checks/Diff, Guardrails info, Settings. Displays a small coral dot on the icon when a run is paused awaiting HITL approval.
2. **Top Navbar (54px, `#18181A`):** Breadcrumb `Workspace / agy-codex-langgraph`, tag pills (`dry-run`/`cli`, `workspace-write`, `max N`), `Mode` toggle button, coral `Run flow` button, split pill `Iter | X/Y` (`tabular-nums`).
3. **Center Workspace:**
   - Floating capsule `Editor | Runs | Checks` (`#202024`, active `#343438`).
   - `Editor`: `@xyflow/react` on the 45° hatched background, 6 main nodes + 3 adapter sub-nodes + 2 terminal nodes + `Guardrails` sticky note, floating capsule `Working... | Stop` or `Awaiting approval`, 4 bottom-left buttons (`Fit`, `+`, `-`, `Reset`).
   - `Runs`: run history table & per-super-step timeline (`node`, `iteration`, `durationMs`, `status`, `decision`, `routeTo`).
   - `Checks`: `allowedFiles`, `outOfScopeFiles` warning, colorized `+`/`-` diff viewer for `state.diff` scoped to `changedFiles`, and `rawErrorTail` panel.
   - Bottom collapsible `Logs` bar (36px collapsed, expands into a structured log drawer with `Clear execution`, `Pin`, `Expand`).
4. **Right Docked Panel (`Workflow Studio`, ~34%, flat `#161618`):**
   - Header: coral sparkle + `Workflow Studio` + `LangGraph` badge, `Run | Inspect` toggle (white pill `#EBEBEF` / `#171719`), panel collapse button.
   - `Run`: `#2E2E32` prompt bubble, `Execution trace ⌄` checklist, inline HITL card when `pendingInterrupt !== null`, bottom composer (`#222225`) with quick options (`Dry-run` / `Real CLI`, `scenario`, `autoApprovePlan`, `maxIterations`, `repoPath`) + coral send button `↑`.
   - `Inspect`: displays details for the currently selected canvas node (role description, status, State/Zod data, diff, or issues).
