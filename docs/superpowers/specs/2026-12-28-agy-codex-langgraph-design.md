# Thiết kế Chi tiết: Multi-Agent Workflow AGY + Codex trên LangGraph.js

- **Ngày:** 2026-12-28
- **Thư mục dự án:** `C:\Workspace\Dev\agy-codex-langgraph`
- **Trạng thái:** Approved (đã cập nhật đầy đủ 5 điểm bổ sung trước khi lập Implementation Plan)
- **Ngôn ngữ & Runtime:** TypeScript (strict mode, ESM), Node.js `v26.14.0`, `npm 11.21.3`, LangGraph.js (`@langchain/langgraph`), Zod v4

---

## 1. Mục tiêu, Phạm vi & Ràng buộc

### 1.1 Ý định (Intent & Why)
Xây dựng một hệ thống điều phối multi-agent có tính quyết định cao (deterministic orchestration), tách biệt rõ 3 vai trò:
1. **AGY (Antigravity)** đóng vai trò kiến trúc sư (`agy_planner`) và kiểm duyệt viên (`agy_reviewer`) với đầu ra JSON bắt buộc khớp schema Zod.
2. **Codex** đóng vai trò kỹ sư thực thi (`codex_worker`), chỉ được chỉnh sửa code trong phạm vi `plan.allowedFiles`.
3. **Deterministic Verifier (`verify_node`)** không dùng LLM, trực tiếp kiểm tra guardrail trên Git và chạy lệnh kiểm thử thật (`typecheck`, `lint`, `test`) để cung cấp bằng chứng khách quan cho `agy_reviewer`.

Toàn bộ luồng được kiểm soát bởi một **State trung tâm** trên LangGraph.js có checkpointer bền vững theo `thread_id`, hỗ trợ vòng lặp tự sửa lỗi (reflection loop) và 2 điểm dừng Human-in-the-Loop bằng `interrupt()`.

### 1.2 Goals (Mục tiêu v1)
- Cài đặt đúng StateGraph 6 chặng với conditional routing chặt chẽ và khả năng pause/resume qua `interrupt()` + `new Command({ resume })`.
- Triển khai đầy đủ **CLI mode** (tích hợp thật với `agy.EXE` và `codex.exe`) và **Mock mode** (`--dry-run`, chạy toàn bộ đồ thị không tốn token).
- Đảm bảo an toàn tuyệt đối trên Windows: `shell: false`, truyền prompt qua `stdin`, kill cả cây tiến trình khi timeout (`taskkill /pid <pid> /T /F`), dọn file tạm trong `finally`.
- Guardrail `allowedFiles` bằng `git status --porcelain=v1 -uall -z` + SHA-256 snapshot cho các file đã dirty sẵn.
- Bộ test tự động phủ đủ 3 kịch bản đồ thị bắt buộc cùng unit/integration test cho guardrail Git thật, schema retry, và subprocess cleanup.

### 1.3 Non-Goals (Ngoài phạm vi v1)
- **HTTP API mode cho AGY/Codex:** v1 chỉ thiết kế sẵn interface và factory extension point (`AGY_MODE=api`, `CODEX_MODE=api` trả về lỗi `NotImplementedError` rõ ràng), chưa cài đặt HTTP client chi tiết.
- **SQLite/PostgreSQL checkpointer driver thật:** v1 chạy bằng `MemorySaver`, đồng thời định nghĩa sẵn `CheckpointerConfig` + `createCheckpointer()` factory theo `BaseCheckpointSaver` để cắm `@langchain/langgraph-checkpoint-sqlite` hoặc `-postgres` ở v2 mà không sửa code đồ thị.
- **Web UI / MCP persistent daemon:** Không mở giao diện web hay giữ tiến trình agent chạy nền dài hạn.

### 1.4 Anti-Goals (Những lỗi tuyệt đối không được phép xảy ra)
- Codex chỉnh sửa file ngoài `plan.allowedFiles` (kể cả sửa đè lên file đã dirty sẵn hoặc đường dẫn có dấu cách/Unicode) mà `verify_node` bỏ lọt.
- `agy_reviewer` trả về `APPROVE` khi `verifyResult.passed === false` mà đồ thị vẫn kết thúc với `status = "DONE"`.
- Dùng `shell: true` trên Windows hoặc đẩy prompt dài lên command-line args gây lỗi giới hạn 32KB `CreateProcess` / command injection.
- Để sót tiến trình con giữ lock file trên Windows sau khi timeout, hoặc rò rỉ file tạm trong `os.tmpdir()`.
- Đặt side-effect trước `interrupt()` trong `human_plan_gate` hoặc `human_escalation` (gây lặp side-effect khi LangGraph replay node lúc resume).
- Để `history`, `diff`, `stdout/stderr` phình vô hạn làm tràn context window.

---

## 2. Phương án Kiến trúc Đã Chọn

Đã đánh giá 3 hướng tích hợp `AgyAdapter` & `CodexAdapter`:
- **Phương án A (Đã chọn):** CLI-first subprocess (`shell: false`, `stdin`, `--json-schema`/`--output-schema`) + Mock adapters, giữ interface mở cho HTTP API ở v2. Tận dụng trực tiếp `agy.EXE` và `codex.exe` đã cài sẵn trên máy, không cần API key phụ hay vendor SDK nặng, kiểm soát chặt timeout/cleanup trên Windows.
- **Phương án B (Loại):** LangChain ChatModel SDK-first (`@langchain/openai`, `@langchain/google-genai`) + CLI chỉ cho Codex. Bắt buộc API key riêng và kéo dependency nặng.
- **Phương án C (Loại):** Cầu nối MCP / stdio persistent session. Phức tạp hóa quản lý vòng đời tiến trình và dư thừa vì LangGraph State + Checkpointer đã là bộ nhớ trung tâm.

---

## 3. Hợp đồng CLI Đã Kiểm Chứng Thực Tế trên Máy

Đã chạy kiểm tra trực tiếp trên môi trường hiện tại (`win32`, Node `v26.14.0`, `npm 11.21.3`, Git `2.56.1`):

| Công cụ | Phiên bản | Đường dẫn thực tế | Loại binary |
|---|---|---|---|
| **AGY CLI** | `1.6.1` | `C:\Users\huudu\AppData\Local\agy\bin\agy.EXE` | Native PE `.EXE` (không phải `.cmd` shim) |
| **Codex CLI** | `codex-cli 0.180.0` | `C:\Users\huudu\AppData\Local\Programs\OpenAI\Codex\bin\codex.exe` | Native PE `.exe` (không phải `.cmd` shim) |

### 3.1 Lệnh chuẩn gọi AGY CLI (`AgyCliAdapter`)
- Binary mặc định: `process.env.AGY_BIN || "agy"` (được resolve sang đường dẫn thực qua `PATH`/`PATHEXT`).
- Tham số mặc định:
  ```text
  agy --print \
      --output-format json \
      --json-schema <tmpRunDir>/schema.json \
      --disable-slash-commands \
      --mode plan \
      [--model <AGY_MODEL>] \
      [--effort <AGY_EFFORT>] \
      [--sandbox] \
      [...AGY_EXTRA_ARGS] \
      "Read and follow all instructions provided on stdin. Output strictly valid JSON matching the schema."
  ```
- **Xác nhận cờ `--json-schema`:** Đã xác nhận từ `agy --help` (`1.6.1`) là `--json-schema` nhận *inline JSON schema string hoặc đường dẫn file schema* (`Optional JSON schema string or path to a schema file`). Adapter luôn ghi schema ra `<tmpRunDir>/schema.json` và truyền đường dẫn file để tránh lỗi độ dài/escape dòng lệnh trên Windows.
- **Thư mục làm việc & truyền prompt:** `AgyCliAdapter` luôn truyền `cwd: input.repoPath` xuống `SubprocessRunner`. Toàn bộ prompt ngữ cảnh (task, repo context, plan, diff, verifyResult, schema retry error) được ghi vào `stdin` và gọi `child.stdin.end()` ngay sau khi ghi xong để không treo luồng đọc `stdin`.
- **Cờ an toàn:** `--disable-slash-commands` ngăn prompt chứa chuỗi `/...` vô tình kích hoạt slash command/skill; `--mode plan` giữ AGY ở vai trò chỉ đọc/lập kế hoạch/review (có thể override qua `AGY_PLAN_MODE` nếu cần).
- **Đọc kết quả JSON:**
  `agy --output-format json` xuất một JSON envelope lên `stdout` dạng:
  `{ conversation_id, status, response, structured_output, duration_seconds, num_turns, usage }`.
  Trình trích xuất của `AgyCliAdapter`:
  1. Parse `stdout` thành JSON envelope. Nếu `envelope.status` khác `"SUCCESS"` (khi có trường `status`), báo lỗi chi tiết kèm `stderr`.
  2. Nếu `envelope.structured_output` tồn tại và khác `null`, validate trực tiếp bằng Zod.
  3. Nếu không có `structured_output`, trích JSON từ `envelope.response` (hỗ trợ bóc code fence ```` ```json ... ``` ```` hoặc JSON object ngoài cùng) rồi validate bằng Zod.
  4. Nếu `stdout` không phải envelope (ví dụ wrapper tùy chỉnh qua `AGY_BIN`), fallback trích JSON trực tiếp từ `stdout`.

### 3.2 Lệnh chuẩn gọi Codex CLI (`CodexCliAdapter`)
- Binary mặc định: `process.env.CODEX_BIN || "codex"`.
- **Lưu ý phiên bản `0.180.0` & chống treo chờ duyệt:** Cờ `--full-auto` không còn tồn tại; cờ hợp lệ là `-s workspace-write` (và tùy chọn `--approve-for-me`). Khi `CODEX_APPROVE_FOR_ME=false`, `codex exec` chạy headless không có TUI nên không mở prompt chờ nhập trên TTY; kết hợp `child.stdin.end()` ngay sau khi ghi prompt (tránh nguyên nhân treo phổ biến nhất là chờ EOF của `stdin`) và hard timeout `AGENT_TIMEOUT_MS` + `taskkill /T /F`. Nếu `~/.codex/config.toml` cục bộ có đặt `approval_policy = "on-request"` với `approvals_reviewer = "user"`, người dùng bật `CODEX_APPROVE_FOR_ME=true` hoặc đặt `approval_policy = "never"` trong `config.toml` (hoặc `CODEX_EXTRA_ARGS=--approvals-reviewer auto_review`).
- **Khóa ghi ở mức sandbox khi retry lỗi schema:** Ở lần chạy đầu (`attempt === 0`), dùng `-s <CODEX_SANDBOX>` (và `--approve-for-me` nếu bật). Ở các lần retry do lỗi JSON/Zod schema (`attempt > 0`), `CodexCliAdapter` **bắt buộc ép `-s read-only` và bỏ `--approve-for-me`** để khóa ghi ngay tại tầng OS sandbox, chỉ cho Codex kiểm tra workspace hiện có và xuất lại JSON tóm tắt hợp lệ.
- Tham số mặc định:
  ```text
  codex exec \
      -C <repoPath> \
      -s <CODEX_SANDBOX=workspace-write> \
      --ephemeral \
      --color never \
      --output-schema <tmpRunDir>/schema.json \
      -o <tmpRunDir>/last-message.json \
      --json \
      [--approve-for-me] \
      [--model <CODEX_MODEL>] \
      [--effort <CODEX_EFFORT>] \
      [...CODEX_EXTRA_ARGS] \
      -
  ```
- **Truyền prompt:** Đối số cuối `-` ép `codex exec` đọc toàn bộ prompt từ `stdin` (đã xác nhận từ `codex exec --help`).
- **Đọc kết quả JSON:**
  1. Ưu tiên đọc file `<tmpRunDir>/last-message.json` do `-o` ghi ra, trích JSON và validate bằng Zod.
  2. Fallback: nếu file `-o` trống hoặc không tồn tại, quét các dòng JSONL từ `stdout` (`--json`) để lấy message cuối cùng của agent rồi trích JSON và validate bằng Zod.
- **Chuẩn hóa JSON Schema strict cho OpenAI/Codex:** Trước khi ghi `<tmpRunDir>/schema.json`, hàm `toStrictJsonSchema(zodSchema)` dùng `z.toJSONSchema(zodSchema)` và đệ quy đảm bảo mọi node `type: "object"` đều có `"additionalProperties": false` và mảng `"required"` liệt kê đầy đủ toàn bộ `properties`.

---

## 4. Cấu trúc Thư mục Dự án

```text
C:\Workspace\Dev\agy-codex-langgraph\
├── package.json
├── tsconfig.json
├── vitest.config.ts
├── .env.example
├── .gitignore
├── README.md
├── docs/
│   └── superpowers/
│       └── specs/
│           └── 2026-12-28-agy-codex-langgraph-design.md
├── src/
│   ├── config/
│   │   └── env.ts                  # Load & validate cấu hình môi trường bằng Zod
│   ├── state/
│   │   ├── schemas.ts              # Zod schemas: Plan, CodexResult, VerifyResult, Review, HistoryEntry, Resume payloads
│   │   └── workflowState.ts        # LangGraph Annotation.Root & các reducer tùy chỉnh
│   ├── adapters/
│   │   ├── types.ts                # Interface AgyAdapter, CodexAdapter, Verifier, AdapterFactory (mở rộng API ở v2)
│   │   ├── subprocess.ts           # SubprocessRunner an toàn Windows (shell:false, resolver, taskkill /T /F)
│   │   ├── tempFiles.ts            # withTempRunDir() tạo file tạm theo run-id trong os.tmpdir() & dọn trong finally
│   │   ├── schemaEnforcer.ts       # toStrictJsonSchema(), extractJsonCandidate(), runWithSchemaRetry(maxRetries=2)
│   │   ├── agyCliAdapter.ts        # Adapter gọi `agy.EXE`
│   │   ├── codexCliAdapter.ts      # Adapter gọi `codex.exe`
│   │   ├── mockAdapters.ts         # MockAgyAdapter & MockCodexAdapter cho --dry-run và test
│   │   └── factory.ts              # Khởi tạo adapter theo mode (`cli` | `mock` | `api` reserved)
│   ├── verify/
│   │   ├── workspaceGuard.ts       # git status --porcelain=v1 -uall -z + SHA-256 baseline + kiểm tra allowedFiles
│   │   └── verifier.ts             # Chạy chuỗi verify commands deterministic + thu thập & cắt gọn git diff
│   ├── observability/
│   │   └── logger.ts               # Structured super-step logger (node, durationMs, iteration, status, routing)
│   ├── persistence/
│   │   └── checkpointer.ts         # CheckpointerConfig + createCheckpointer() (MemorySaver; interface sẵn SQLite/Postgres)
│   ├── nodes/
│   │   ├── agyPlannerNode.ts       # Node 1: lập plan từ task + repo context
│   │   ├── humanPlanGateNode.ts    # Node 2: pure interrupt() duyệt/sửa/từ chối plan (hoặc bypass khi autoApprovePlan)
│   │   ├── codexWorkerNode.ts      # Node 3: chụp baseline lần đầu, gọi CodexAdapter, tăng iteration
│   │   ├── verifyNode.ts           # Node 4: guardrail allowedFiles + chạy lệnh kiểm thử deterministic
│   │   ├── agyReviewerNode.ts      # Node 5: đối chiếu diff + verifyResult với acceptanceCriteria -> phán quyết
│   │   └── humanEscalationNode.ts  # Node 6: pure interrupt() xử lý BLOCKED / chạm maxIterations
│   ├── graph/
│   │   ├── routing.ts              # Các hàm điều hướng thuần (routeAfterPlanGate, routeAfterReviewer, routeAfterEscalation)
│   │   └── workflowGraph.ts        # Lắp ráp StateGraph, inject dependencies, compile({ checkpointer })
│   ├── index.ts                    # Public TypeScript API exports
│   └── cli.ts                      # Interactive CLI runner (--dry-run, --auto-approve, --thread-id, --repo, --task)
└── tests/
    ├── state/
    │   └── workflowState.test.ts
    ├── adapters/
    │   ├── subprocess.test.ts
    │   ├── schemaEnforcer.test.ts
    │   └── cliAdapters.test.ts
    ├── verify/
    │   └── workspaceGuard.test.ts
    └── graph/
        └── workflowGraph.test.ts
```

---

## 5. Kiến trúc State Trung tâm (`Annotation.Root` + Zod)

### 5.1 Zod Schemas (`src/state/schemas.ts`)

```ts
export const WorkflowStatusSchema = z.enum([
  "PLANNING",
  "AWAITING_APPROVAL",
  "CODING",
  "VERIFYING",
  "REVIEWING",
  "DONE",
  "FAILED",
]);

export const PlanSchema = z.object({
  steps: z.array(z.string().min(1)).min(1),
  allowedFiles: z.array(z.string().min(1)).min(1),
  acceptanceCriteria: z.array(z.string().min(1)).min(1),
});

export const CodexExecutionSchema = z.object({
  status: z.enum(["COMPLETED", "PARTIAL", "FAILED"]),
  summary: z.string().min(1),
  modifiedFiles: z.array(z.string()),
});

export const VerifyResultSchema = z.object({
  passed: z.boolean(),
  exitCode: z.number().int(),
  summary: z.string(),
  rawErrorTail: z.string(),
  outOfScopeFiles: z.array(z.string()).default([]),
});

export const ReviewSchema = z.object({
  decision: z.enum(["APPROVE", "REVISE", "BLOCKED"]),
  issues: z.array(z.string()),
  instructions: z.string(),
});

export const HistoryEntrySchema = z.object({
  timestamp: z.string(),
  node: z.string(),
  iteration: z.number().int().min(0),
  durationMs: z.number().min(0),
  status: WorkflowStatusSchema,
  summary: z.string(),
  decision: z.string().optional(),
});
```

**Ràng buộc chuẩn hóa `allowedFiles` trong `PlanSchema`:**
Mỗi phần tử trong `allowedFiles` sau khi parse phải là đường dẫn file cụ thể, tương đối trong repo:
- Từ chối đường dẫn tuyệt đối (`C:\...`, `/...`, `\\...`), từ chối segment `..`.
- **Từ chối ký tự glob (`*`, `?`)** để khớp hoàn toàn với cơ chế so khớp exact path của `workspaceGuard` (không chấp nhận `src/*.ts` hay `src/**/*.ts`).
- Chuẩn hóa separator `\` thành `/` và loại bỏ tiền tố `./`.

**Zod schemas cho `interrupt()` resume payload:**
- `PlanGateResumeSchema`:
  - `{ action: "approve" }`
  - `{ action: "edit", plan: PlanSchema }`
  - `{ action: "reject", reason?: string }`
- `EscalationResumeSchema`:
  - `{ action: "continue", instructions: string, extraIterations?: number /* default 1, int >= 1 */, addAllowedFiles?: string[] /* union/append vào state.plan.allowedFiles, không thay thế danh sách cũ */ }`
  - `{ action: "abort", reason?: string }`

### 5.2 LangGraph State Definition (`src/state/workflowState.ts`)

| Trường | Kiểu TS | Default | Reducer |
|---|---|---|---|
| `task` | `string` | `""` | Replace (`next ?? prev`) |
| `repoPath` | `string` | `process.cwd()` | Replace (`next ?? prev`) |
| `autoApprovePlan` | `boolean` | `false` | Replace (`next ?? prev`) |
| `plan` | `Plan \| null` | `null` | Replace (`next !== undefined ? next : prev`) |
| `codexResult` | `CodexExecution \| null` | `null` | Replace |
| `workspaceBaseline` | `WorkspaceSnapshot \| null` | `null` | Sticky-once hoặc explicit replace (`prev !== null && next === undefined ? prev : next`) — chỉ chụp 1 lần trước vòng `codex_worker` đầu tiên |
| `diff` | `string` | `""` | Replace (đã cắt gọn `<= MAX_DIFF_CHARS`) |
| `verifyResult` | `VerifyResult \| null` | `null` | Replace |
| `review` | `Review \| null` | `null` | Replace |
| `humanGuidance` | `string \| null` | `null` | Replace (reset về `null` sau khi `codex_worker` tiêu thụ hoặc ghi đè ở lần escalation mới) |
| `history` | `HistoryEntry[]` | `[]` | **Custom trim reducer:** nối `[...prev, ...next]` và giữ tối đa `maxHistoryEntries` bước gần nhất (mặc định `20`, cấu hình được qua factory `createWorkflowState(maxHistoryEntries)` hoặc env `MAX_HISTORY_ENTRIES`) |
| `iteration` | `number` | `0` | Replace (`codex_worker` tăng `state.iteration + 1`) |
| `maxIterations` | `number` | `3` | Replace (tăng thêm `extraIterations` khi human chọn `continue` từ `human_escalation`) |
| `status` | `WorkflowStatus` | `"PLANNING"` | Replace |

---

## 6. Đồ thị Điều phối (StateGraph Topology & Routing)

```mermaid
flowchart TD
    START([START]) --> agy_planner
    agy_planner --> human_plan_gate
    human_plan_gate -->|approve / edit / autoApprovePlan| codex_worker
    human_plan_gate -->|reject -> FAILED| END([END])
    codex_worker --> verify_node
    verify_node --> agy_reviewer
    agy_reviewer -->|"APPROVE & verifyResult.passed === true -> DONE"| END
    agy_reviewer -->|"REVISE (or APPROVE w/ failed verify) & iteration < maxIterations"| codex_worker
    agy_reviewer -->|"BLOCKED or iteration >= maxIterations"| human_escalation
    human_escalation -->|"continue (+extraIterations, guidance)"| codex_worker
    human_escalation -->|"abort -> FAILED"| END
```

### 6.1 Hợp đồng từng Node

1. **`agy_planner`**
   - Đọc `state.task` và snapshot ngữ cảnh nhẹ của repo (`collectRepoContext(repoPath)`: danh sách file từ `git ls-files` đã cắt gọn + `package.json` nếu có, không đọc file binary hay `node_modules`).
   - Prompt của `agy_planner` **nhắc rõ ràng**: `allowedFiles` phải là danh sách đường dẫn file tương đối cụ thể, **tuyệt đối không dùng ký tự glob (`*`, `?`)**.
   - Gọi `agyAdapter.plan(...)` (ép schema `PlanSchema`, retry tối đa 2 lần nếu lỗi JSON/Zod).
   - Chuẩn hóa `plan.allowedFiles`.
   - Trả về `{ plan, status: "AWAITING_APPROVAL", history: [...] }`.

2. **`human_plan_gate`** *(Node thuần — không có side-effect trước `interrupt()`)*
   - Nếu `state.autoApprovePlan === true`: trả về `{ status: "CODING", history: [...] }` mà không gọi `interrupt()`.
   - Nếu `state.autoApprovePlan === false`: gọi `const decision = interrupt({ type: "plan_approval", task: state.task, plan: state.plan })`.
   - Validate `decision` bằng `PlanGateResumeSchema` (lưu ý: `interrupt()` không bao giờ được bọc trong `try/catch` nuốt exception điều khiển của LangGraph):
     - `approve`: `{ status: "CODING", history: [...] }`
     - `edit`: chuẩn hóa `decision.plan.allowedFiles`, trả `{ plan: decision.plan, status: "CODING", history: [...] }`
     - `reject`: `{ status: "FAILED", history: [...] }`

3. **`codex_worker`**
   - Nếu `state.workspaceBaseline === null`: gọi `workspaceGuard.captureBaseline(state.repoPath)` để chụp snapshot trạng thái Git + SHA-256 ban đầu (không chụp lại ở các vòng REVISE sau để tránh hợp thức hóa file sửa sai ở vòng trước).
   - Soạn input gồm `task`, `plan`, `iteration: state.iteration + 1`, `reviewFeedback` (nếu `state.review` tồn tại), và `humanGuidance` (nếu có).
   - Gọi `codexAdapter.execute(...)` (ép schema `CodexExecutionSchema`, retry tối đa 2 lần cho lỗi parse/Zod khi process exit 0).
   - **Biên xử lý lỗi (Error Boundary — quyết định thiết kế):**
     - **Lỗi timeout hoặc process crash (exit code != 0) của Codex:** Không tự động retry vì Codex có thể đã ghi dở file lên đĩa. Thay vào đó, chuyển thành `codexResult = { status: "FAILED", summary: "<chi tiết lỗi/timeout>", modifiedFiles: [] }`, vẫn tăng `iteration` và **đi tiếp vào `verify_node`** để guardrail `allowedFiles` kiểm tra mọi thay đổi dở dang trên đĩa và chuyển ngữ cảnh cho `agy_reviewer` / `human_escalation`.
     - **Lỗi parse JSON / Zod schema sau 2 lần retry (`SchemaValidationError`):** Ném lỗi ra ngoài để fail node minh bạch (đúng hợp đồng Section 4). Với `agy_planner` và `agy_reviewer` (chỉ đọc), cả lỗi timeout/crash lẫn `SchemaValidationError` sau 2 retry đều fail node bằng typed error để không che giấu lỗi hệ thống.
   - Trả về `{ workspaceBaseline, codexResult, iteration: state.iteration + 1, humanGuidance: null, status: "VERIFYING", history: [...] }`.

4. **`verify_node`** *(100% Deterministic — không gọi LLM)*
   - Gọi `workspaceGuard.inspectChanges(state.repoPath, state.workspaceBaseline, state.plan.allowedFiles)`.
   - Thu thập `git diff` (cắt gọn theo `MAX_DIFF_CHARS`, mặc định `24_000` ký tự) kể cả khi vi phạm guardrail để `agy_reviewer` có ngữ cảnh chỉ dẫn sửa/revert.
   - Nếu phát hiện vi phạm guardrail (`outOfScopeFiles.length > 0` hoặc `headChanged === true`):
     - Trả `verifyResult = { passed: false, exitCode: 2, outOfScopeFiles, summary: "Guardrail violation: modified files outside plan.allowedFiles (...)", rawErrorTail: ... }` mà không chạy tiếp verify commands.
   - Nếu guardrail hợp lệ:
     - Chạy tuần tự danh sách `verifyCommands` (fail-fast khi lệnh nào có `exitCode !== 0` hoặc timeout), tổng hợp `summary` và giữ phần đuôi `rawErrorTail` tối đa `MAX_ERROR_TAIL_CHARS` (mặc định `8_000` ký tự).
   - Trả về `{ diff, verifyResult, status: "REVIEWING", history: [...] }`.

5. **`agy_reviewer`**
   - Nhận `task`, `plan.acceptanceCriteria`, `plan.allowedFiles`, `diff` (đã cắt gọn), `verifyResult` (đã cắt gọn), `codexResult`, `iteration`, `maxIterations`.
   - Gọi `agyAdapter.review(...)` (ép schema `ReviewSchema`, retry tối đa 2 lần).
   - **Quy tắc an toàn hậu kiểm:**
     - Nếu `review.decision === "APPROVE"` và `state.verifyResult.passed === true` → `status = "DONE"`.
     - Nếu `review.decision === "APPROVE"` nhưng `state.verifyResult.passed === false` (hallucinated approval): ép chuyển `review.decision = "REVISE"`, chèn thêm issue `"Verification failed despite APPROVE decision; fix failing verification checks."` và giữ nguyên `verifyResult.rawErrorTail` trong `instructions`.
     - Nếu `review.decision === "BLOCKED"` hoặc `state.iteration >= state.maxIterations` → `status = "AWAITING_APPROVAL"` (chuẩn bị dừng ở `human_escalation`).
     - Ngược lại (`REVISE` và `iteration < maxIterations`) → `status = "CODING"`.

6. **`human_escalation`** *(Node thuần — không có side-effect trước `interrupt()`)*
   - Gọi `const decision = interrupt({ type: "human_escalation", reason: ..., iteration: state.iteration, maxIterations: state.maxIterations, review: state.review, verifyResult: state.verifyResult, plan: state.plan })`.
   - Validate `decision` bằng `EscalationResumeSchema`:
     - `continue`: tăng `maxIterations = state.maxIterations + (decision.extraIterations ?? 1)`, nếu có `decision.addAllowedFiles` thì chuẩn hóa và **hợp nhất (union/append, không ghi đè)** vào `state.plan.allowedFiles` để không làm gãy guardrail đối với các file đã sửa hợp lệ ở vòng trước, gán `humanGuidance = decision.instructions`, `status = "CODING"`, điều hướng về `codex_worker`.
     - `abort`: gán `status = "FAILED"`, điều hướng sang `END`.

### 6.2 Quy tắc Conditional Routing (`src/graph/routing.ts`)
- `routeAfterPlanGate(state)`:
  - `state.status === "FAILED"` → `END`
  - Ngược lại → `"codex_worker"`
- `routeAfterReviewer(state)`:
  1. `state.review?.decision === "APPROVE" && state.verifyResult?.passed === true` → `END` *(kiểm tra đầu tiên để vòng cuối `iteration === maxIterations` nếu pass vẫn `DONE`)*
  2. `state.review?.decision === "BLOCKED" || state.iteration >= state.maxIterations` → `"human_escalation"`
  3. Ngược lại (`REVISE` và `iteration < maxIterations`) → `"codex_worker"`
- `routeAfterEscalation(state)`:
  - `state.status === "FAILED"` → `END`
  - Ngược lại → `"codex_worker"`

---

## 7. Tầng Adapter & An toàn Subprocess trên Windows

### 7.1 Unified Interfaces (`src/adapters/types.ts`)
```ts
export interface AgyAdapter {
  readonly name: string;
  plan(input: PlanRequest, signal?: AbortSignal): Promise<Plan>;
  review(input: ReviewRequest, signal?: AbortSignal): Promise<Review>;
}

export interface CodexAdapter {
  readonly name: string;
  execute(input: CodexExecuteRequest, signal?: AbortSignal): Promise<CodexExecution>;
}

export interface Verifier {
  captureBaseline(repoPath: string): Promise<WorkspaceSnapshot>;
  verify(input: VerifyRequest, signal?: AbortSignal): Promise<{ diff: string; verifyResult: VerifyResult }>;
}
```
- **Extension point cho HTTP API (v2):** `AdapterMode = "cli" | "mock" | "api"`. `factory.ts` chấp nhận `AGY_MODE` / `CODEX_MODE`; với `"api"`, throw `UnsupportedAdapterModeError("HTTP API adapter mode is reserved for v2; set AGY_MODE=cli or mock.")`. Các node đồ thị chỉ phụ thuộc vào `AgyAdapter` & `CodexAdapter`, không biết bên dưới là CLI, Mock hay HTTP API.

### 7.2 `SubprocessRunner` (`src/adapters/subprocess.ts`)
- **Luôn `shell: false`:** Không bao giờ gọi `cmd.exe /c` với chuỗi ghép.
- **Resolve binary an toàn (`resolveExecutable(command)`):**
  1. Hỗ trợ override trực tiếp qua `AGY_BIN` / `CODEX_BIN` (có thể là đường dẫn tuyệt đối hoặc tên lệnh).
  2. Nếu là tên lệnh (như `agy`, `codex`, `git`, `npm`), tìm trong `PATH` theo thứ tự `PATHEXT` trên `win32` (`.EXE`, `.COM`, `.CMD`, `.BAT`).
  3. Nếu file đích là native executable (`.exe`, `.com`, hoặc POSIX binary): spawn trực tiếp `(resolvedPath, args, { shell: false })`.
  4. Nếu file đích là `.cmd` / `.bat` trên `win32` (ví dụ `npm.cmd` khi chạy verify command, hoặc user trỏ `AGY_BIN` tới một npm shim):
     - Thử phân tích shim npm/Node chuẩn (tìm script `.js`/`.cjs`/`.mjs` được gọi bởi `node.exe` trong nội dung file `.cmd`, ví dụ `npm-cli.js` hoặc `node_modules/...`). Nếu xác thực file script tồn tại trên đĩa, spawn trực tiếp `process.execPath` với `[resolvedScriptPath, ...args]` và `shell: false`.
     - Nếu không phải npm/Node shim hợp lệ, ném `UnsupportedWindowsShimError` rõ ràng yêu cầu trỏ biến môi trường tới file `.exe` thực tế — **tuyệt đối không fallback sang `shell: true`**.
- **Quản lý `stdin` chống treo:**
  - Nếu có `stdin` payload: ghi chuỗi UTF-8 vào `child.stdin` và **gọi `child.stdin.end()` ngay lập tức** sau khi ghi xong (đồng thời gắn listener xử lý `EPIPE` để tránh unhandled error nếu tiến trình con thoát sớm).
  - Nếu không có `stdin` payload: mở `stdio: ["ignore", "pipe", "pipe"]` để không bao giờ để tiến trình con treo chờ EOF trên `stdin`.
- **Timeout & Process-Tree Kill trên Windows:**
  - Tham số `timeoutMs` và `AbortSignal`.
  - Khi hết `timeoutMs` hoặc nhận `abort`:
    - Trên `win32`: chạy `taskkill /pid <child.pid> /T /F` với `shell: false` (bỏ qua mã lỗi `128` nếu process đã thoát trước đó), chờ sự kiện `close` tối đa `3000ms` để đảm bảo handle file được giải phóng.
    - Trên POSIX: gửi `SIGTERM` tới process group, sau `2000ms` gửi `SIGKILL`.
  - Kết quả trả về luôn có `{ exitCode, stdout, stderr, timedOut, aborted, durationMs }`, với `stdout`/`stderr` được giới hạn dung lượng lưu trong bộ nhớ (mặc định tối đa `2 MB` mỗi luồng để chống OOM).

### 7.3 Quản lý File Tạm (`src/adapters/tempFiles.ts`)
- `withTempRunDir(prefix, async (dir) => ...)`:
  - Tạo thư mục `path.join(os.tmpdir(), `agy-codex-${prefix}-${randomUUID()}`)`.
  - Mọi file `--json-schema`, `--output-schema`, `-o` đều nằm trong thư mục riêng theo run-id này.
  - Khối `finally` luôn chạy `fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })` (retry ngắn giúp tránh lỗi `EBUSY`/`EPERM` thoáng qua trên Windows sau khi process vừa thoát).

### 7.4 `SchemaEnforcer` (`src/adapters/schemaEnforcer.ts`)
- `runWithSchemaRetry({ schema, maxRetries = 2, invoke, extractCandidate })`:
  - Tổng số lần gọi tối đa: `1 + maxRetries` (= 3 lần gọi).
  - **Phạm vi retry:** Chỉ retry khi parse JSON thất bại hoặc `schema.safeParse()` thất bại (lỗi schema). Không retry các lỗi hạ tầng như timeout, `AbortError`, binary không tồn tại hoặc process exit khác 0.
  - Với `CodexCliAdapter`: nếu process exit 0 nhưng output cuối sai JSON schema, các lần retry (`attempt > 0`) **bắt buộc truyền `-s read-only` (và bỏ `--approve-for-me`)** để khóa ghi ở mức sandbox, đồng thời prompt retry yêu cầu Codex *không viết lại code đã sửa*, chỉ kiểm tra thay đổi hiện có và trả lại đúng JSON tóm tắt theo schema.
  - Khi retry lỗi schema: format lỗi Zod rõ ràng (`path: message`) và truyền lại vào `retryFeedback` cho lần gọi tiếp theo.
  - Nếu vẫn lỗi sau lần retry thứ 2, ném `SchemaValidationError` (kèm raw output đã cắt gọn và danh sách lỗi Zod) để fail node minh bạch.
- Hỗ trợ trích JSON linh hoạt trước khi validate: (1) direct object (`structured_output`), (2) raw JSON string, (3) markdown code fence ```` ```json ... ``` ````, (4) balanced top-level `{ ... }` cuối cùng trong text.

---

## 8. Guardrail `allowedFiles` & Deterministic Verifier (`src/verify/`)

### 8.1 Snapshot & Kiểm tra Guardrail (`workspaceGuard.ts`)
- **Lệnh Git:** `git status --porcelain=v1 -uall -z` (phân tách bằng byte NUL `0x00`, không escape khoảng trắng hay ký tự Unicode/tiếng Việt).
- **Parser NUL-delimited chuẩn xác:**
  - Tách buffer theo byte `0x00`.
  - Với mỗi record `XY <path>`:
    - Nếu `X` hoặc `Y` thuộc `{'R', 'C'}` (rename/copy), đọc thêm phần tử NUL tiếp theo là `<origPath>` và theo dõi cả `<path>` lẫn `<origPath>`.
- **Nội dung `WorkspaceSnapshot` (chụp 1 lần trước vòng Codex đầu tiên):**
  - `headCommit`: chuỗi SHA của `git rev-parse HEAD` (hoặc `null` nếu repo chưa có commit nào).
  - `entries`: `Record<normalizedPath, { statusCode: string; exists: boolean; workingSha256: string | null; stagedBlobHash: string | null }>`
    - `workingSha256`: SHA-256 nội dung file hiện tại trên working tree (hoặc hash đích symlink nếu là symlink; `null` nếu đã bị xóa).
    - `stagedBlobHash`: hash blob trong index lấy từ `git ls-files -s -z` (phát hiện cả trường hợp Codex chỉnh sửa rồi `git add` file đã staged sẵn).
- **Phát hiện thay đổi ở `verify_node`:**
  1. Kiểm tra `HEAD` hiện tại: nếu `currentHead !== baseline.headCommit` → vi phạm guardrail (`Codex modified git HEAD`).
  2. Chụp lại trạng thái hiện tại bằng cùng `git status --porcelain=v1 -uall -z` + SHA-256.
  3. Một đường dẫn `p` bị đánh dấu là **đã bị Codex tác động** nếu thuộc 1 trong 3 trường hợp:
     - `p` có trong trạng thái hiện tại nhưng không có trong `baseline.entries` (file mới tạo hoặc file sạch vừa bị sửa/xóa).
     - `p` có trong cả hai nhưng `statusCode`, `exists`, `workingSha256`, hoặc `stagedBlobHash` thay đổi (bắt trọn trường hợp sửa đè file đã dirty sẵn!).
     - `p` có trong `baseline.entries` nhưng biến mất khỏi trạng thái hiện tại (Codex đã revert/xóa/commit một file dirty ban đầu).
  4. So khớp danh sách file bị tác động với `plan.allowedFiles` (so khớp đường dẫn tương đối chuẩn hóa `/`; trên `win32` so khớp không phân biệt hoa-thường sau khi chuẩn hóa để phù hợp NTFS). Bất kỳ file nào không nằm trong `allowedFiles` đều vào `outOfScopeFiles`.

### 8.2 Deterministic Verifier (`verifier.ts`)
- **Thu thập `diff` (chỉ giới hạn trên `changedFiles`):**
  - Nếu `changedFiles.length === 0`: `diff = ""` (không gọi `git diff` toàn repo).
  - Nếu `changedFiles.length > 0`: chỉ chạy `git diff HEAD -- <...changedFiles>` (hoặc `git diff -- <...changedFiles>` kết hợp `git diff --cached -- <...changedFiles>` nếu repo chưa có commit) giới hạn đúng danh sách `changedFiles` mà Codex thực sự tác động so với `workspaceBaseline`. Nhờ đó, diff của các file đã dirty sẵn trước workflow **không bao giờ** bị kéo vào hạn mức `24.000` ký tự gửi cho `agy_reviewer`.
  - Với các file untracked mới nằm trong `changedFiles`, bổ sung khối mô tả tiêu đề + nội dung (cắt gọn an toàn, bỏ qua file binary) vào `diff` để `agy_reviewer` xem được nội dung file mới.
  - Cắt gọn tổng `diff` ở `MAX_DIFF_CHARS` (mặc định `24_000` ký tự) kèm hậu tố `[...diff truncated: N chars omitted]`.
- **Chạy verify commands:**
  - Nhận danh sách `verifyCommands: string[]` (mặc định từ `VERIFY_COMMANDS`, phân tách bằng `&&` hoặc cấu hình mảng; mặc định `["npm run typecheck", "npm test"]`).
  - Tokenize an toàn từng lệnh thành `[executable, ...args]` (hỗ trợ chuỗi có dấu ngoặc kép, không qua shell) và chạy bằng `SubprocessRunner` (`shell: false`, `cwd: repoPath`, `timeoutMs: VERIFY_TIMEOUT_MS`).
  - Fail-fast khi gặp lệnh đầu tiên có `exitCode !== 0` hoặc timeout.
  - Cắt lấy **phần đuôi** `rawErrorTail` tối đa `MAX_ERROR_TAIL_CHARS` (mặc định `8_000` ký tự) vì thông báo lỗi biên dịch/test nằm ở cuối log.

---

## 9. Persistence, Observability & CLI

### 9.1 Persistence (`src/persistence/checkpointer.ts`)
- Interface cấu hình:
  ```ts
  export type CheckpointerConfig =
    | { provider: "memory" }
    | { provider: "sqlite"; connectionString: string }
    | { provider: "postgres"; connectionString: string };
  ```
- `createCheckpointer(config): BaseCheckpointSaver`:
  - `"memory"` → trả về `new MemorySaver()`.
  - `"sqlite"` / `"postgres"` → ném lỗi có hướng dẫn cài gói `@langchain/langgraph-checkpoint-sqlite` / `@langchain/langgraph-checkpoint-postgres` và đăng ký custom factory (`createCheckpointer(config, customDrivers)`).
- Luôn truyền `{ configurable: { thread_id } }` khi `invoke` / `getState` / resume bằng `new Command({ resume })`.

### 9.2 Observability (`src/observability/logger.ts`)
- Mỗi node được bọc bằng helper `withStepTelemetry(nodeName, logger, fn)`:
  - Đo `durationMs` bằng `performance.now()`.
  - In structured log JSON (hoặc pretty format khi `LOG_FORMAT=pretty`) cho mỗi super-step:
    `{ timestamp, threadId, node, iteration, maxIterations, durationMs, status, decision, routeTo }`.
  - Tự động không nuốt LangGraph interrupt control-flow exceptions (`isGraphInterrupt(err)` → rethrow nguyên trạng, đồng thời ghi log sự kiện `paused_at_interrupt`).

### 9.3 CLI (`src/cli.ts`)
- **Mô hình chạy v1 (quyết định thiết kế):** Vì v1 dùng `MemorySaver` (lưu trong RAM), `src/cli.ts` vận hành theo mô hình **single-process interactive** (pause tại `interrupt()` và resume ngay trong cùng phiên CLI qua `readline/promises`, không dùng cờ `--resume` xuyên tiến trình ở v1). Resume xuyên tiến trình sẽ hoạt động tự động khi cắm SQLite/PostgreSQL checkpointer qua `createCheckpointer()` ở v2; còn trong programmatic API & integration test, việc pause/resume theo `thread_id` được kiểm chứng đầy đủ qua `graph.invoke(new Command({ resume }), { configurable: { thread_id } })`.
- Hỗ trợ các tham số:
  - `--task "<mô tả yêu cầu>"`
  - `--repo "<đường dẫn repo>"` (mặc định `process.cwd()`)
  - `--dry-run` (dùng `MockAgyAdapter` + `MockCodexAdapter` + `MockVerifier`, không gọi CLI thật và không sửa đĩa)
  - `--dry-run-scenario <approve|revise|escalate>` (chọn sẵn kịch bản demo cho `--dry-run`, mặc định `revise`)
  - `--auto-approve` (bật `autoApprovePlan: true` để bỏ qua `human_plan_gate`)
  - `--max-iterations <n>` (mặc định `3`)
  - `--thread-id <id>` (mặc định sinh UUID mới; dùng làm khóa checkpointer và correlation ID trong structured log)
- Vòng lặp interactive trên terminal:
  1. Gọi `graph.invoke(initialInput, config)`.
  2. Kiểm tra `await graph.getState(config)` xem có `tasks[].interrupts` đang chờ không.
  3. Nếu đang dừng ở `human_plan_gate`: in `plan` (steps, allowedFiles, acceptanceCriteria), hỏi người dùng `approve` / `edit` / `reject` qua `readline/promises`, rồi resume bằng `graph.invoke(new Command({ resume }), config)`.
  4. Nếu đang dừng ở `human_escalation`: in lý do, `review.issues`, `verifyResult.summary`, hỏi `continue` (nhập hướng dẫn + số vòng thêm) hoặc `abort`, rồi resume bằng `Command`.
  5. Lặp cho tới khi không còn interrupt và in tổng kết cuối cùng (`status`, `iteration`, `history`).

---

## 10. Kế hoạch Kiểm thử (Verification Strategy)

Dùng **Vitest** (ESM TypeScript native) với 4 nhóm test:

1. **State & Reducers (`tests/state/workflowState.test.ts`):**
   - Kiểm chứng reducer của `history` nối mảng và cắt giữ tối đa `N` phần tử mới nhất.
   - Kiểm chứng `PlanSchema` từ chối đường dẫn tuyệt đối / `..` trong `allowedFiles` và chuẩn hóa `\` → `/`.
2. **Subprocess, SchemaEnforcer & CLI Adapters (`tests/adapters/`):**
   - Test `SubprocessRunner`: timeout trên Windows thực sự kill được cả tiến trình con (spawn node child tạo grandchild giữ mở, verify grandchild chết sau timeout), từ chối `.cmd` không hợp lệ khi `shell: false`, resolve chuẩn `npm.cmd` shim sang `node.exe`.
   - Test `SchemaEnforcer`: JSON lỗi 2 lần rồi hợp lệ ở lần 3 → thành công và truyền lỗi Zod vào retry feedback; lỗi cả 3 lần → throw `SchemaValidationError`.
   - Test `AgyCliAdapter` & `CodexCliAdapter` (dùng script fake binary node để test không tốn token): kiểm chứng danh sách flags, đọc AGY envelope `structured_output`, đọc file `-o` của Codex, và **xác minh thư mục tạm trong `os.tmpdir()` bị xóa sạch kể cả khi subprocess lỗi/timeout**.
3. **Workspace Guardrail & Verifier trên Git Repo thật (`tests/verify/workspaceGuard.test.ts`):**
   - Tạo temp git repo thật trong `os.tmpdir()` (dọn trong `afterEach`):
     - File có dấu cách và ký tự Unicode tiếng Việt (`thư mục/tệp mẫu.ts`) được parse chính xác nhờ `-z`.
     - File đã dirty sẵn ngoài `allowedFiles` nhưng **không bị Codex chạm** → **PASS**.
     - File đã dirty sẵn ngoài `allowedFiles` nhưng **bị Codex sửa đè nội dung** → **FAIL** nhờ SHA-256 baseline.
     - File untracked mới ngoài `allowedFiles` → **FAIL**.
     - Cắt ngắn `diff` và `rawErrorTail` đúng giới hạn.
4. **Graph Integration Tests (`tests/graph/workflowGraph.test.ts`) — đủ 3 kịch bản bắt buộc + edge cases:**
   - **Kịch bản 1:** Pass ngay vòng đầu (`APPROVE` + `verifyResult.passed === true`) → `status === "DONE"`, `iteration === 1`.
   - **Kịch bản 2:** Vòng 1 `REVISE` kèm feedback → vòng 2 Codex nhận đúng `review.instructions` sửa code → `APPROVE` → `status === "DONE"`, `iteration === 2`.
   - **Kịch bản 3:** Đạt `maxIterations` → kích hoạt `interrupt()` tại `human_escalation`, kiểm tra snapshot chứa interrupt payload, resume bằng `new Command({ resume: { action: "continue", instructions: "...", extraIterations: 1 } })` → Codex nhận hướng dẫn của người dùng → `APPROVE` → `status === "DONE"`.
   - **Edge cases bổ sung:**
     - `human_plan_gate` dừng `interrupt()` khi `autoApprovePlan: false`, resume với `action: "edit"` cập nhật `allowedFiles` và chạy tiếp thành công.
     - `human_escalation` resume với `action: "abort"` → `status === "FAILED"`.
     - Guardrail an toàn: `agy_reviewer` trả `APPROVE` khi `verifyResult.passed === false` không được kết thúc `DONE` mà bị ép vòng sửa/escalation.

---

## 11. Ma trận Biến Môi trường (`.env.example`)

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `AGY_MODE` | `cli` | `cli` \| `mock` \| `api` (v2) |
| `CODEX_MODE` | `cli` | `cli` \| `mock` \| `api` (v2) |
| `AGY_BIN` | `agy` | Đường dẫn hoặc tên lệnh AGY CLI |
| `CODEX_BIN` | `codex` | Đường dẫn hoặc tên lệnh Codex CLI |
| `AGY_MODEL` | *(trống)* | Model override cho AGY CLI (`--model`) |
| `AGY_EFFORT` | *(trống)* | Reasoning effort cho AGY (`--effort`) |
| `CODEX_MODEL` | *(trống)* | Model override cho Codex CLI (`--model`) |
| `CODEX_EFFORT` | *(trống)* | Reasoning effort cho Codex CLI (`--effort`) |
| `CODEX_SANDBOX` | `workspace-write` | `read-only` \| `workspace-write` \| `danger-full-access` |
| `CODEX_APPROVE_FOR_ME` | `false` | Bật cờ `--approve-for-me` cho `codex exec` |
| `AGENT_TIMEOUT_MS` | `180000` | Timeout (ms) cho mỗi lần gọi AGY/Codex |
| `VERIFY_COMMANDS` | `npm run typecheck && npm test` | Danh sách lệnh verify mặc định |
| `VERIFY_TIMEOUT_MS` | `120000` | Timeout (ms) cho mỗi lệnh verify |
| `MAX_ITERATIONS` | `3` | Số vòng sửa lỗi tối đa mặc định |
| `MAX_HISTORY_ENTRIES` | `20` | Số mục `history` tối đa giữ trong State |
| `MAX_DIFF_CHARS` | `24000` | Giới hạn độ dài `git diff` nạp vào reviewer |
| `MAX_ERROR_TAIL_CHARS` | `8000` | Giới hạn đuôi `stdout/stderr` lưu trong `rawErrorTail` |
| `CHECKPOINTER_PROVIDER` | `memory` | `memory` \| `sqlite` (v2) \| `postgres` (v2) |
| `LOG_FORMAT` | `pretty` | `pretty` \| `json` |

---

## 12. Các Quyết định Thiết kế Mở / Đề xuất Mặc định của Builder
- **Test framework:** Dùng **Vitest** (vì tương thích ESM + TypeScript strict nhanh, hỗ trợ snapshot/mock/timeout sạch).
- **Quản lý gói:** Dùng **`npm`** (vì môi trường máy hiện có Node `v26.14.0` + `npm 11.21.3`, chưa cài `pnpm`).
- **Hỗ trợ `git init` tự động:** Thư mục dự án `C:\Workspace\Dev\agy-codex-langgraph` sẽ được khởi tạo Git repo sạch khi bắt đầu triển khai để phục vụ commit theo từng task và test thực tế.
- **Định dạng `VERIFY_COMMANDS`:** Hỗ trợ cú pháp thân thiện `cmd1 && cmd2` (tách trên `&&` ngoài ngoặc kép thành danh sách lệnh tuần tự fail-fast, chạy từng lệnh với `shell: false`) hoặc mảng JSON `["npm run typecheck", "npm test"]`.
- **Single-process interactive CLI ở v1:** Bỏ cờ `--resume` xuyên tiến trình trong v1 vì `MemorySaver` chỉ sống trong RAM; `--thread-id` giữ vai trò khóa checkpointer & log correlation (resume xuyên tiến trình mở khóa ở v2 khi cắm SQLite/Postgres).
- **Error boundary cho `codex_worker`:** Lỗi timeout/exit khác 0 của Codex chuyển thành `codexResult.status = "FAILED"` và vẫn đi qua `verify_node` để bắt mọi thay đổi dở dang ngoài `allowedFiles`; riêng lỗi schema sau 2 lần retry (`SchemaValidationError`) hoặc lỗi ở `agy_planner`/`agy_reviewer` fail node bằng typed error.
- **`addAllowedFiles` ở `human_escalation`:** Dùng ngữ nghĩa **union/append** vào `state.plan.allowedFiles` (không thay thế danh sách cũ) để giữ nguyên tính đúng đắn với `workspaceBaseline` chụp từ đầu workflow.
