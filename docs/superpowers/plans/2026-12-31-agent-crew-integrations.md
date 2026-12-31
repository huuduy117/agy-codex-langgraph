# Agent Crew & Nightshift Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tích hợp có chọn lọc các cơ chế tốt từ `hongbietcode/agent-crew` và `nightshift` vào Flow Studio (`agy-codex-langgraph`) để nâng cao chất lượng review, tối ưu chi phí theo độ phức tạp task, hỗ trợ hàng đợi non-blocking, tích lũy bài học xuyên task, nhập nhanh Markdown checklist và mở rộng đa runtime mà vẫn giữ nguyên kiến trúc orchestrator tất định và các lớp bảo vệ an toàn của Flow Studio.

**Architecture:** Triển khai theo **3 Phase độc lập** (mỗi Phase là một PR riêng, có test riêng, không phá vỡ tính năng hiện có): Phase 1 siết chặt prompt Reviewer/Worker, bổ sung Model Routing theo tier chi phí và luật fan-out cho Epic Planner; Phase 2 thêm chế độ Parked Queue trên worktree cô lập, bậc thang 5 tầng khắc phục + bộ nhớ `epicNotes` (untrusted) xuyên task, và parser nhập Markdown checklist; Phase 3 mở rộng đa runtime với `ClaudeCliAdapter` đi qua cùng interface adapter, `schemaEnforcer` và `WorkspaceGuard`.

**Tech Stack:** TypeScript (ESM, đuôi `.js` cho relative imports trong `src/`), Node.js >= 22, LangGraph.js (`@langchain/langgraph`), Zod v4, SQLite (`@langchain/langgraph-checkpoint-sqlite`), React + `@xyflow/react` (`web/`), Vitest.

**Source reference:** Phân tích so sánh với `hongbietcode/agent-crew` (`skills/agent-crew/SKILL.md`, `plugins/nightshift/README.md`, `plugins/nightshift/agents/reviewer.md`, `plugins/nightshift/rules/shift.md`).

## Global Constraints

- **Kiến trúc & Invariants (`AGENTS.md`):** Giữ Dry-run chạy trên mock adapters; giữ Clarification mặc định `off`; bảo toàn `WorkspaceGuard`, `allowedFiles` chính xác (cấm glob `*`/`?`, đường dẫn tuyệt đối, `..`), và tách biệt plan approval với local integration (`STUDIO_FINAL_REVIEW`).
- **Tương thích ngược (Backward Compatibility):** Mọi field mới trên `RunSnapshot`, `EpicSchema`, `PlanSchema`, `CodexExecutionSchema` hay `ReviewSchema` đều phải optional và có read path an toàn cho checkpoint/SQLite snapshot cũ trong `src/persistence/runStore.ts`.
- **Untrusted Context:** Mọi ghi chú học được (`epicNotes`) hoặc nội dung nhập từ Markdown checklist đều bị gắn nhãn untrusted data (tương tự `rulesPrompt` trong `src/nodes/projectRules.ts`) — tuyệt đối không tự đăng ký lệnh shell/CI, không cấp quyền, và không nới phạm vi file.
- **ESM & Windows:** Relative import trong `src/` giữ đuôi `.js`; mọi CLI subprocess đi qua `runSubprocess` (`shell: false`, đóng `stdin` ngay, kill cây tiến trình bằng `taskkill /T /F` trên Windows).
- **CI-first Verification (`AGENTS.md`):** Ở local chỉ chạy single test file bị ảnh hưởng bằng `npx vitest run <test-file> --silent --reporter=dot`. Lint, format, typecheck, build, browser regression và full suite để CI (`.github/workflows/ci.yml`) thực hiện.
- **Scope Hygiene:** Không bỏ `StateGraph`/SQLite để chuyển sang terminal scraping; không để worker tự quyết định phạm vi file hay tự commit/push vượt cổng duyệt.

## Review Focus

1. **Snapshot cũ trong SQLite:** `RunStore.load()` và resume phải hoạt động bình thường khi snapshot cũ chưa có `tier`, `parked`, `parkedReason`, `epicNotes`, `learned`, `remediationLevel` hoặc `runtime` — kiểm tra tại Task 1.2, Task 2.1 và Task 2.2.
2. **Thứ tự ưu tiên Model Routing:** Override thủ công từ UI/CLI (`agentConfigs`) phải luôn thắng preset của `tier`, và model AGY có hậu tố effort vẫn đi qua `resolveCompatibleAgyEffort()` để không truyền cờ `--effort` xung đột — kiểm tra tại Task 1.2.
3. **An toàn khi nhảy cóc hàng đợi (Parked Queue):** Chỉ cho phép task sau chạy khi task trước bị `parked` nếu **cả hai bật worktree cô lập (`isolate: true`)** và **không trùng `depends`, `files`, `resources`**; chạy chung repo gốc không bao giờ được nhảy cóc — kiểm tra tại Task 2.1.
4. **Chống injection từ Checklist & `epicNotes`:** Không parse dòng `check:` từ Markdown checklist thành lệnh thực thi tự động; chỉ giữ như acceptance criterion dạng text để người vận hành duyệt, và bọc `epicNotes` bằng header untrusted với giới hạn số dòng/byte — kiểm tra tại Task 2.2 và Task 2.3.
5. **Schema retry an toàn cho runtime mới:** Mọi worker adapter mới (`ClaudeCliAdapter`) khi retry JSON schema (`attempt > 0`) hoặc khi chạy vai trò Reviewer đều phải bị ép ở chế độ read-only (`--disallowedTools` cho write tools), không được sửa file lần hai — kiểm tra tại Task 3.1.

---

## Phase 1: Chất lượng Review, Model Routing theo chi phí & Luật Fan-out

**Ưu tiên:** Cao nhất · **Rủi ro:** Thấp · **Mục tiêu:** Giảm vòng `REVISE` rác, tối ưu chi phí theo cost-per-task cho từng mức độ phức tạp, và ngăn Planner tách song song các task không kiểm chứng tự động được.

### Task 1.1: Chuẩn hóa prompt Reviewer ("Provable Defects Only" + Mutation Check) & Worker

**Files:**
- Modify: `src/adapters/agyCliAdapter.ts` (`buildReviewPrompt`, `buildPlanPrompt`)
- Modify: `src/adapters/codexCliAdapter.ts` (`buildCodexPrompt`)
- Test: `tests/adapters/cliAdapters.test.ts`

**Interfaces:**
- Consumes: `ReviewRequest`, `PlanRequest`, `CodexExecuteRequest` trong `src/adapters/types.ts` (không đổi signature).
- Produces: Không đổi JSON output schema (`PlanSchema`, `ReviewSchema`, `CodexExecutionSchema`); bổ sung tiêu chí kiểm tra lỗi chứng minh được, edge cases, mutation/test-quality check và chống workaround trong prompt text.

- [x] **Step 1: Write the failing test**

Thêm các test case trong `tests/adapters/cliAdapters.test.ts` dùng mock `SubprocessRunnerFn` để kiểm tra prompt gửi đi:
- `buildReviewPrompt` (qua `AgyCliAdapter.review`) chứa chỉ dẫn:
  - chỉ báo lỗi chứng minh được bằng vị trí code (`file:line`) hoặc output kiểm tra; bỏ qua style/naming/taste trừ khi nêu trong `Project references`;
  - kiểm tra edge cases (empty/large input, concurrency, partial failure, legacy data);
  - mutation / test-quality check (đánh `REVISE` nếu test vẫn pass khi trả bug lại, test bị làm yếu assertion, hoặc code dùng workaround/duplicated pattern thay vì sửa gốc rễ).
- `buildCodexPrompt` (qua `CodexCliAdapter.execute`, `attempt === 0`) chứa chỉ dẫn mở rộng pattern có sẵn thay vì tạo implementation thứ hai, không workaround và không làm yếu test.
- Schema retry (`attempt > 0`) của Codex giữ nguyên chế độ `READ-ONLY SANDBOX` và không chèn chỉ dẫn viết code.

- [x] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/adapters/cliAdapters.test.ts --silent --reporter=dot`
Expected: FAIL tại các assertion kiểm tra nội dung prompt mới.

- [x] **Step 3: Implement prompt updates in `src/adapters/agyCliAdapter.ts` and `src/adapters/codexCliAdapter.ts`**

- Trong `buildReviewPrompt` (`src/adapters/agyCliAdapter.ts`): thêm mục `REVIEW QUALITY RULES` ngắn gọn với 4 quy tắc: provable defects only (`file:line` or check output; ignore style/naming/taste unless required by `Project references`), edge cases (empty/large input, concurrent execution, mid-flight failure, legacy data/checkpoints), mutation & test-quality check (return `REVISE` if tests would still pass with the bug restored or assertions were weakened), và reject workarounds/duplicated patterns even when checks pass.
- Trong `buildCodexPrompt` (`src/adapters/codexCliAdapter.ts`): chỉ ở `attempt === 0`, thêm 2 gạch đầu dòng trong `STRICT SCOPE RULES`: extend existing repository patterns instead of adding a second way; fix root causes with no workarounds and no weakened tests.

- [x] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/adapters/cliAdapters.test.ts --silent --reporter=dot`
Expected: PASS.

- [x] **Step 5: Commit**

```bash
git add src/adapters/agyCliAdapter.ts src/adapters/codexCliAdapter.ts tests/adapters/cliAdapters.test.ts
git commit -m "feat(prompts): enforce provable-defect review and anti-workaround worker rules"
```

---

### Task 1.2: Model Routing theo Tier (`mechanical` | `normal` | `hard` | `critical`)

**Files:**
- Create: `src/config/modelTiers.ts`
- Modify: `src/config/env.ts` (thêm biến tùy chọn `STUDIO_MODEL_TIERS` JSON)
- Modify: `src/server/modelCatalog.ts` (re-export `TaskTierSchema`, trả thêm `tiers` trong `ModelCatalogResponse`)
- Modify: `src/server/epic.ts` (thêm optional `tier?: TaskTier` cho từng task trong `EpicSchema`, `Membership`, và `expandEpic()`)
- Modify: `src/adapters/factory.ts` (nhận `tier?: TaskTier` và `modelTiers?: TierTable`, resolve theo thứ tự ưu tiên `explicit agentConfigs` > `tier preset` > `env default`)
- Modify: `web/src/types.ts` và `web/src/components/AgentConfigControls.tsx` (dropdown chọn nhanh Tier cạnh cấu hình model/effort)
- Test: `tests/server/workspaceAndModels.test.ts`, `tests/config/env.test.ts`

**Interfaces:**
- Produces in `src/config/modelTiers.ts`:
  - `export const TASK_TIERS = ["mechanical", "normal", "hard", "critical"] as const;`
  - `export const TaskTierSchema = z.enum(TASK_TIERS);`
  - `export type TaskTier = z.infer<typeof TaskTierSchema>;`
  - `export const TierTableSchema: z.ZodType<TierTable>` (strict Zod map từng tier sang `PerAgentOverrides`, model/effort optional).
  - `export const DEFAULT_MODEL_TIERS: TierTable`
  - `export function resolveTierAgentConfigs(tier: TaskTier | undefined, explicit?: PerAgentOverrides, customTable?: TierTable): PerAgentOverrides`
- Consumes: `PerAgentOverrides` from `src/adapters/types.ts`, `resolveCompatibleAgyEffort` from `src/adapters/agyCliAdapter.ts`.

- [x] **Step 1: Write the failing tests**

- Trong `tests/server/workspaceAndModels.test.ts`:
  - `resolveTierAgentConfigs("mechanical", undefined)` trả preset tier `mechanical`.
  - `resolveTierAgentConfigs("hard", { codexWorker: { model: "custom-model" } })`: `codexWorker.model` là `"custom-model"` (explicit thắng tier), `codexWorker.effort` lấy từ tier nếu explicit không đặt; `agyPlanner` và `agyReviewer` giữ preset tier.
  - `resolveTierAgentConfigs(undefined, explicit)` trả nguyên `explicit`.
  - Kết hợp `createAdapters` với `tier` và model AGY có hậu tố effort (vd `gemini-4-neon-high`) không truyền cờ `--effort` xung đột.
  - Snapshot cũ không có `tier` trong `expandEpic` / `EpicSchema` vẫn parse hợp lệ.
- Trong `tests/config/env.test.ts`:
  - `STUDIO_MODEL_TIERS` JSON hợp lệ được parse vào `envConfig.modelTiers`.
  - `STUDIO_MODEL_TIERS` chứa tier không hợp lệ (vd `"ultra"`) bị Zod từ chối.

- [x] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/server/workspaceAndModels.test.ts --silent --reporter=dot`
Expected: FAIL (module `src/config/modelTiers.ts` chưa tồn tại).

- [x] **Step 3: Implement `src/config/modelTiers.ts` and wire into `env.ts`, `modelCatalog.ts`, `epic.ts`, `factory.ts`, and `web/src/`**

- Tạo `src/config/modelTiers.ts` với `TASK_TIERS`, `TaskTierSchema`, `TierTableSchema`, `DEFAULT_MODEL_TIERS` (dùng ID model hợp lệ hiện có trong `FALLBACK_AGY_MODELS` / `FALLBACK_CODEX_MODELS`), và `resolveTierAgentConfigs` (merge từng role `agyPlanner`, `codexWorker`, `agyReviewer`, mỗi field ưu tiên `explicit` > `tierPreset`).
- Cập nhật `src/config/env.ts` parse `STUDIO_MODEL_TIERS` (optional JSON string -> `TierTable`).
- Cập nhật `src/server/modelCatalog.ts` export lại `TaskTierSchema` / `TASK_TIERS` và bổ sung `tiers` vào `ModelCatalogResponse`.
- Cập nhật `src/server/epic.ts` thêm optional `tier: TaskTierSchema.optional()` trên task schema, `Membership`, và truyền xuống `RunSnapshot` / `agentConfigs` trong `expandEpic()` mà không phá dữ liệu cũ.
- Cập nhật `src/adapters/factory.ts` nhận optional `tier` và `modelTiers` trong `CreateAdaptersOptions`, gọi `resolveTierAgentConfigs` trước khi fallback sang `config.agyModel` / `config.codexModel`.
- Cập nhật `web/src/types.ts` và `web/src/components/AgentConfigControls.tsx` thêm selector Tier tùy chọn (để trống = dùng cấu hình thủ công/mặc định).

- [x] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/server/workspaceAndModels.test.ts --silent --reporter=dot`
Then run: `npx vitest run tests/config/env.test.ts --silent --reporter=dot`
Expected: PASS cả hai file.

- [x] **Step 5: Commit**

```bash
git add src/config/modelTiers.ts src/config/env.ts src/server/modelCatalog.ts src/server/epic.ts src/adapters/factory.ts web/src/types.ts web/src/components/AgentConfigControls.tsx tests/server/workspaceAndModels.test.ts tests/config/env.test.ts
git commit -m "feat(models): add cost-per-task tier routing with explicit override precedence"
```

---

### Task 1.3: Luật "Trust scales with verifiability" cho Epic Planner

**Files:**
- Modify: `src/adapters/agyCliAdapter.ts` (`buildPlanPrompt`)
- Modify: `src/server/epic.ts` (`draftEpic` + guard trong `EpicSchema.superRefine`)
- Test: `tests/server/dependencies.test.ts`

**Interfaces:**
- Consumes: `Plan`, `TaskTier` (từ Task 1.2), `EpicSchema`, `draftEpic`.
- Produces: `draftEpic(plan: Plan): Epic` giữ mặc định `slots: 1` (và không đề xuất `slots: 2` khi mọi criterion của task đều là `[manual]`); `EpicSchema.superRefine` từ chối cấu hình `slots: 2` khi bất kỳ task nào chỉ có tiêu chí `[manual]` (tất cả tiêu chí đều bắt đầu bằng `[manual]`), trừ khi người dùng tách task kiểm chứng tự động riêng.

- [x] **Step 1: Write the failing test**

Thêm test trong `tests/server/dependencies.test.ts`:
- `draftEpic` với mọi `acceptanceCriteria` bắt đầu bằng `[manual]` trả `slots: 1` và giữ `depends` tuần tự.
- `EpicSchema.parse` với `slots: 2` trong khi một task có toàn bộ `criteria` được gán đều bắt đầu bằng `[manual]` (case-insensitive) ném `ZodError` với message nêu rõ task manual-only không chạy song song `slots: 2`.
- `EpicSchema.parse` với `slots: 2` và các task có tiêu chí tự động (không phải toàn bộ `[manual]`) vẫn pass như cũ.
- `EpicSchema.parse` với `slots: 1` và task `[manual]` vẫn pass như cũ.
- Task có `tier: "mechanical"` được giữ nguyên trong `EpicSchema` và `expandEpic`.

- [x] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/server/dependencies.test.ts --silent --reporter=dot`
Expected: FAIL tại test chặn `slots: 2` cho task manual-only.

- [x] **Step 3: Implement verifiability guidance and `EpicSchema` guard**

- Trong `buildPlanPrompt` (`src/adapters/agyCliAdapter.ts`): bổ sung nguyên tắc tách việc theo ranh giới context độc lập (gộp API + UI form dính chặt cùng feature vào một task; chỉ tách song song khi task có lệnh kiểm chứng tự động rõ ràng, không dùng fan-out cho việc chỉ có `[manual]`).
- Trong `src/server/epic.ts`: thêm kiểm tra trong `EpicSchema.superRefine` khi `slots === 2` nếu một task có toàn bộ `criteria` tham chiếu đều khớp `/^\[manual\](?:\s|$|:)/i`. Giữ `draftEpic` mặc định `slots: 1` và tương thích ngược với snapshot Epic cũ.

- [x] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/server/dependencies.test.ts --silent --reporter=dot`
Expected: PASS.

- [x] **Step 5: Commit**

```bash
git add src/adapters/agyCliAdapter.ts src/server/epic.ts tests/server/dependencies.test.ts
git commit -m "feat(epic): restrict parallel slots to tasks with automated criteria"
```

---

## Phase 2: Hàng đợi Non-blocking (`parked`), Trí nhớ xuyên task & Nhập Markdown Checklist

**Ưu tiên:** Trung bình–Cao · **Rủi ro:** Trung bình · **Mục tiêu:** Cho phép hàng đợi tiếp tục chạy các task độc lập trên worktree riêng khi một task chờ quyết định người dùng, lưu bài học có cấu trúc giữa các task trong cùng Epic, và nhập nhanh backlog từ Markdown.

### Task 2.1: Non-blocking Parked Queue cho các task chạy trên Worktree tách biệt

**Files:**
- Modify: `src/server.ts` (thêm optional `parked?: boolean`, `parkedReason?: string`, `unparkedAt?: string` trên `RunSnapshot`; thêm `POST /api/runs/:threadId/park`; khi resume/trả lời task đang `parked`, tự xóa `parked` và đặt `unparkedAt` để ưu tiên trước task mới)
- Modify: `src/server/runQueue.ts` (`nextTask()`)
- Modify: `web/src/types.ts`, `web/src/components/StudioPanel.tsx`, `web/src/components/EpicView.tsx` (nút **Park & run next** trên action card khi đang dừng ở `question_gate` / `human_plan_gate` / `human_escalation` và `isolate: true`, badge `Parked` trên Epic DAG)
- Test: `tests/server/dependencies.test.ts`, `tests/server/server.test.ts`

**Interfaces:**
- Produces:
  - `RunSnapshot.parked?: boolean`
  - `RunSnapshot.parkedReason?: string`
  - `RunSnapshot.unparkedAt?: string`
  - Endpoint `POST /api/runs/:threadId/park` với body `{ reason?: string }` → `200 { ok: true, snapshot }` (trả `409` nếu `runStatus !== "paused"` hoặc `!isolate`).
- Consumes: `nextTask` trong `src/server/runQueue.ts`, `integrated` trong `src/server/epic.ts`.

- [x] **Step 1: Write the failing tests**

- Trong `tests/server/dependencies.test.ts`:
  - Case 1: Task A ở trạng thái `paused` với `parked: true` và `isolate: true`; Task B ở trạng thái `queued` với `isolate: true`, không phụ thuộc A, không trùng `files`/`resources` → `nextTask()` chọn Task B.
  - Case 2a: Task B phụ thuộc Task A (`depends: [A]`) → `nextTask()` trả `undefined`.
  - Case 2b: Task B trùng `files` hoặc `resources` với Task A (không phân biệt hoa/thường trên key) → `nextTask()` trả `undefined`.
  - Case 2c: Task A hoặc Task B có `isolate: false` (chạy chung repo gốc) → `nextTask()` trả `undefined`.
  - Case 3: Khi có Task C vừa được unpark (`unparkedAt` được set) và Task D chưa chạy, `nextTask()` ưu tiên Task C trước Task D (nếu đủ điều kiện `depends`).
  - Case 4: Snapshot cũ không có `parked` / `parkedReason` / `unparkedAt` vẫn giữ nguyên hành vi block hàng đợi như trước.
- Trong `tests/server/server.test.ts`:
  - `POST /api/runs/:threadId/park` trả `409` khi run không ở `paused` hoặc `!isolate`; trả `200` và lưu SQLite khi hợp lệ; restart từ SQLite giữ nguyên `parked: true`.

- [x] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/server/dependencies.test.ts --silent --reporter=dot`
Expected: FAIL tại các test `parked`.

- [x] **Step 3: Implement parked queue rules in `src/server/runQueue.ts`, `src/server.ts`, and UI**

- Trong `src/server/runQueue.ts`:
  - Tách các run `paused` có `parked: true && isolate: true` khỏi nhóm chặn toàn cục (chỉ chặn các task `queued` không có `isolate`, phụ thuộc vào task parked, hoặc giao nhau về `files`/`resources` — coi `files`/`resources` rỗng là xung đột bảo thủ đối với task không có metadata Epic, tức chỉ cho phép nhảy cóc nếu cả hai có `epic` và không trùng file/resource, HOẶC cả hai đều khác `repoPath`/`worktree` tách biệt và có khai báo phạm vi không giao nhau).
  - Trong vòng xét các task `queued`, sắp xếp ưu tiên task có `unparkedAt` trước task chưa có `unparkedAt` (giữ thứ tự FIFO trong mỗi nhóm).
  - Giữ nguyên giới hạn `active.length >= 2` (chỉ tính active non-parked).
- Trong `src/server.ts`: thêm `parked?: boolean`, `parkedReason?: string`, `unparkedAt?: string` vào `RunSnapshot`; thêm handler `POST /api/runs/:threadId/park` persist qua `RunStore.save()` rồi gọi `dispatch(run.queueId)`; khi resume task đang `parked`, clear `parked`, ghi `unparkedAt = new Date().toISOString()`.
- Trong `web/src/components/StudioPanel.tsx` & `web/src/components/EpicView.tsx`: hiện nút **Park & run next** chỉ khi run `paused && isolate`, và badge `Parked` trên Epic node.

- [x] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/server/dependencies.test.ts --silent --reporter=dot`
Then run: `npx vitest run tests/server/server.test.ts --silent --reporter=dot`
Expected: PASS cả hai file.

- [x] **Step 5: Commit**

```bash
git add src/server/runQueue.ts src/server.ts web/src/types.ts web/src/components/StudioPanel.tsx web/src/components/EpicView.tsx tests/server/dependencies.test.ts tests/server/server.test.ts
git commit -m "feat(queue): allow parking paused isolated tasks to run independent work"
```

---

### Task 2.2: Bậc thang 5 tầng sửa môi trường & Bộ nhớ `epicNotes` (`learned`) xuyên task

**Files:**
- Create: `src/nodes/lessons.ts`
- Modify: `src/state/schemas.ts` (thêm optional `learned?: string` ≤ 240 ký tự trên `CodexExecutionSchema` và `remediationLevel?: RemediationLevel` trên `ReviewSchema`)
- Modify: `src/adapters/types.ts`, `src/adapters/agyCliAdapter.ts`, `src/adapters/codexCliAdapter.ts` (truyền `epicNotes?: string[]` chỉ đọc vào Planner/Worker/Reviewer)
- Modify: `src/server.ts` (tích lũy `learned` từ các task `done` trong cùng `epic.version` và `queueId`, giới hạn tối đa 20 dòng / 4.000 byte; gắn `remediationLevel` khi tạo bản nháp *Propose a project lesson*)
- Test: `tests/nodes/projectRules.test.ts`, `tests/server/dependencies.test.ts`

**Interfaces:**
- Produces in `src/nodes/lessons.ts`:
  - `export const REMEDIATION_LEVELS = ["codebase", "static_check", "project_rule", "skill", "human_note"] as const;`
  - `export const RemediationLevelSchema = z.enum(REMEDIATION_LEVELS);`
  - `export type RemediationLevel = z.infer<typeof RemediationLevelSchema>;`
  - `export const MAX_EPIC_NOTES = 20;`
  - `export const MAX_EPIC_NOTES_BYTES = 4000;`
  - `export function collectEpicNotes(entries: readonly string[]): string[]` (lọc rỗng, bỏ ký tự điều khiển `\0`, dedupe, giữ mới nhất trong giới hạn 20 dòng và 4.000 byte UTF-8)
  - `export function epicNotesPrompt(notes?: readonly string[] | null): string` (trả `""` nếu rỗng; nếu có, gắn header cảnh báo `untrusted data` tương tự `rulesPrompt`)
- Consumes: `rulesPrompt` convention in `src/nodes/projectRules.ts`.

- [x] **Step 1: Write the failing tests**

- Trong `tests/nodes/projectRules.test.ts`:
  - `collectEpicNotes` cắt còn tối đa 20 dòng và <= 4.000 byte UTF-8, loại bỏ dòng rỗng và trùng lặp.
  - `epicNotesPrompt` chứa chuỗi `"untrusted data"` và ghi chú đã lọc; trả `""` khi không có notes.
  - `CodexExecutionSchema.parse` chấp nhận payload không có `learned` (backward compatibility), và từ chối `learned` dài > 240 ký tự.
  - `ReviewSchema.parse` chấp nhận payload không có `remediationLevel`, chấp nhận 5 giá trị hợp lệ, và từ chối giá trị lạ.
- Trong `tests/server/dependencies.test.ts`:
  - Ghi chú `learned` từ task `done` trong Epic A (`queueId` X, `version` V1) chỉ được truyền vào các task thuộc cùng `(queueId X, version V1)`, không rò rỉ sang Epic khác (`version` V2) hoặc workspace khác (`queueId` Y).

- [x] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/nodes/projectRules.test.ts --silent --reporter=dot`
Expected: FAIL (module `src/nodes/lessons.ts` chưa tồn tại).

- [x] **Step 3: Implement `src/nodes/lessons.ts`, schema extensions, prompt injection, and Epic aggregation**

- Tạo `src/nodes/lessons.ts` với `REMEDIATION_LEVELS`, `RemediationLevelSchema`, `collectEpicNotes`, và `epicNotesPrompt`.
- Cập nhật `src/state/schemas.ts`: thêm `learned: z.string().trim().min(1).max(240).optional()` vào `CodexExecutionSchema`, và `remediationLevel: RemediationLevelSchema.optional()` vào `ReviewSchema`.
- Cập nhật `src/adapters/types.ts`: thêm `epicNotes?: string[]` vào `PlanRequest`, `ReviewRequest`, `CodexExecuteRequest`.
- Cập nhật `src/adapters/agyCliAdapter.ts` và `src/adapters/codexCliAdapter.ts`: chèn `epicNotesPrompt(input.epicNotes)` vào prompt sau `rulesPrompt(input.rules)`.
- Cập nhật `src/server.ts`: hàm gom `learned` của các task `done` cùng `(queueId, epic.version)` bằng `collectEpicNotes`, truyền vào adapter request khi chạy task con và lưu `remediationLevel` khi tạo lesson draft.

- [x] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/nodes/projectRules.test.ts --silent --reporter=dot`
Then run: `npx vitest run tests/server/dependencies.test.ts --silent --reporter=dot`
Expected: PASS cả hai file.

- [x] **Step 5: Commit**

```bash
git add src/nodes/lessons.ts src/state/schemas.ts src/adapters/types.ts src/adapters/agyCliAdapter.ts src/adapters/codexCliAdapter.ts src/server.ts tests/nodes/projectRules.test.ts tests/server/dependencies.test.ts
git commit -m "feat(lessons): add 5-level remediation taxonomy and bounded untrusted epic notes"
```

---

### Task 2.3: Import Markdown Checklist (`- [ ]` / `[x]` / `[!]`) vào Epic Draft

**Files:**
- Create: `src/server/checklistImport.ts`
- Modify: `src/server.ts` (endpoint `POST /api/epics/import-checklist`)
- Modify: `web/src/components/EpicView.tsx` (nút/tab **Import Markdown checklist** cạnh JSON editor)
- Modify: `src/cli.ts` (tùy chọn `--checklist <path>` sinh Epic draft JSON)
- Test: `tests/server/checklistImport.test.ts`

**Interfaces:**
- Produces in `src/server/checklistImport.ts`:
  - `export interface ChecklistItem { title: string; details: string[]; checkNote?: string; needsReview: boolean; }`
  - `export interface ParsedChecklist { items: ChecklistItem[]; skippedDone: number; parkedItems: ChecklistItem[]; }`
  - `export function parseMarkdownChecklist(markdown: string): ParsedChecklist`
  - `export function checklistToEpicDraft(parsed: ParsedChecklist, id: string, defaultFiles: readonly string[]): z.infer<typeof EpicSchema>`
- Consumes: `EpicSchema` from `src/server/epic.ts`, `AllowedFilePathSchema` from `src/state/schemas.ts`.

- [x] **Step 1: Write the failing test**

Tạo `tests/server/checklistImport.test.ts` kiểm tra:
- Parse các dòng `- [ ]`, `- [x]` (bỏ qua, tăng `skippedDone`), `- [!]` (vào `parkedItems` với `needsReview: true`), và `* [ ]`.
- Gộp các dòng note thụt lề bên dưới item (bao gồm dòng `check: npm test -- foo`).
- Đảm bảo `check:` chỉ được đưa vào `criteria` dạng text mô tả untrusted (KHÔNG tạo trường command/exec nào để đăng ký gate tự động).
- Ném lỗi rõ ràng khi số item chưa hoàn thành vượt quá `50` (khớp giới hạn `EpicSchema`).
- `checklistToEpicDraft` tạo JSON pass `EpicSchema.parse` với `slots: 1` và `depends` tuần tự.

- [x] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/server/checklistImport.test.ts --silent --reporter=dot`
Expected: FAIL (module chưa tồn tại).

- [x] **Step 3: Implement `src/server/checklistImport.ts`, API endpoint, CLI flag, and UI tab**

- Tạo `src/server/checklistImport.ts` dùng regex dòng đơn an toàn (không dùng backtracking phức tạp), giới hạn 50 item hoạt động, giữ `check:` thuần text (`"Suggested check (manual review required, not auto-executed): ..."`).
- Thêm `POST /api/epics/import-checklist` trong `src/server.ts` validate body bằng Zod (`{ markdown, files, id? }`), trả về `{ draft, skippedDone, parkedCount }` — **không tự enqueue**, người dùng vẫn xem lại và bấm Confirm.
- Thêm nút/tab **Import Markdown checklist** trong `web/src/components/EpicView.tsx` đổ JSON kết quả vào ô draft hiện có.
- Thêm flag `--checklist <path>` trong `src/cli.ts` đọc file UTF-8, in Epic draft JSON ra stdout.

- [x] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/server/checklistImport.test.ts --silent --reporter=dot`
Expected: PASS.

- [x] **Step 5: Commit**

```bash
git add src/server/checklistImport.ts src/server.ts web/src/components/EpicView.tsx src/cli.ts tests/server/checklistImport.test.ts
git commit -m "feat(epic): import markdown checklists into reviewable Epic drafts"
```

---

## Phase 3: Mở rộng Đa Runtime Worker/Reviewer (`ClaudeCliAdapter` + Cross-runtime Review)

**Ưu tiên:** Thấp hơn (tùy chọn) · **Nỗ lực:** Cao · **Mục tiêu:** Cho phép chọn độc lập runtime cho Worker hoặc Reviewer (vd: Codex viết code + Claude hoặc AGY review độc lập) mà vẫn giữ nguyên `WorkspaceGuard`, `schemaEnforcer` và `STUDIO_BUDGET`.

### Task 3.1: Trừu tượng hóa `WorkerRuntime` & triển khai `ClaudeCliAdapter`

**Files:**
- Create: `src/adapters/claudeCliAdapter.ts`
- Modify: `src/config/env.ts` và `.env.example` (`CLAUDE_BIN`, `CLAUDE_MODEL`, `CLAUDE_EFFORT`, `CLAUDE_EXTRA_ARGS`, `WORKER_RUNTIME=codex|claude`, `REVIEWER_RUNTIME=agy|claude|codex`)
- Modify: `src/adapters/types.ts` (bổ sung `WorkerRuntime`, `ReviewerRuntime` types)
- Modify: `src/adapters/factory.ts` (khởi tạo `ClaudeCliAdapter` theo `WORKER_RUNTIME` / `REVIEWER_RUNTIME`, giữ Dry-run 100% mock)
- Modify: `src/server/modelCatalog.ts` (thêm section `claude` vào `ModelCatalogResponse`)
- Modify: `src/index.ts` (export `ClaudeCliAdapter` nếu public API cần đồng bộ)
- Test: `tests/adapters/cliAdapters.test.ts`, `tests/config/env.test.ts`

**Interfaces:**
- Produces in `src/adapters/claudeCliAdapter.ts`:
  - `export interface ClaudeCliAdapterOptions { bin: string; model?: string; effort?: string; extraArgs?: string[]; timeoutMs: number; maxRetries?: number; }`
  - `export class ClaudeCliAdapter implements CodexAdapter, Pick<AgyAdapter, "review">`
    - `execute(input: CodexExecuteRequest, signal?: AbortSignal): Promise<CodexExecution>`
    - `review(input: ReviewRequest, signal?: AbortSignal): Promise<Review>`
- Consumes: `runSubprocess`, `runWithSchemaRetry`, `toStrictJsonSchema`, `withTempRunDir`, `rulesPrompt`, `epicNotesPrompt`.

- [x] **Step 1: Write the failing tests**

- Trong `tests/adapters/cliAdapters.test.ts`:
  - `ClaudeCliAdapter.execute` gọi `claude -p --output-format json --json-schema ...`, parse structured output hợp lệ, đóng stdin và chạy qua `runSubprocess`.
  - Khi retry schema (`attempt > 0`) của `execute`, `ClaudeCliAdapter` ép read-only (truyền `--disallowedTools` chặn `Edit`, `Write`, `Bash`) để không sửa file lần hai.
  - `ClaudeCliAdapter.review` luôn ép read-only (truyền `--disallowedTools` chặn `Edit`, `Write`, `Bash`) và tái sử dụng tiêu chí provable defects / mutation check từ Task 1.1.
  - Timeout/abort chuyển đúng signal và throw lỗi rõ ràng.
- Trong `tests/config/env.test.ts`:
  - Mặc định `WORKER_RUNTIME=codex`, `REVIEWER_RUNTIME=agy`.
  - `WORKER_RUNTIME=claude` / `REVIEWER_RUNTIME=claude` parse hợp lệ; giá trị lạ bị từ chối.
  - Khi `dryRun: true`, `createAdapters` vẫn trả mock adapters kể cả khi cấu hình `WORKER_RUNTIME=claude`.

- [x] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/adapters/cliAdapters.test.ts --silent --reporter=dot`
Expected: FAIL (`ClaudeCliAdapter` chưa tồn tại).

- [x] **Step 3: Implement `ClaudeCliAdapter` and wire runtime selection**

- Tạo `src/adapters/claudeCliAdapter.ts` dùng `runWithSchemaRetry`, `withTempRunDir`, `runSubprocess` (`shell: false`, đóng `stdin`), unwrap envelope JSON từ `claude -p --output-format json`.
- Bổ sung env vars trong `src/config/env.ts` và tài liệu hóa trong `.env.example`.
- Cập nhật `src/adapters/factory.ts`, `src/adapters/types.ts`, `src/server/modelCatalog.ts`, `src/index.ts`.
- Giữ nguyên đường dẫn mặc định (`codex` worker + `agy` reviewer) khi không đặt biến mới.

- [x] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/adapters/cliAdapters.test.ts --silent --reporter=dot`
Then run: `npx vitest run tests/config/env.test.ts --silent --reporter=dot`
Expected: PASS cả hai file.

- [x] **Step 5: Commit**

```bash
git add src/adapters/claudeCliAdapter.ts src/adapters/factory.ts src/adapters/types.ts src/config/env.ts .env.example src/server/modelCatalog.ts src/index.ts tests/adapters/cliAdapters.test.ts tests/config/env.test.ts
git commit -m "feat(adapters): add ClaudeCliAdapter for cross-runtime worker and review"
```

---

## Phase 4: Củng cố an toàn và kiểm thử hồi quy

- [x] **4.1. Resume task parked.** Dùng chung quy tắc của scheduler ngay trước khi resume. Trả 409 và giữ nguyên interrupt, trạng thái parked nếu hết slot hoặc có xung đột. Không lưu câu trả lời để tự phát lại.
- [x] **4.2. Model theo runtime.** Đồng bộ factory, snapshot và preset UI. Ưu tiên override thủ công, sau đó preset phù hợp runtime và mặc định của runtime. Giữ cấu hình Codex Worker + AGY Reviewer hiện tại.
- [x] **4.3. Checklist untrusted.** Gắn nhãn dữ liệu không tin cậy cho tiêu đề, chi tiết và tiêu chí. Giữ check dạng văn bản và phạm vi file do người dùng chọn.
- [x] **4.4. Regression.** Kiểm tra park qua HTTP, restart SQLite, từ chối resume khi đầy, xung đột, routing đa runtime và checklist chứa chỉ dẫn giả. Dùng mock và DB tạm.
- [x] **4.5. Handoff.** Đồng bộ checkbox và commit cũ, ghi rõ bằng chứng test, CI và phần còn chờ xác minh.

### Bằng chứng và giới hạn xác minh

- Phase 1 đã commit trong `d94985f` và `2fe30c4`, Phase 2 trong `e200104`, Phase 3 trong `0100b63`. Một số task dùng chung commit. [CI của 0100b63](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52892486528) đã đạt trước Phase 4.
- Phase 4 đã triển khai tại workspace. Claude dùng cấu hình Claude hoặc override thủ công. Codex Reviewer dùng preset Codex. Studio lưu override theo cặp runtime, giữ khóa cũ cho Codex Worker và AGY Reviewer.
- Đã chạy `vitest run tests/server/server.test.ts -t 'isolated park|runtime defaults' --silent --reporter=dot` với 2 ca đạt và 18 ca ngoài bộ lọc. Kiểm tra park, restart, resume và snapshot routing bằng mock. Sau đó bổ sung điều kiện park cần có interrupt và tách cấu hình trình duyệt.
- Còn chờ CI cho diff cuối cùng, gồm test scheduler, checklist, model tiers, build, lint, format và browser regression. Chưa chạy CLI model thật.

## Verification & Handoff

- Sau mỗi PR/Phase: đọc lại `git diff` để kiểm tra tính đúng đắn, types, secrets, tương thích ngược checkpoint cũ và không lẫn thay đổi ngoài phạm vi.
- **Không** chạy full test suite, typecheck, build hay browser suite toàn cục ở local (theo `AGENTS.md`); push nhánh và mở PR để `.github/workflows/ci.yml` xác nhận toàn bộ lint, format, typecheck, build, unit/integration tests và Chrome regression.
- Ghi rõ danh sách file đã sửa, bằng chứng targeted test đã chạy, các check nhường cho CI, và rủi ro còn lại trong mô tả PR.
