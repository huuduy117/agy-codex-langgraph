# Thiết kế UI: Lunation-Inspired Workflow Studio cho AGY + Codex (LangGraph.js)

- **Ngày:** 2026-12-28
- **Tham chiếu giao diện:** Lunation · Node editor (`#19191C` matte charcoal + 45° hatched canvas + `#DC7D56` warm terracotta accent + 4-zone IDE shell)
- **Kiến trúc:** Phương án A — Local Node HTTP/SSE Bridge (`src/server.ts`, `node:http` thuần, bind `127.0.0.1`) + Frontend React 19 / TypeScript / Vite / `@xyflow/react` / `lucide-react` tách độc lập trong `web/`

---

## 1. Visual Direction (theo nguyên tắc Unslop + Lunation)
- **Product:** Studio trực quan hóa và điều phối luồng AGY + Codex trên LangGraph.js cho kỹ sư phần mềm theo dõi plan, phạm vi `allowedFiles`, diff thực tế và duyệt HITL `interrupt()`.
- **Character:** `calm, exact, tactile`
- **World:** Bàn vẽ kỹ thuật ca đêm — nền charcoal matte (`#19191C`), sọc chéo 45° siêu mảnh (`#19191C`/`#202024`, pitch 11px) riêng cho vùng canvas, panel phải phẳng (`#161618`), hairline `1px solid #2A2A2E`, một màu nhấn terracotta ấm (`#DC7D56`) và pill đảo màu trắng-đen (`#EBEBEF`/`#171719`).
- **Moments:**
  1. Canvas đồ thị node theo đúng ngữ pháp tối giản của Lunation: D-shaped Trigger (`Task Trigger`), thẻ Agent ngang (`AGY Planner`, `Codex Worker`, `AGY Reviewer`) nối nét đứt dọc xuống sub-node tròn màu oải hương (`AGY CLI/Mock`, `Codex CLI/Mock`), tile vuông bo góc (`Human Plan Gate`, `Verify Node`, `Human Escalation`, `Done`, `Failed`), ghi chú ochre (`Guardrails`), đường cong Bézier mượt (sáng coral trên nhánh đã đi qua) và capsule nổi `Working... | Stop` / `Paused at interrupt`.
  2. Panel phải `Workflow Studio` gồm toggle `Run | Inspect`, thẻ prompt `#2E2E32`, live checklist trace, thẻ duyệt HITL inline (`human_plan_gate` & `human_escalation`) pre-validate bằng Zod, và composer chạy task mới.
- **Signature:** Ngữ pháp 2 loại cạnh (Bézier liền nét cho luồng dữ liệu + nét đứt dọc từ Agent xuống Model/CLI sub-node) + D-shaped trigger + chấm trạng thái coral.

---

## 2. Backend Bridge (`src/server.ts`)
- **Bảo mật local-only:** Luôn bind `127.0.0.1` (mặc định port `4317`, cấu hình qua `UI_API_PORT`), CORS chỉ cho phép origin local (`http://127.0.0.1:5173`, `http://localhost:5173`), body limit `512 KB`.
- **Endpoints:**
  - `GET /api/health` — thông tin môi trường mặc định (`repoPath`, `maxIterations`, `verifyCommands`, `agyMode`, `codexMode`).
  - `GET /api/runs` — danh sách các phiên chạy trong bộ nhớ (mới nhất trước).
  - `POST /api/runs` — khởi chạy một `threadId` mới trên `createWorkflowGraph()` (hỗ trợ cả `dryRun: true` với 3 kịch bản `approve | revise | escalate` và `dryRun: false` nối CLI thật + `DeterministicVerifier`), hỗ trợ `stepDelayMs` tùy chọn khi demo dry-run.
  - `GET /api/runs/:threadId` — snapshot đầy đủ (`runStatus`, `activeNode`, `visitedNodes`, `visitedEdges`, `state`, `pendingInterrupt`, `logs`).
  - `GET /api/runs/:threadId/events` — SSE stream (`snapshot`, `step`, `interrupt`, `complete`, `error`, heartbeat 20s).
  - `POST /api/runs/:threadId/resume` — pre-validate bằng `PlanGateResumeSchema` hoặc `EscalationResumeSchema` **trước** khi gọi `graph.invoke(new Command({ resume }))` (trả `400` kèm lỗi Zod nếu sai để không làm hỏng phiên `MemorySaver`).
  - `POST /api/runs/:threadId/stop` — kích hoạt `AbortController.abort()` truyền xuyên xuống `SubprocessRunner` (`taskkill /T /F` trên Windows) và chuyển phiên sang `stopped`.
  - `DELETE /api/runs/:threadId/logs` — xóa log thực thi (nối nút `Clear execution` ở thanh Logs đáy).
  - Serve static `web/dist` khi đã build production.

---

## 3. Frontend 4-Zone Shell (`web/`)
1. **Left Icon Rail (48px, `#18181A`):** New run, Runs list, Editor canvas, Checks/Diff, Guardrails info, Settings. Có chấm coral nhỏ trên icon khi phiên đang dừng chờ HITL.
2. **Top Navbar (54px, `#18181A`):** Breadcrumb `Workspace / agy-codex-langgraph`, tag pills (`dry-run`/`cli`, `workspace-write`, `max N`), nút `Mode` toggle, nút coral `Run flow`, split pill `Iter | X/Y` (`tabular-nums`).
3. **Center Workspace:**
   - Floating capsule `Editor | Runs | Checks` (`#202024`, active `#343438`).
   - `Editor`: `@xyflow/react` trên nền sọc chéo 45°, 6 node chính + 3 sub-node adapter + 2 terminal node + sticky note `Guardrails`, capsule nổi `Working... | Stop` hoặc `Awaiting approval`, 4 nút góc dưới trái (`Fit`, `+`, `-`, `Reset`).
   - `Runs`: bảng lịch sử phiên & timeline từng super-step (`node`, `iteration`, `durationMs`, `status`, `decision`, `routeTo`).
   - `Checks`: `allowedFiles`, cảnh báo `outOfScopeFiles`, diff viewer tô màu `+`/`-` cho `state.diff` đã giới hạn theo `changedFiles`, và khung `rawErrorTail`.
   - Bottom collapsible `Logs` bar (36px khi gập, mở rộng thành drawer log structured có `Clear execution`, `Pin`, `Expand`).
4. **Right Docked Panel (`Workflow Studio`, ~34%, flat `#161618`):**
   - Header: coral sparkle + `Workflow Studio` + `LangGraph` badge, toggle `Run | Inspect` (pill trắng `#EBEBEF` / `#171719`), nút thu gọn panel.
   - `Run`: prompt bubble `#2E2E32`, `Execution trace ⌄` checklist, thẻ HITL inline khi `pendingInterrupt !== null`, composer đáy (`#222225`) có tùy chọn nhanh (`Dry-run` / `Real CLI`, `scenario`, `autoApprovePlan`, `maxIterations`, `repoPath`) + nút gửi coral `↑`.
   - `Inspect`: hiển thị chi tiết node đang chọn trên canvas (mô tả vai trò, trạng thái, dữ liệu State/Zod, diff hoặc issues).
