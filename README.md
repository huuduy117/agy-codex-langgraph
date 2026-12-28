# AGY + Codex Multi-Agent Workflow (LangGraph.js)

Multi-Agent Workflow bằng **TypeScript (strict ESM)** và **LangGraph.js** kết hợp giữa **AGY (Antigravity)** (`agy_planner`, `agy_reviewer`), **Codex** (`codex_worker`) và **Deterministic Verifier** (`verify_node` — không dùng LLM), được điều phối qua một **State trung tâm** có kiểm soát schema bằng Zod v4, hỗ trợ vòng lặp tự sửa lỗi (reflection loop), guardrail `allowedFiles`, checkpointer theo `thread_id` và 2 cổng Human-in-the-Loop dùng `interrupt()`.

---

## Kiến trúc Đồ thị (StateGraph Topology)

```mermaid
flowchart TD
    START([START]) --> agy_planner
    agy_planner --> human_plan_gate
    human_plan_gate -->|approve / edit / autoApprovePlan| codex_worker
    human_plan_gate -->|reject -> FAILED| END([END])
    codex_worker --> verify_node
    verify_node --> agy_reviewer
    agy_reviewer -->|"APPROVE & verifyResult.passed === true -> DONE"| END
    agy_reviewer -->|"REVISE & iteration < maxIterations"| codex_worker
    agy_reviewer -->|"BLOCKED or iteration >= maxIterations"| human_escalation
    human_escalation -->|"continue (+extraIterations, guidance, addAllowedFiles)"| codex_worker
    human_escalation -->|"abort -> FAILED"| END
```

---

## Cấu trúc Thư mục

```text
src/
├── config/env.ts                  # Load & validate biến môi trường bằng Zod
├── state/
│   ├── schemas.ts                 # Zod schemas: Plan (cấm glob/absolute/..), CodexExecution, VerifyResult, Review, Resume payloads
│   └── workflowState.ts           # LangGraph Annotation.Root & custom trim reducer cho history
├── adapters/
│   ├── types.ts                   # Interface AgyAdapter, CodexAdapter, Verifier + v2 API extension hook
│   ├── subprocess.ts              # SubprocessRunner an toàn Windows (shell:false, stdin EOF, npm .cmd shim resolver, taskkill /T /F)
│   ├── tempFiles.ts               # Tạo thư mục tạm theo run-id trong os.tmpdir() & dọn trong finally
│   ├── schemaEnforcer.ts          # toStrictJsonSchema ({ io: "input" }), extractJsonCandidate, runWithSchemaRetry (max 2 retries)
│   ├── agyCliAdapter.ts           # Wrapper cho agy.EXE (--input-format stream-json --output-format stream-json --json-schema ...)
│   ├── codexCliAdapter.ts         # Wrapper cho codex.exe (exec -s workspace-write ...; ép -s read-only khi retry schema)
│   ├── mockAdapters.ts            # MockAgyAdapter, MockCodexAdapter, MockVerifier cho --dry-run & tests
│   └── factory.ts                 # Khởi tạo adapter theo AGY_MODE / CODEX_MODE (cli | mock | api reserved v2)
├── verify/
│   ├── workspaceGuard.ts          # git status --porcelain=v1 -uall -z + SHA-256 baseline + kiểm tra HEAD & allowedFiles
│   └── verifier.ts                # Scoped git diff (chỉ trên changedFiles) + fail-fast verify commands + cắt gọn diff/tail
├── persistence/checkpointer.ts    # MemorySaver (v1) + CheckpointerConfig interface sẵn cho SQLite/PostgreSQL (v2)
├── observability/logger.ts        # Structured super-step logger (pretty/json), không nuốt LangGraph interrupt
├── nodes/                         # 6 node độc lập (human_plan_gate & human_escalation thuần trước interrupt())
├── graph/
│   ├── routing.ts                 # Conditional routing thuần (ưu tiên kiểm tra APPROVE && verifyResult.passed)
│   └── workflowGraph.ts           # Lắp ráp StateGraph + compile({ checkpointer })
├── index.ts                       # Public TypeScript API exports
└── cli.ts                         # Single-process interactive CLI (process.loadEnvFile() chỉ ở entrypoint)
tests/                             # Unit & integration tests bằng Vitest
```

---

## Cài đặt & Kiểm thử nhanh

Yêu cầu: **Node.js >= 22** (đã kiểm chứng trên Node `v26.14.0`, `npm 11.21.3`, Git `2.56.1`).

```powershell
npm install
npm run typecheck
npm test
npm run build
```

---

## 1. Chạy chế độ `--dry-run` (không tốn token)

Chế độ `--dry-run` dùng `MockAgyAdapter`, `MockCodexAdapter` và `MockVerifier`, cho phép chạy thử toàn bộ đồ thị và trải nghiệm các cổng `interrupt()` ngay trên terminal:

```powershell
# Kịch bản 1: Pass ngay vòng 1 (tự duyệt plan)
npm run dry-run -- --auto-approve --dry-run-scenario approve --task "Thêm validation cho API login"

# Kịch bản 2: REVISE ở vòng 1 -> Codex sửa theo feedback -> APPROVE ở vòng 2
npm run dry-run -- --auto-approve --dry-run-scenario revise --task "Tối ưu hàm parse config"

# Kịch bản 3: Interactive HITL (dừng ở human_plan_gate, chạm maxIterations -> dừng ở human_escalation để nhập hướng dẫn & resume)
npm run dry-run -- --dry-run-scenario escalate --max-iterations 2 --task "Refactor tầng cache"
```

---

## 2. Chạy chế độ nối CLI thật (`agy.EXE` + `codex.exe`)

Sao chép `.env.example` thành `.env` và kiểm tra cấu hình:

```powershell
Copy-Item .env.example .env
```

Các biến quan trọng trong `.env`:

| Biến | Mặc định | Ghi chú |
|---|---|---|
| `AGY_MODE` / `CODEX_MODE` | `cli` | `cli` \| `mock` \| `api` (dành cho v2) |
| `AGY_BIN` | `agy` | Đường dẫn binary thật (VD: `C:\Users\...\agy.EXE`) |
| `CODEX_BIN` | `codex` | Đường dẫn binary thật (VD: `C:\Users\...\codex.exe`) |
| `AGY_MODEL` / `AGY_EFFORT` | *(trống)* | Override `--model` / `--effort` cho AGY |
| `CODEX_MODEL` / `CODEX_EFFORT` | *(trống)* | Override `--model` / `--effort` cho Codex |
| `CODEX_SANDBOX` | `workspace-write` | `read-only` \| `workspace-write` \| `danger-full-access` (retry schema luôn ép `read-only`) |
| `CODEX_APPROVE_FOR_ME` | `false` | Bật `--approve-for-me` khi muốn auto-review approval trong `codex exec` |
| `VERIFY_COMMANDS` | `npm run typecheck && npm test` | Hỗ trợ chuỗi `cmd1 && cmd2` hoặc JSON array |
| `AGENT_TIMEOUT_MS` / `VERIFY_TIMEOUT_MS` | `180000` / `120000` | Quá hạn sẽ kill cả cây tiến trình (`taskkill /T /F` trên Windows) |

Chạy trên một repository thật:

```powershell
npm run cli -- --repo "C:\Workspace\Dev\my-target-repo" --task "Fix bug xử lý null trong src/auth.ts"
```

> **Lưu ý trên Windows với `codex-cli 0.180.0+`:**
> - Cờ `--full-auto` đã bị gỡ ở bản mới; adapter sử dụng `-s workspace-write` kết hợp đóng `stdin` ngay lập tức (`child.stdin.end()`) để không bị treo chờ EOF.
> - Nếu `~/.codex/config.toml` trên máy bạn đặt `approval_policy = "on-request"` với `approvals_reviewer = "user"`, hãy đặt `CODEX_APPROVE_FOR_ME=true` trong `.env` hoặc thêm `CODEX_EXTRA_ARGS=--approvals-reviewer auto_review` (hoặc đặt `approval_policy = "never"` trong `config.toml`).
> - `SubprocessRunner` luôn chạy với `shell: false`. Nếu trỏ `AGY_BIN`/`CODEX_BIN` sang file `.cmd`/`.bat` không phải npm/Node shim hợp lệ, hệ thống sẽ báo lỗi rõ ràng thay vì fallback sang `shell: true`.

---

## 3. Giao diện Trực quan (Lunation-Style Node Editor UI)

Dự án đi kèm **Workflow Studio** (React + `@xyflow/react` trong `web/` kết nối trực tiếp tới `src/server.ts` qua HTTP/SSE tại `127.0.0.1:4380`, tùy chỉnh bằng `UI_API_PORT`), hỗ trợ:
- **Workspace Manager:** Chuyển/lưu nhiều workspace ngay trên breadcrumb góc trên trái, duyệt thư mục local trực tiếp trong ứng dụng (`/api/fs/list`), kiểm tra trạng thái Git branch/dirty (`/api/workspaces/inspect`) và cấu hình `verifyCommands` riêng cho từng repo.
- **Per-Agent Model & Effort:** Chọn độc lập `model` (nạp động từ `agy models` & `~/.codex/config.toml` qua `/api/models`, hoặc nhập custom model ID) và `effort` (`none | low | medium | high | xhigh | max`) cho từng vai trò `AGY Planner`, `Codex Worker`, `AGY Reviewer` ngay khi click sub-node tròn trên canvas hoặc qua modal **Models**.
- **Theo dõi & HITL:** Xem đồ thị node real-time, `git diff` đã lọc theo `changedFiles` và duyệt/sửa trực tiếp 2 cổng `interrupt()` ngay trên trình duyệt.

```powershell
# Cài dependencies frontend lần đầu
npm run ui:install

# Chạy đồng thời API/SSE bridge (127.0.0.1:4380) + Vite UI (http://127.0.0.1:5173)
npm run ui

# Build production cho UI (server sẽ tự phục vụ web/dist tại http://127.0.0.1:4380)
npm run ui:build
npm run server
```

---

## 4. Đổi Checkpointer sang SQLite / PostgreSQL (v2)

`createCheckpointer()` nhận `CheckpointerConfig` và `customDrivers` trả về `BaseCheckpointSaver`, không cần sửa bất kỳ dòng nào trong `StateGraph`:

```ts
import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import { createCheckpointer, createWorkflowGraph } from "./src/index.js";

const checkpointer = createCheckpointer(
  { provider: "sqlite", connectionString: "./workflow-state.db" },
  { sqlite: (conn) => SqliteSaver.fromConnString(conn) }
);

const graph = createWorkflowGraph({ agy, codex, verifier, checkpointer });
```
