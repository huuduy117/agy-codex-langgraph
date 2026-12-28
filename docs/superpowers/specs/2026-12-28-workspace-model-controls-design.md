# Thiết kế Ngắn gọn: Workspace Manager & Per-Agent Model/Effort Controls

- **Ngày:** 2026-12-28
- **Dự án:** `C:\Workspace\Dev\agy-codex-langgraph`
- **Trạng thái:** Approved
- **Phạm vi:** Mở rộng backend local HTTP/SSE bridge (`src/server.ts`), adapter factory/graph và Lunation React Flow UI (`web/`) để quản lý nhiều workspace làm việc và tinh chỉnh độc lập `model` + `effort` cho 3 agent (`AGY Planner`, `Codex Worker`, `AGY Reviewer`).

---

## 1. Mục tiêu & Ngữ cảnh

### Intent & Why
Ở v1, `repoPath` chỉ là một ô text ẩn khi bật `Dry-run`, `verifyCommands` cố định toàn cục qua `.env`, và `AGY_MODEL` / `AGY_EFFORT` / `CODEX_MODEL` / `CODEX_EFFORT` không thể đổi trên UI (đồng thời Planner và Reviewer dùng chung một instance `AgyAdapter`). Nâng cấp này cho phép người dùng chuyển/thêm workspace cục bộ kèm kiểm tra Git + cấu hình lệnh verify theo từng repo, và tinh chỉnh riêng model/effort cho từng agent trước mỗi lượt chạy mà vẫn giữ nguyên thẩm mỹ gọn gàng kiểu Lunation.

### Thực tế CLI đã kiểm chứng trên máy
- `agy.EXE models` xuất danh sách tab-separated `id\tDisplay Name` (23 model khả dụng: `gemini-4-neon-*`, `gemini-4-carbon-*`, `gemini-helium-*`, `gemini-4-hydrogen-*`, `gemini-pro-orchestrator*`, `claude-opus-5-5-*`, `claude-sonnet-5-5-*`).
- `agy.EXE --effort` nhận `none | low | medium | high | xhigh | max`.
- `codex.exe` nhận `-m/--model` và `--effort`; mặc định local nằm trong `~/.codex/config.toml` (`model = "gpt-6.3-astra"`, `model_reasoning_effort = "medium"`).

### Non-Goals & Constraints
- Không mở truy cập mạng ngoài: mọi endpoint mới (`/api/fs/list`, `/api/workspaces/inspect`, `/api/models`) chỉ chạy trên server bind `127.0.0.1`.
- Giữ tương thích ngược 100% cho CLI (`src/cli.ts`), `createWorkflowGraph()` và toàn bộ 59 test hiện tại.
- Không nhồi 6 dropdown cố định vào composer; giữ bố cục 4 vùng Lunation sạch, phẳng và tối giản.

---

## 2. Phương án Đã Chọn

1. **Workspace Picker:** Chọn **In-app Folder Browser modal + nhập path trực tiếp** qua `GET /api/fs/list` và `POST /api/workspaces/inspect`, lưu danh sách workspace vào `localStorage`. Loại bỏ Windows native `FolderBrowserDialog` vì dễ kẹt focus cửa sổ và không kiểm thử tự động được trên browser headless.
2. **Agent Model & Effort UX:** Chọn **gắn trực tiếp vào 3 sub-node tròn trên canvas (Inspect tab) + nút mở nhanh popover/modal cấu hình 3 agent từ composer**, thay vì đặt cố định 6 select vào đáy Studio panel làm phá tỷ lệ Lunation.

---

## 3. Thiết kế Chi tiết

### 3.1 Backend
- **`src/server/workspaceService.ts`:**
  - `listDirectoryEntries(targetPath?)`: liệt kê ổ đĩa (Windows) hoặc thư mục con kèm cờ `isGitRepo` (kiểm tra sự tồn tại của `.git`), trả `{ currentPath, parentPath, drives, entries }`.
  - `inspectWorkspace(targetPath)`: kiểm tra tồn tại/thư mục, chạy `git rev-parse` + `git status --porcelain=v1 -uall -z` để lấy `isGitRepo`, `gitRoot`, `branch`, `dirtyCount`, đọc `package.json` để gợi ý `suggestedVerifyCommands`.
- **`src/server/modelCatalog.ts`:**
  - Schema chuẩn `EffortLevelSchema` (`none | low | medium | high | xhigh | max`), `AgentRuntimeConfigSchema`, `RunAgentConfigsSchema`.
  - `parseAgyModelsOutput(stdout)` & `parseCodexConfigToml(raw)`.
  - `createModelCatalogService(...)`: gọi `agy models` có timeout + cache in-memory + fallback an toàn; đọc `~/.codex/config.toml` + danh sách Codex dự phòng.
- **Adapter Factory & Graph (`src/adapters/types.ts`, `src/adapters/factory.ts`, `src/graph/workflowGraph.ts`):**
  - Thêm `PerAgentOverrides` vào `CreateAdaptersOptions`, cho phép khởi tạo `agy` (Planner), `agyReviewer` (Reviewer độc lập khi cấu hình khác Planner), và `codex` (Worker) với `model` & `effort` riêng.
  - `WorkflowGraphDeps` thêm optional `agyReviewer?: AgyAdapter` (fallback về `deps.agy`).
- **HTTP Bridge (`src/server.ts`):**
  - Thêm `GET /api/models` (`?refresh=1`), `GET /api/fs/list`, `POST /api/workspaces/inspect`.
  - Mở rộng `GET /api/health` trả thêm `agyModel`, `agyEffort`, `codexModel`, `codexEffort`.
  - Mở rộng `POST /api/runs` nhận `agentConfigs` và `verifyCommands`; fail-fast `400` nếu `dryRun === false` và `repoPath` không tồn tại / không phải thư mục; lưu `agentConfigs` và `verifyCommands` hiệu lực vào `RunSnapshot`.

### 3.2 Frontend (`web/src/`)
- **`WorkspaceSwitcher.tsx` + `FolderBrowserModal.tsx`:**
  - Gắn ngay trên breadcrumb góc trên trái (`Workspace / AGY · Codex Flow`), hiển thị tên repo active + branch/dirty indicator.
  - Lưu danh sách workspace (`id`, `name`, `repoPath`, `verifyCommands`) trong `localStorage`, hỗ trợ chuyển nhanh, thêm bằng nhập path hoặc duyệt thư mục in-app, kiểm tra Git + gợi ý verify commands, sửa `verifyCommands` riêng cho từng workspace và xóa workspace.
- **`AgentConfigControls.tsx` + `StudioPanel.tsx` + `WorkflowCanvas.tsx`:**
  - Lưu `agentConfigs` (`agyPlanner`, `codexWorker`, `agyReviewer`) vào `localStorage`.
  - Cho chọn model từ danh sách động `/api/models` **hoặc nhập tên model tùy chỉnh**, kèm dropdown `Effort` (`Default | none | low | medium | high | xhigh | max`) và nút làm mới danh sách model.
  - Chỉnh trực tiếp khi click từng sub-node tròn trên canvas (tab `Inspect`) hoặc mở bảng nhanh **Agents** từ composer / nút Settings ở rail trái.
  - 3 sub-node tròn trên canvas hiển thị rõ nhãn model + effort đang hiệu lực.
