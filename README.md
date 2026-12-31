# AGY + Codex Multi-Agent Workflow (LangGraph.js)

Flow Studio giúp bạn giao việc cho AGY lập kế hoạch và review, dùng Codex để sửa code trong phạm vi đã duyệt, rồi đối chiếu thay đổi với kết quả CI. Bạn có thể điều khiển workflow bằng CLI hoặc giao diện web.

**[English quickstart & contributing](CONTRIBUTING.md)** · [Hướng dẫn agent](AGENTS.md) · [Báo lỗi bảo mật](SECURITY.md) · [Kết quả thí điểm](docs/superpowers/plans/2026-12-30-grill-me-stage-6.md)

## Chạy thử lần đầu

Dùng Git, Node.js 22 trở lên và npm. Chạy từ thư mục gốc của bản clone mới. Dry-run dùng model mô phỏng, không cần đăng nhập AGY hay Codex.

```sh
npm ci
npm ci --prefix web
npm run ui
```

Mở [Flow Studio](http://127.0.0.1:5173/), chọn **New task → Dry-run (Mock) → Scenario: approve → Clarify · Always**. Bỏ chọn **Auto-approve plan**. Nhập “Cải thiện hướng dẫn Dry-run trong README.md” rồi chọn **Launch workflow run**.

Khi được hỏi, nhập “Thêm ví dụ chạy và cách nhận biết DONE”. Chọn **Send answer**, kiểm tra AC1 trong **View plan** rồi chọn **Approve plan**. Kỳ vọng **DONE** sau một vòng. File trong plan là ví dụ mô phỏng.

Để đóng góp, xem [quy trình tạo PR](CONTRIBUTING.md#propose-a-change). Thư mục [plans](docs/superpowers/plans/) lưu lịch sử thiết kế và nghiệm thu. Dùng hướng dẫn hiện tại bên dưới khi có khác biệt.

---

## Kiến trúc Đồ thị (StateGraph Topology)

```mermaid
flowchart TD
    START([START]) -->|Off| agy_planner
    START -->|Auto / Always| requirements_context
    requirements_context -->|clear| agy_planner
    requirements_context --> clarify
    clarify -->|ready| agy_planner
    clarify -->|ask| read_requirement
    read_requirement -->|verified| clarify
    read_requirement -->|needs user| question_gate
    question_gate -->|answer| clarify
    agy_planner -->|Epic draft| END
    agy_planner --> human_plan_gate
    human_plan_gate -->|approve / edit / autoApprovePlan| prepare_workspace
    prepare_workspace -->|Real CLI| write_tests --> codex_worker
    prepare_workspace -->|Dry-run| codex_worker
    human_plan_gate -->|reject -> FAILED| END([END])
    codex_worker --> verify_node
    verify_node --> agy_reviewer
    agy_reviewer -->|Approved Dry-run| END
    agy_reviewer -->|Approved Real CLI| prepare_ci --> await_ci
    await_ci -->|failed with log| human_escalation
    await_ci -->|passed| final_gate
    final_gate -->|integrate| END
    await_ci -->|passed without final review| END
    agy_reviewer -->|"REVISE & iteration < maxIterations"| prepare_workspace
    agy_reviewer -->|"BLOCKED or iteration >= maxIterations"| human_escalation
    human_escalation -->|"continue (+extraIterations, guidance, addAllowedFiles)"| prepare_workspace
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
│   └── verifier.ts                # Kiểm tra phạm vi Git, diff và bằng chứng trước khi bàn giao CI
├── persistence/checkpointer.ts    # MemorySaver, SQLite và driver PostgreSQL tùy chỉnh
├── observability/logger.ts        # Structured super-step logger (pretty/json), không nuốt LangGraph interrupt
├── nodes/                         # Làm rõ, lập plan, Worker, xác minh, review và tích hợp
├── graph/
│   ├── routing.ts                 # Conditional routing thuần (ưu tiên kiểm tra APPROVE && verifyResult.passed)
│   └── workflowGraph.ts           # Lắp ráp StateGraph + compile({ checkpointer })
├── index.ts                       # Public TypeScript API exports
├── server.ts                      # HTTP/SSE, khôi phục phiên và hàng đợi Studio
└── cli.ts                         # Single-process interactive CLI (process.loadEnvFile() chỉ ở entrypoint)
web/src/                           # React, canvas workflow và thẻ hành động
scripts/                           # Khởi động Studio, kịch bản Chrome và phép đo
tests/                             # Unit & integration tests bằng Vitest
```

---

## Clarification và bàn giao CI

- Mặc định `STUDIO_CLARIFICATION_MODE=off`. Studio cho chọn Off, Auto hoặc Always cho từng task và bản nháp Epic. Giới hạn mặc định 8 câu, đặt bằng `STUDIO_CLARIFICATION_MAX_ROUNDS`. Auto đang chờ đối chứng thật. Với yêu cầu ít rủi ro cho file .md, .txt hoặc .css, thêm một dòng bắt đầu bằng `AC:` để nêu kết quả có thể kiểm tra. Auto có thể bỏ qua hỏi đáp khi đáp ứng quy tắc này. Subagent chỉ chốt dữ kiện khớp nguồn. Quyết định thiếu căn cứ chuyển đến người dùng.
- Trong Studio, xem lại câu trả lời trước khi sửa. Sửa một câu làm mất hiệu lực các quyết định phụ thuộc phía sau. Khi phục hồi, kiểm tra diff và ID yêu cầu chưa biết kết quả trước khi bấm Resume. Thử lại có thể bị tính phí thêm.
- Duyệt file test trong phạm vi. Worker viết test trước, workflow giữ hash test qua bước triển khai. Real CLI kiểm tra phạm vi Git và chờ bằng chứng CI. Người vận hành push commit được hiển thị trong thẻ CI, đối chiếu SHA, URL job, RED trên base và GREEN với cùng test. Epic cần URL job riêng cho bản tích hợp. Xác nhận thủ công, Studio chưa truy vấn nhà cung cấp CI.
- CI báo lỗi cần có assertion, stack trace hoặc vị trí lỗi cụ thể. Chỉ sửa phần liên quan và chờ CI cho SHA mới. Không chạy suite toàn cục ở local. Với logic phức tạp, API targeted chỉ chấp nhận một file bị ảnh hưởng, giới hạn output và một lần thử lại có giải thích. Nếu chưa rõ nguyên nhân, dừng ngay sau lần lỗi đầu.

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
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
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
| `VERIFY_COMMANDS` | `[]` | Giữ tương thích cấu hình cũ. Real CLI chuyển bộ kiểm thử sang CI. |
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

## 3. Workflow Studio

Dự án đi kèm **Workflow Studio** (React + `@xyflow/react` trong `web/` kết nối trực tiếp tới `src/server.ts` qua HTTP/SSE tại `127.0.0.1:4380`, tùy chỉnh bằng `UI_API_PORT`), hỗ trợ:
- **Workspace Manager:** Chuyển/lưu nhiều workspace ngay trên breadcrumb góc trên trái, duyệt thư mục local trực tiếp trong ứng dụng (`/api/fs/list`), kiểm tra trạng thái Git branch/dirty (`/api/workspaces/inspect`) và cấu hình `verifyCommands` riêng cho từng repo.
- **Per-Agent Model & Effort:** Chọn độc lập `model` (nạp động từ `agy models` & `~/.codex/config.toml` qua `/api/models`, hoặc nhập custom model ID) và `effort` (`none | low | medium | high | xhigh | max`) cho từng vai trò `AGY Planner`, `Codex Worker`, `AGY Reviewer` ngay khi click sub-node tròn trên canvas hoặc qua modal **Models**.
- **Theo dõi & HITL:** Xem đồ thị node real-time, `git diff` đã lọc theo `changedFiles` và duyệt/sửa trực tiếp 2 cổng `interrupt()` ngay trên trình duyệt.

```powershell
# Cài dependencies frontend lần đầu
npm ci --prefix web

# Chạy đồng thời API/SSE bridge (127.0.0.1:4380) + Vite UI (http://127.0.0.1:5173)
npm run ui

# Build production cho UI (server sẽ tự phục vụ web/dist tại http://127.0.0.1:4380)
npm run ui:build
npm run server
```

---

## 4. Điều khiển Workflow Studio

Chọn **New task** để mở bản nháp. Chọn workspace, chế độ Dry-run hoặc Real CLI, giới hạn lượt và model trước khi chạy. Cấu hình của nhiệm vụ đã tạo được lưu riêng. Real CLI cần một Git worktree hợp lệ.

- **Execution** ghim thao tác chờ xử lý phía trên lịch sử. **View plan** hoặc **View review** mở rộng bảng và đưa node liên quan vào giữa canvas. Thu bảng để trở về góc nhìn cũ.
- **Retry +1 iter** chỉ hiện khi reviewer trả về REVISE và đã hết lượt. Nút này giữ nguyên thread và dùng phản hồi gần nhất. Để thay đổi phạm vi, nhập hướng dẫn, số lượt và đường dẫn bổ sung rồi chọn **Continue**. Với BLOCKED, đọc lý do trước khi nhập hướng dẫn.
- **Checks** hiển thị kết quả kiểm tra và diff. **Logs** mở nhật ký. Xóa log trên UI chỉ xóa danh sách sự kiện hiển thị. Lịch sử trong checkpoint và dữ liệu tệp có thể vẫn còn.

### Hàng đợi

Mỗi thư mục gốc Git worktree có một hàng đợi theo thứ tự nhận nhiệm vụ. Các thư mục con cùng worktree dùng chung hàng đợi. Dry-run ngoài Git dùng đường dẫn thư mục thực. Các workspace độc lập có thể chạy đồng thời trong một server. Không chạy nhiều server khác cơ sở dữ liệu trên cùng workspace.

Nhiệm vụ chờ duyệt, chờ hướng dẫn hoặc chờ khôi phục vẫn giữ lượt. DONE tự chuyển sang nhiệm vụ kế. **Cancel queued task** chỉ bỏ nhiệm vụ chưa chạy. Khi tác vụ đang chạy bị dừng, bị từ chối, bị hủy hoặc lỗi, hàng đợi đó tạm dừng. Chọn **View cause**, kiểm tra tệp trong workspace, sau đó chọn **Resume queue** để cho nhiệm vụ kế tiếp chạy. Lệnh này không chạy lại nhiệm vụ đã lỗi.

### Lưu trữ và khởi động lại

Studio lưu snapshot, cấu hình nhiệm vụ, nhật ký, thứ tự hàng đợi và checkpoint LangGraph trong `~/.agy-codex/studio.sqlite` (Windows dùng `%USERPROFILE%\.agy-codex\studio.sqlite`). Có thể đặt `STUDIO_DB_PATH` đến tệp cục bộ ngoài repo. Chỉ một server sở hữu tệp tại một thời điểm. Sao lưu sau khi tắt server. Khi nâng cấp từ bản MemorySaver, hoàn tất các phiên cũ trước khi dừng server vì không thể nhập lại phiên chỉ nằm trong RAM.

Cơ sở dữ liệu chứa nội dung công việc, câu lệnh kiểm tra, log và diff dưới dạng không mã hóa. Giữ quyền truy cập trong tài khoản cá nhân. Không nhập bí mật vào prompt hay lệnh kiểm tra. Chỉ chạy server trong môi trường local tin cậy. Nếu thay đổi chính sách CLI giữa hai lần chạy, kiểm tra lại cấu hình trước khi tạo nhiệm vụ mới.

1. Khởi động lại bằng cùng đường dẫn SQLite. Nhiệm vụ đang chờ quyết định sẽ trở về bước đó. Hàng đợi khôi phục theo workspace.
2. Nếu thấy **Workflow interrupted**, kiểm tra tiến trình cũ đã thoát. Chọn **View changes** để xem bước, tệp thay đổi và diff so với HEAD. Với repo chưa có commit, xem các thay đổi đã stage và chưa stage. File chưa theo dõi chỉ có bản xem trước giới hạn. Tệp đã sửa sẵn có thể chứa cả thay đổi từ trước.
3. Chọn **Resume from checkpoint** sau khi kiểm tra. Nếu Studio cảnh báo lượt gọi chưa rõ kết quả, Resume xác nhận thử lại và có thể phát sinh chi phí. Nếu thay đổi sau khi xem, chọn **Refresh changes**. Khi HEAD đổi, workspace sai, có file ngoài phạm vi, thiếu mốc hoặc tiến trình cũ chưa thoát, kiểm tra thủ công trước khi thử lại. **Abort** giữ nguyên các tệp và tạm dừng hàng đợi.
4. Checkpoint lưu trạng thái và mã băm, không phải bản sao hoàn chỉnh của tệp. Ứng dụng không tự commit hay hoàn tác. Không thể xác minh mọi tiến trình con đã tự tách khỏi tiến trình gốc.

CLI độc lập vẫn mặc định dùng bộ nhớ. Để dùng SQLite với CLI, đặt `CHECKPOINTER_PROVIDER=sqlite` và `CHECKPOINTER_CONNECTION_STRING` trỏ đến tệp khác. PostgreSQL cần truyền driver vào `createCheckpointer`.

## 5. Kiểm thử trên CI

Push hoặc mở PR để chạy `.github/workflows/ci.yml` gồm lint, format, typecheck, build, bộ kiểm thử đầy đủ và Chrome.

Kịch bản trình duyệt dùng server cổng ngẫu nhiên, SQLite tạm và adapter mô phỏng, kể cả khi kiểm tra nhãn Real CLI. Ảnh nằm trong `dist/`. Để tự kiểm tra Retry, chọn Dry-run, Scenario escalate, Max 1 iter, duyệt kế hoạch rồi bấm Retry hai lần. Kết quả là DONE 3/3 trên cùng thread.

### Phân tích phạm vi khi lập kế hoạch

Với CLI thật và Studio Real CLI, Plan Gate hiển thị các đường dẫn có liên quan và lý do chọn. Danh sách này chỉ để tham khảo. Quyền ghi vẫn theo `allowedFiles` của plan đã duyệt. Khi có cảnh báo yêu cầu xem lại, mở **View plan**, đối chiếu caller, test, phạm vi ghi rồi sửa, duyệt hoặc từ chối. Thiếu file chỉ định hoặc import cục bộ liên quan chưa giải được sẽ yêu cầu quyết định ngay cả lúc bật tự duyệt.

Tìm kiếm dựa trên Git index trong thư mục đã chọn, tên và ký hiệu JS/TS, import tương đối cùng alias trong `tsconfig.json` tại đó. Tối đa 4.000 file nguồn, 128 KiB mỗi file, 8 MiB nội dung và ba bước phụ thuộc. Kết quả là gợi ý tĩnh, có thể thiếu import động, cấu hình kế thừa hoặc caller nằm ngoài thư mục đã chọn. Mở từ gốc repo khi thay đổi nhiều module. Bộ thu thập chỉ gửi metadata đường dẫn và lý do vào prompt. Studio Dry-run và CLI Dry-run tự duyệt bỏ qua phân tích thực tế.

Sau restart, mở lại task đang chờ để xem thông tin đã lưu. Nếu thiếu ngữ cảnh trong phiên cũ, kiểm tra thủ công hoặc tạo task mới.

### Kiểm tra bắt buộc và duyệt bằng chứng

Đặt `STUDIO_GATES` trong môi trường tin cậy của server hoặc CLI trước khi tạo task Real CLI. Tên các job dùng để đối chiếu khi bàn giao CI. Ví dụ cho repo TypeScript có thư mục web

```powershell
$env:STUDIO_GATES='{"checks":[{"name":"Types","command":"npm run typecheck"},{"name":"Unit","command":"npm test"},{"name":"Build","command":"npm run build"},{"name":"Web","command":"npm run ui:build","paths":["web/"]}],"manual":[]}'
```

- Cấu hình pipeline tại repo đích để thực thi các job đã khai báo.
- Dùng `manual:[2]` hoặc thêm `[manual]` trước tiêu chí để yêu cầu ghi bằng chứng tại Action Card. Chọn **Run checks again** để kiểm tra lại mà không gọi worker. Khi chạy CLI, nhập `confirm` và mô tả kiểm tra, `recheck` hoặc `abort`. Xem từng kết quả trong Checks.
- Thiếu lệnh, vi phạm phạm vi hoặc lệnh tự thay đổi code sẽ khóa duyệt. Kiểm tra file, khôi phục thủ công nếu thích hợp và chạy lại Verify. Đổi chính sách thì tạo task mới. Giữ nguyên cấu hình cho lần chạy đang chờ khi restart. Không đặt khóa truy cập trong lệnh hoặc bằng chứng.
- Cấu hình `VERIFY_COMMANDS` cũ được giữ để tương thích. Real CLI luôn chuyển kiểm thử toàn cục sang CI. Dry-run dùng dữ liệu mô phỏng.

### Worktree Git riêng cho task

Để bật cho task Real CLI mới, đặt `STUDIO_WORKTREES` thành một thư mục riêng bên ngoài mọi repo trước khi khởi động server hoặc CLI. Cần nhánh local có ít nhất một commit. Không đặt trong thư mục đồng bộ giữa các máy. Mỗi task tạo branch `studio/…` từ HEAD khi đến lượt. Xác nhận nếu muốn tiếp tục mà bỏ qua file chưa commit. Không tự sao chép file cấu hình riêng, bí mật hay thư mục phụ thuộc. Hàng đợi vẫn gắn với workspace gốc.

Trong Activity, mở Worktree để xem đường dẫn, commit gốc, nhánh và dung lượng file lúc checkout. Lưu cùng DB và thư mục để khôi phục. Nếu worktree bị đổi nhánh, di chuyển, hoặc khởi tạo chưa hoàn tất, dừng và kiểm tra `git worktree list`. Đưa về đúng trạng thái trước khi Resume, hoặc giữ thư mục để kiểm tra và tạo task mới. Sau khi kết thúc, **Remove clean worktree** yêu cầu xác nhận, chỉ dọn cây sạch do Studio tạo và giữ lại branch. Thư mục còn file ignored, dữ liệu chưa lưu hoặc task cần phục hồi sẽ không được dọn tự động.

Tùy chọn `STUDIO_NPM_CI=true` chỉ dùng với repo tin cậy có package-lock.json tại thư mục chạy. Khi bật, chạy `npm ci --ignore-scripts --no-audit --no-fund` trong worktree trước khi lập kế hoạch. Script test cần hỗ trợ `PORT=0` và dùng `STUDIO_TASK_DATA` cho dữ liệu riêng. Cache npm dùng thư mục riêng bên cạnh worktree. Dữ liệu phụ này được giữ lại khi dọn worktree. Git worktree không cách ly tài nguyên hệ thống hay dịch vụ dùng chung. Tắt biến cho task mới để quay về quy trình cũ.

### Review toàn bộ thay đổi

Khi bật `STUDIO_GATES`, tab Checks liệt kê từng phần theo file, trạng thái Git, vị trí và kết quả. Bản diff rút gọn chỉ dùng để xem nhanh. Mỗi phần tối đa 24.000 ký tự hoặc giới hạn thấp hơn từ `MAX_DIFF_CHARS`. Tính chi phí thêm một lượt reviewer cho từng phần và một lượt tổng hợp. Tổng ngân sách tự động là 64 phần và 1 MiB. File nhị phân, lỗi đọc hoặc vượt ngân sách cần người duyệt trực tiếp tại worktree và ghi bằng chứng trong Confirm checks.

Sau gián đoạn, xem lại thay đổi trước khi tiếp tục. Nếu phiên bản file khác, Verify và review được chạy lại. Kết quả thiếu hoặc mã phần không khớp sẽ ngăn phê duyệt. Chỉ thay đổi `STUDIO_GATES` cho lượt mới. Chưa tự tích hợp code ở bước review.

### Duyệt cuối và tích hợp cục bộ

Chỉ bật `STUDIO_FINAL_REVIEW=true` khi đã có `STUDIO_WORKTREES` và `STUDIO_GATES` trên repo thử nghiệm đáng tin cậy. Để tắt, kết thúc các lượt đang dở rồi bỏ cờ cho lượt mới. Tự duyệt plan không cấp quyền tích hợp. Dry-run vẫn là mô phỏng. Khi tắt duyệt cuối, DONE ở Real CLI vẫn cần xác nhận CI và không tự cập nhật nhánh đích.

- Studio chuẩn bị commit bằng index tạm với đúng file đã duyệt. Studio kiểm tra phạm vi Git trên bản ứng viên ở thư mục có hậu tố `-candidate-…`. Đối chiếu kết quả CI trên đúng SHA ứng viên trước khi duyệt cuối. Cần Git hỗ trợ `merge-tree --write-tree` để dựng lại khi nhánh đích có commit mới. Đổi lịch sử hoặc có xung đột thì dừng để xử lý trên một task mới. Diff ứng viên trên 1 MiB phải tách nhỏ.
- Xem nhánh đích, diff, kết quả test và ghi chú thủ công. **Request changes** cần hướng dẫn và vẫn tuân thủ giới hạn iter. **Reject** giữ worktree. Nếu file hoặc HEAD đổi, chọn **Recheck** để kiểm tra và duyệt lại. CLI tương ứng dùng `revise`, `reject`, `recheck`. Chỉ **Integrate locally** hoặc `integrate` mới cho phép cập nhật nhánh đích sạch theo fast-forward đến đúng SHA. Không chạy tác vụ Git khác trên nhánh trong khi xác nhận.
- Khi server dừng đột ngột, khởi động lại với cùng DB và cấu hình, xem thay đổi và đối chiếu SHA trước khi phục hồi. Nếu đã tích hợp, Studio đối chiếu HEAD và commit cha. Trường hợp không rõ, giữ nguyên worktree, checkpoint và khóa `refs/studio-locks/`, kiểm tra lịch sử Git trước khi xử lý. CLI mặc định lưu checkpoint trong bộ nhớ. Giữ các thư mục ứng viên để đối chiếu, xem `git worktree list` và dọn thủ công sau khi chắc chắn không cần khôi phục. Muốn đảo thay đổi đã tích hợp, tạo một task revert để review riêng. Không push hay deploy.

### Epic và phụ thuộc

Khi bật duyệt cuối, mở **Epics** trong Studio. Nhập mục tiêu rồi chọn **Propose tasks with AGY** để gọi Planner trên repo sạch. Hoặc nhập trực tiếp JSON. Xem lại trước khi chọn **Confirm and queue tasks**. Mỗi mục có một thread riêng. Phạm vi file và các tiêu chí được phân công vẫn bắt buộc khi sửa plan hoặc retry. Số trong `criteria` của từng task bắt đầu từ 1. Mỗi tiêu chí chung phải có ít nhất một task nhận.

```json
{
  "id": "billing-1", "slots": 1,
  "criteria": ["Invoice API stays compatible"],
  "tasks": [
    {"key":"A","task":"Update schema","depends":[],"files":["schema.ts"],"resources":["db"],"criteria":[1]},
    {"key":"B","task":"Update API","depends":["A"],"files":["api.ts"],"resources":["db"],"criteria":[1]}
  ]
}
```

- Đề xuất mặc định dùng thứ tự bước của Planner. Sửa `depends` trước khi xác nhận để chạy các nhánh độc lập. Giới hạn 50 task. Giữ cùng ID và nội dung khi gửi lại. Đổi ID cho một Epic khác.
- Chỉ đặt `slots: 2` khi dự án có môi trường test tách biệt. Các task phải có file và tài nguyên không trùng nhau. Danh sách tài nguyên trống sẽ chạy tuần tự. Dùng tên chung cho dịch vụ, cổng, cache và dữ liệu có thể xung đột. Người vận hành chịu trách nhiệm khai báo đầy đủ.
- Khi lỗi, mở **View cause**, xem diff và lịch sử. **Resume queue** mở lại hàng đợi. Task khác đã lưu checkpoint tiếp tục từ đó. Sau restart dùng quy trình phục hồi có xem lại thay đổi. **Replace failed task** tạo thread sửa lỗi giữ nguyên phạm vi, liên kết lại các task còn chờ. Task phụ thuộc chỉ chạy khi các commit tiền nhiệm thuộc lịch sử nhánh đích. Tích hợp lần lượt và chọn **Recheck** nếu nhánh tiến lên.
- Với từng task con, cung cấp URL job CI riêng cho Epic trên cùng SHA ứng viên. Cấu hình job tổng thể ở CI của repo đích. Nếu đặt `STUDIO_EPIC_CHECK`, đối chiếu mục Epic trong danh sách kiểm tra. Sau task cuối, xác nhận kết quả trên SHA tích hợp. Khi thất bại, Epic chưa hoàn tất và hàng đợi tạm dừng. Kiểm tra lỗi rồi tạo thay đổi sửa qua quy trình duyệt. Để quay lại chạy tuần tự, dùng task đơn lẻ hoặc Epic một vị trí. Không thay cấu hình của run đang dở.

### Quy tắc của từng dự án

Khai báo nguồn được phép theo thư mục Git gốc thực tế của từng repo. Ví dụ PowerShell dùng đường dẫn tuyệt đối trên máy của bạn.

```powershell
$env:STUDIO_RULES='[{"root":"C:/Workspace/billing","sources":[{"path":"AGENTS.md"},{"path":"docs/architecture.md","scope":"src/ui"},{"path":"docs/adr/001.md"},{"path":"tests/invoice.test.ts","scope":"src/billing"}]}]'
```

- Giới hạn 16 file, tổng 48.000 byte. Chỉ dùng file text trong commit hiện tại của nhánh nguồn. Chỉ định file an toàn cho cả ba tác nhân và cho lưu checkpoint. Tránh tài liệu có bí mật. Phạm vi tính từ Git root, đối chiếu đường dẫn trong task và plan. Tài liệu có dòng `Status: superseded`, `Status: deprecated`, `Status: obsolete`, `Status: retired` hoặc `@inactive` bị loại. Xem **Project rules** ở bảng phải để biết phiên bản.
- Mỗi dòng `@require client=public-api` biểu diễn ràng buộc bắt buộc. Hai giá trị khác nhau cho cùng khóa sẽ chặn. Nội dung tự do cần người duyệt. Không có lệnh từ tài liệu nào được đăng ký làm lệnh kiểm tra. Workspace bật quy tắc luôn cần duyệt plan. Sửa xung đột ngoài task, commit tài liệu đã duyệt, chọn **Reload rules** rồi xem lại plan. Nếu chính worker đã sửa nguồn, kiểm tra diff và tách thay đổi tài liệu thành quy trình duyệt khác. **Propose a project lesson** tạo bản nháp trong cùng workspace, không sao chép log và không tự chạy.
- Ví dụ bổ sung vào danh sách checks của `STUDIO_GATES` một mục `{"name":"UI boundary","command":"node C:/Workspace/Dev/agy-codex-langgraph/scripts/check-boundaries.mjs src/ui src/storage"}`. Cấu hình CI chạy script đáng tin nằm ngoài phạm vi ghi của worker. Script kiểm tra import trực tiếp trong JS/TS theo đường dẫn tương đối hoặc từ Git root. Cần lệnh riêng cho alias, import động tính lúc chạy và ngôn ngữ khác.
- Chỉ thay đổi STUDIO_RULES cho run mới. Khi phục hồi cần cùng cấu hình. Gỡ biến sau khi các run cũ kết thúc để quay lui.

### Ngân sách, báo cáo và lịch sử

Ví dụ cấu hình trước khi chạy Studio bằng PowerShell

```powershell
$env:STUDIO_BUDGET='{"task":{"calls":8,"ms":600000},"epic":{"calls":40}}'
$env:STUDIO_RETENTION_DAYS='30'
```

- `calls` tính cả lần gọi lại do sai schema. `ms` cộng thời gian các bước agent, Verify và tích hợp đã đo. `tokens` và `usd` là giới hạn tùy chọn. Nếu thiếu dữ liệu ở giới hạn đang dùng, luồng sẽ dừng trước lượt gọi tiếp theo. Giới hạn kiểm tra giữa các lượt gọi. Một lệnh đã chạy có thể vượt ngân sách trước khi trả thông tin. Ngân sách chung của Epic bao gồm các lượt làm rõ và lập bản nháp cha được liên kết.
- Khi chạm hạn mức, kiểm tra báo cáo và chọn Stop run hoặc cập nhật hạn mức của người vận hành, khởi động lại với cùng SQLite rồi chọn Recheck budget. CLI mặc định lưu trong bộ nhớ. Tránh khởi chạy lại lệnh đang ghi khi chưa đối chiếu thay đổi.
- Chọn Runs hoặc Checks rồi Export JSON. API `GET /api/runs/<threadId>/report` xuất số liệu tổng hợp. Giá chỉ tính khi có model, chi phí USD và phiên bản giá từ phần metadata của adapter. Thiếu mẫu thì tổng tương ứng là null. Không dùng kết quả mô phỏng để dự toán chi phí thực.
- Lịch sử mặc định 50 lượt mỗi trang. API hỗ trợ `queueId`, `before` dạng ISO UTC, `limit` từ 1 đến 100 và `offset`. Hàng đợi hoạt động độc lập với trang đang xem. Run cũ không có sự kiện đo chi tiết.
- Mặc định giữ lịch sử ít nhất 30 ngày. Sau đó có thể chọn Delete saved history trong Runs và xác nhận để xóa cả checkpoint của run đã kết thúc. Không tự dọn. Run còn chờ, đang chặn hàng đợi, thuộc Epic hoặc còn worktree được bảo vệ. Trước khi dọn, đóng Studio để SQLite hoàn tất ghi và sao lưu DB. Thử phục hồi trên một **bản sao** tại đường dẫn khác qua STUDIO_DB_PATH. Dùng cùng cấu hình và kiểm tra trạng thái trước khi Resume.
- Thử tải trong job CI trên DB tạm bằng `$env:STUDIO_LOAD_TEST='1'` rồi `npm run test:studio`. Kết quả lưu tại `dist/acceptance/phase8/load.json`. Các kịch bản hồi quy trình duyệt dùng server riêng trong lúc server thử tải phục vụ các lượt đọc nền.
