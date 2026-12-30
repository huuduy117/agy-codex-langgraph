# Tích hợp /grill-me vào AGY Planner trong Workflow Studio

Kế hoạch ngày 30/12/2026 · Chưa triển khai · Áp dụng cho Studio, CLI, task đơn và Epic.

## Mục tiêu và quyết định thiết kế

Giảm số quyết định nghiệp vụ bị Planner tự suy diễn. AGY đặt câu hỏi cho một subagent chuyên trách đã đọc codebase và yêu cầu. Chỉ chuyển câu chưa đủ căn cứ cho người dùng. LangGraph giữ lịch sử trả lời, quyết định khi nào được lập plan và lưu trạng thái chờ. Người dùng có thể kiểm tra mỗi tiêu chí của plan bắt nguồn từ yêu cầu nào.

**Điểm chưa xác minh quan trọng nhất** là bản AGY CLI đang cài có nhận đúng skill `/grill-me` trong chế độ không tương tác, trả JSON theo schema và tiếp tục đúng cuộc trao đổi qua nhiều lượt hay không. Giai đoạn 1 phải trả lời bằng thử nghiệm thật. Không đánh dấu tích hợp thành công nếu chỉ có kết quả mock.

### Hiện trạng cần giữ

- `src/adapters/agyCliAdapter.ts` dùng chung `buildArgs` với `--disable-slash-commands` cho Planner và Reviewer. Giữ cờ ở cả hai đường hiện hữu. Chỉ adapter làm rõ được gọi đúng một skill cố định.
- `src/nodes/agyPlannerNode.ts` đang thu thập impact và ghép tiêu chí Epic. Chuyển phần thu thập lên trước bước hỏi đáp, dùng lại cùng kết quả cho Planner. Bảo toàn cảnh báo thiếu context và ràng buộc của Epic.
- `src/graph/workflowGraph.ts` có hai lối tới Planner, từ START và sau project_rules. Cả hai cần đi qua cùng điểm quyết định. Khi quy tắc thay đổi, kiểm tra lại những quyết định bị ảnh hưởng.
- `POST /api/epics/plan` trong `src/server.ts` gọi AGY trực tiếp. Phải đưa lượt đề xuất Epic vào quy trình lưu trạng thái và đo ngân sách ở giai đoạn 5.
- Giữ `PlanSchema` hiện tại cho đầu ra cuối cùng. Đặc tả là dữ liệu có phiên bản riêng. Không cho câu trả lời tự cấp quyền, mở rộng allowedFiles, thay lệnh Verify hoặc tự duyệt tích hợp.

### Chế độ đề xuất

| Chế độ | Hành vi | Khi thiếu skill |
|---|---|---|
| Off | Giữ đường lập plan hiện tại, không gọi bước làm rõ | Hoạt động như cũ |
| Auto | Dùng context và quy tắc để bỏ qua task đơn giản, đầy đủ. Khi còn quyết định quan trọng, gọi skill | Nếu cần hỏi, dừng và giải thích cách xử lý |
| Always | Luôn gọi skill ít nhất một lần. Cho phép kết luận đã đủ thông tin mà không ép người dùng trả lời câu thừa | Dừng trước Planner |

Mặc định hệ thống giữ Off trong thời gian triển khai. Chọn Auto mặc định cho workspace thí điểm sau khi qua giai đoạn 6. Run cũ thiếu cấu hình tiếp tục dùng Off. Dry-run dùng kịch bản mô phỏng có nhãn rõ. Người dùng muốn tiếp tục khi thiếu skill có thể tạo run mới ở Off. Không tự đổi chế độ.

Khi cần người dùng, mỗi lượt hiện một câu, 2–4 lựa chọn khi phù hợp và ô nhập tự do. Cho phép câu chỉ nhập văn bản nếu không có lựa chọn đáng tin. Mặc định tối đa 8 câu gửi tới subagent, kể cả câu phải chuyển cho người dùng. Chuyển tiếp cùng câu không tính thêm lượt. Hiển thị số lượt đã dùng trên giới hạn, không dự đoán tổng số câu. Mọi lần gọi model, kể cả sửa JSON sai, đều tính ngân sách. Chỉ worker tiêu thụ iteration triển khai.

```mermaid
flowchart TD
  S[Task hoặc yêu cầu Epic] --> R[Quy tắc và context]
  R --> M{Chế độ và mức độ rõ}
  M -->|Off hoặc Auto đủ rõ| P[AGY Planner]
  M -->|Cần phân tích| G[AGY /grill-me]
  G --> Q{Kết quả hợp lệ}
  Q -->|Còn câu hỏi| X[Subagent đọc yêu cầu và repo]
  X -->|Có bằng chứng hợp lệ| G
  X -->|Thiếu hoặc mâu thuẫn| H[Chờ người dùng]
  H -->|Trả lời hoặc sửa| G
  Q -->|Đủ dữ liệu| T[Chốt phiên bản đặc tả]
  T --> P
  Q -->|Hết hạn mức hoặc lỗi| B[Chờ xử lý]
  B -->|Được phép tiếp tục| G
  P --> A[Duyệt plan hoặc xác nhận Epic]
  A -->|Task được duyệt| D[Viết test trước theo AC]
  D --> E[Implement và tự review diff]
  E --> F[Bàn giao cho người dùng push hoặc tạo PR]
  F --> J[Chờ CI đúng commit]
  J -->|Đạt| V[Review và duyệt cuối]
  J -->|Lỗi| L[Chờ log lỗi cụ thể]
  L -->|Có bằng chứng| K[Sửa đúng nguyên nhân]
  K --> E
```

### Một subagent chịu trách nhiệm trả lời Clarification

- Chọn một phiên chỉ đọc cho từng task. Ưu tiên phiên đã phân tích đúng requirement, module bị tác động, callers và test liên quan ở cùng revision. Nếu không có phiên phù hợp, khởi tạo đúng một phiên từ context đã thu thập. Không gọi nhiều agent để bỏ phiếu. Ghi lý do chọn, kiểm tra độ phù hợp bằng nguồn dẫn và làm mới khi context đổi.
- Cấp cho phiên này yêu cầu gốc, quyết định đã duyệt, đặc tả Epic liên quan, project rules, tài liệu, mã và test có liên quan. Tìm thêm trong repo khi thiếu bằng chứng. Tách phiên khỏi AGY đặt câu hỏi, Worker và Reviewer. Không cấp quyền sửa file, duyệt plan, chạy lệnh tùy ý hay đọc workspace khác.
- Tự trả lời về hành vi hiện có hoặc yêu cầu đã xác nhận bằng trích dẫn cụ thể. Yêu cầu mới có thể chủ đích thay đổi hành vi cũ. Không dùng test cũ để bác bỏ yêu cầu mới. Khi cần quyết định sản phẩm chưa có nguồn, gặp xung đột chưa giải quyết hoặc phải thay đổi quyền, chuyển đúng câu đó lên Action Card kèm đề xuất và lý do.
- Ví dụ, subagent có thể dẫn `src/nodes/codexWorkerNode.ts` để giải thích lúc nào iteration tăng. Nếu chưa có quyết định về việc tự động mua thêm lượt khi hết ngân sách, subagent không được tự đồng ý.

### Shift-left và chính sách giao kiểm thử cho CI

Áp dụng cho cả sáu giai đoạn triển khai và workflow đích, kể cả CLI, Studio, Epic, subagent, Worker, Reviewer, Verify, Retry và Resume. Quy tắc này ưu tiên hơn chỉ dẫn chạy test trong plan cũ. Trạng thái Off chỉ tắt Clarification.

1. **Trước coding** — Xác định AC, ví dụ đầu vào, kết quả quan sát được, ca biên, test liên quan và job CI chịu trách nhiệm. Viết test trước cho thay đổi hành vi. Refactor thuần giữ test mô tả hành vi. Ghi cách kiểm tra phù hợp cho tài liệu và thay đổi thị giác.
2. **Local mặc định** — Chỉ đọc code và diff, tự rà cú pháp, type, import, phạm vi, nguy cơ regression và test đã viết. Giữ kiểm tra Git, diff, allowedFiles và quy tắc workspace. Không chạy compiler, build, lint, format, suite hay browser test toàn dự án. Không chạy lệnh gián tiếp qua script, hook, wrapper hoặc agent khác để né giới hạn.
3. **Ngoại lệ duy nhất** — Chỉ khi logic phức tạp cần xác nhận nhanh, ghi lý do và chọn đúng một file bị ảnh hưởng. Dùng runner đã có với đường dẫn chính xác, không glob, thư mục, watch, fallback toàn suite hoặc tự cài dependency. Ví dụ với Vitest đã cài, `vitest run --silent --reporter=dot <file.test.ts>`, kiểm tra bộ lọc chỉ khớp file đó trước khi dùng. Với ESLint dùng `eslint --quiet <file.ts>`. Giới hạn cả stdout và stderr đưa vào context tối đa 30 dòng đã lọc, bảo toàn exit code.
4. **Max Retry = 1** — Tối đa một lần chạy đầu và một lần chạy lại cho cùng kiểm tra trong task. Nếu lần đầu thất bại chưa rõ nguyên nhân, dừng ngay và báo file, lỗi ngắn, điều còn thiếu. Chỉ chạy lại một lần khi nguyên nhân rõ và đã sửa. Nếu vẫn lỗi, dừng. RED dự kiến của test nhắm đích cũng tiêu thụ lần đầu, GREEN là lần cuối. Không reset bằng Retry +1 iter, đổi agent, đổi lệnh hoặc restart.
5. **Bàn giao** — Liệt kê file sửa, tóm tắt thay đổi, nêu kiểm tra đã thực hiện hoặc chưa chạy, đề xuất `git add -- <file...>`, `git commit -m "<tóm tắt>"` và `git push -u origin <nhánh>`. Nhắc rà phần đã stage. Không tự commit, push hay tạo PR. Nếu repo chỉ chạy CI trên PR, ghi rõ bước mở PR.
6. **CI** — Chạy lint, kiểm tra format, typecheck, build, full suite, Chrome và các bài hồi quy trong pipeline sau push hoặc PR. Nếu runner hỗ trợ, chạy test mới trên mã gốc trong checkout tách biệt để xác nhận RED đúng assertion, sau đó GREEN trên commit đề xuất với cùng test. Lỗi hạ tầng không phải RED. Nếu thiếu bằng chứng RED, ghi rõ chỉ viết test trước, không tuyên bố đã chứng minh chu kỳ TDD. Không bắt buộc push riêng commit test.
7. **Chờ kết quả** — Phân biệt `awaiting_ci` với pass. Chỉ chấp nhận bằng chứng job bắt buộc đúng repo, commit và nội dung đã review. Thiếu pipeline, thiếu job, bị hủy, bỏ qua, SHA cũ hoặc thay đổi sau push đều chưa đạt. Nếu chưa tích hợp nhà cung cấp, dùng Action Card nhận liên kết run, SHA và kết quả có người xác nhận. Không tự coi báo cáo tay là xác minh tự động.
8. **CI thất bại** — Chỉ sửa khi nhận được stack trace, failed assertion hoặc chẩn đoán cụ thể kèm file và dòng từ job lỗi. Nếu chỉ có trạng thái đỏ, yêu cầu đoạn log liên quan rồi dừng. Không kéo toàn bộ log vào context. Chỉ sửa điểm gây lỗi, không refactor ngoài phạm vi. Bàn giao diff mới và chờ CI mới.

## Quy trình nghiệm thu chung

1. Trước khi sửa, ghi HEAD, thay đổi chưa commit, phiên bản Node, Git, AGY, nguồn và phiên bản skill. Chụp mốc Off với cùng bộ bài thử. Dùng repo Git tạm, DB riêng, cổng riêng và dữ liệu giả. Không dùng DB Studio đang hoạt động.
2. Viết ca kiểm thử cho từng giai đoạn. Chỉ chạy nhóm test của giai đoạn và bộ chung trên CI. Bàn giao rồi chờ kết quả trước khi chuyển giai đoạn. Tuân thủ ngoại lệ local và giới hạn retry ở trên.
3. Tự đối chiếu và ghi biên bản theo lựa chọn của chủ dự án. Chỉ chuyển tiếp khi toàn bộ tiêu chí của giai đoạn đạt. Không tính test bị bỏ qua, thiếu quyền truy cập hoặc chưa có ngân sách là đạt.
4. Không dùng quota thật ngoài các phép thử đã được cấp ngân sách. Thống nhất trước repo, model, effort, giới hạn lượt, thời gian và chi phí. Tách thử nghiệm này khỏi đối chứng 8D của kế hoạch nâng cấp trước.

**Bộ chung chỉ chạy trên CI** — Xác định pipeline thực tế và các script được repo hỗ trợ. Cấu hình job lint, format check, typecheck, build backend và UI, toàn bộ test, Studio trên Chrome và dry-run revise. Nếu thiếu job, bổ sung hoặc ghi nhận thiếu và giữ trạng thái chờ. Probe AGY thật chỉ dùng runner tin cậy được cấp ngân sách, không cấp secret cho mã PR chưa tin cậy.

Kiểm tra cả hai chế độ thực thi cũ và TDD. Giữ các bài hồi quy duyệt/sửa/từ chối plan, Retry +1 iter, Resume queue, khôi phục sau restart, diff thay đổi, ngoài phạm vi, hai tab, kiểm tra chất lượng, duyệt cuối, Epic, quy tắc và hạn mức. Mốc gần nhất của dự án là 125 test, cần đếm lại khi bắt đầu thực hiện.

## 1. Xác minh /grill-me và giao thức AGY CLI

**Đầu ra** là quyết định có thể dùng trực tiếp skill hay phải dừng để xử lý tương thích.

- [ ] Xác định pipeline và trigger push/PR, danh sách job bắt buộc, nơi lấy SHA và bằng chứng. Nếu chưa có pipeline, đưa cấu hình CI vào thay đổi đầu tiên. Không chạy bộ chung tại máy phát triển để thay thế.
- [ ] Kiểm tra AGY CLI tại đúng binary, tài khoản, thư mục, model và profile mà Studio sử dụng. Xác định cách đăng ký, tên đầy đủ, phiên bản và nguồn skill. Kiểm tra trùng tên giữa plugin và workspace. Chỉ dùng nguồn đã tin cậy.
- [ ] Tạo probe độc lập trong `scripts/probe-grill-me.ts`. Thử lần lượt lệnh trực tiếp, stream-json và stream-json kèm JSON Schema tối thiểu. Gửi task mơ hồ, trả lời một câu rồi kiểm tra câu tiếp theo có phản ánh lựa chọn vừa nhập. Đối chiếu bằng dấu hiệu thực thi skill từ CLI hoặc nhật ký công cụ đã lọc. Câu trả lời có vẻ phù hợp chưa đủ làm bằng chứng.
- [ ] So sánh hai cách duy trì ngữ cảnh. Ưu tiên truyền lại đặc tả và lịch sử có cấu trúc cho mỗi lượt. Nếu cần conversation ID, dùng ID gắn riêng với thread, repo và phiên bản quyết định. Không dùng `--continue` trỏ tới cuộc trò chuyện gần nhất.
- [ ] Thử với hai workspace chứa dữ liệu đánh dấu khác nhau. Kiểm tra timeout, hủy tiến trình, thiếu skill, schema sai và lệnh bị từ chối. Kiểm tra Git HEAD, index, file tracked và untracked trước/sau. Tách tham số cố định khỏi nội dung do người dùng nhập.
- [ ] Chốt bằng văn bản giao thức đã chứng minh. Nếu chỉ chạy được tương tác trong terminal, dừng giai đoạn. Có thể đề xuất dùng hướng dẫn skill đã được phép ở dạng prompt riêng, nhưng cần chủ dự án chọn lại phạm vi trước khi dùng cách đó.

| Ca | Phép thử | Điều kiện đạt |
|---|---|---|
| 1A | Probe thật với câu hỏi và câu trả lời | Có bằng chứng skill chạy, ít nhất hai lượt liên kết đúng và kết quả máy đọc được |
| 1B | Thiếu skill, timeout, output không hợp lệ | Lỗi phân loại rõ, không gọi Planner hay Worker tiếp, không lặp vô hạn |
| 1C | Hai repo và input chứa slash command khác | Không lẫn dữ liệu, không mở rộng lệnh ngoài danh sách, không thay đổi repo |
| 1D | Kiểm tra args ở cả ba vai trò | Planner và Reviewer giữ cờ tắt slash command, chỉ Clarification được phép gọi skill |
| 1E | Probe subagent độc lập với hai repo và một câu thiếu dữ kiện | Đọc đúng nguồn, không ghi file, không lẫn phiên, chuyển câu thiếu dữ kiện cho người dùng |
| 1F | Kiểm tra cấu hình pipeline và trigger | Các job bắt buộc có trên CI, không yêu cầu chạy local |

**Kiểm thử** — CI chạy nhóm `tests/adapters`, bộ chung và probe thật riêng. Lưu phiên bản CLI, tên skill, ma trận thử, mã thoát, số lượt tính phí và transcript đã loại thông tin nhạy cảm. Nếu chưa đạt, bỏ probe khỏi đường chạy chính và giữ Off.

## 2. Chuẩn hóa câu hỏi, câu trả lời và Task Specification

**Đầu ra** là bộ schema Zod, adapter riêng, kịch bản mock và hợp đồng dữ liệu dùng chung giữa backend với UI.

- [ ] Tách `src/state/clarification.ts` và thêm trường tùy chọn vào `workflowState.ts`. Lưu mode, số câu đã trình bày, giới hạn, revision, fingerprint nguồn và câu đang chờ. Dùng giá trị mặc định tương thích checkpoint cũ.
- [ ] Thêm `clarify` qua adapter riêng hoặc capability tùy chọn trong `src/adapters/types.ts`, `factory.ts`, `agyCliAdapter.ts` và `mockAdapters.ts`. Dùng lại kiểm tra schema, timeout, tín hiệu hủy và xử lý NDJSON. Giới hạn đề xuất một lần sửa output lỗi, kiểm tra ngân sách trước mỗi lần gọi.
- [ ] Tách kết quả AGY thành `ask`, `ready` và `blocked`. Server cấp questionId, xác minh ID lựa chọn, kiểu trả lời và revision. Phân biệt câu trả lời có bằng chứng của subagent với quyết định trực tiếp của người dùng. Lưu `answeredBy`, `sourceRefs`, `contextFingerprint` và trạng thái `answered` hoặc `needs_user`. Kiểm tra nguồn thuộc đúng repo hoặc requirement, đúng revision và có nội dung hỗ trợ kết luận. Lựa chọn khuyến nghị không tự biến thành câu trả lời.
- [ ] Lưu bản đặc tả theo phiên bản bất biến. Mỗi AC có ID và nguồn xuất phát. Ghi rõ đâu là sự kiện từ repo, quyết định người dùng và giả định. Khi sửa câu cũ, tạo revision mới, giữ lịch sử và vô hiệu hóa các câu trả lời phụ thuộc. Nếu không xác định được phụ thuộc, hỏi lại phần sau.
- [ ] Chặn ready nếu còn vấn đề bắt buộc, AC chưa kiểm chứng được hoặc có mâu thuẫn chưa xử lý. Giới hạn độ dài câu hỏi, câu trả lời và payload tại API, không đưa toàn bộ transcript vào log.

| Dữ liệu | Trường tối thiểu |
|---|---|
| Question | id, revision, topic, text, required, options, recommendedId tùy chọn, rationale, fileRefs |
| Answer | questionId, revision, selectedId hoặc text, thời điểm và nguồn xác nhận |
| Decision | id, nội dung, nguồn, tham chiếu câu trả lời hoặc file, trạng thái hiệu lực |
| TaskSpec | version, objective, inScope, outOfScope, constraints, decisions, assumptions, acceptanceCriteria, edgeCases, dependencies, verification, openQuestions, contextFingerprint |

| Ca | Phép thử | Điều kiện đạt |
|---|---|---|
| 2A | Parse ba loại output và cả câu tự do | Dữ liệu hợp lệ round-trip qua JSON và checkpoint không mất thông tin |
| 2B | ID trùng, lựa chọn giả, text rỗng, payload quá lớn, ready còn blocker | Bị từ chối rõ ràng, không ghi trạng thái sai |
| 2C | Sửa câu đầu sau khi trả lời ba câu | Bản cũ còn truy vết, quyết định phụ thuộc không được dùng lại |
| 2D | Nạp run cũ và chạy Off | Không phát sinh câu hỏi, không thay đổi PlanSchema hay số lượt gọi gốc |
| 2E | Nguồn giả, sai revision, bằng chứng trái yêu cầu, tự nhận là người dùng | Không tự chốt, nguồn trả lời do server gán |
| 2F | Nạp trạng thái cũ không có dữ liệu CI | Không tự suy ra pass từ thiếu kết quả |

**Kiểm thử** — CI chạy nhóm `tests/state tests/adapters tests/config` và bộ chung. Tạo `tests/state/clarification.test.ts` và fixture đã lọc từ giai đoạn 1. Khi quay lui, giữ trường dữ liệu mới và chỉ tắt tính năng cho run mới.

## 3. Điều phối hỏi đáp trong LangGraph, API và CLI

**Đầu ra** là vòng hỏi đáp hoạt động hoàn chỉnh qua API và terminal, có thể kiểm thử độc lập với giao diện.

- [ ] Trong `src/graph/workflowGraph.ts`, `routing.ts` và `src/nodes/`, thêm bước lấy context, quyết định mode, gọi skill, chờ trả lời và kiểm tra đặc tả. Tách node gọi AGY khỏi node gọi `interrupt()` để khi trả lời không trả phí lại cho câu đã hỏi.
- [ ] Auto ưu tiên đọc file, test, quy tắc và API có sẵn. Hỏi khi còn nhiều hành vi nghiệp vụ hợp lệ, thay đổi quyền, dữ liệu, tương thích hoặc tiêu chí thành công chưa rõ. Ghi lý do hỏi hoặc bỏ qua. Nếu dùng model để phân loại, tính lượt đó vào ngân sách.
- [ ] Cập nhật `src/server.ts`, `src/cli.ts`, `src/config/env.ts` và `src/server/recovery.ts`. Đề xuất `STUDIO_CLARIFICATION_MODE=off|auto|always`, `STUDIO_CLARIFICATION_MAX_ROUNDS=8` và cờ CLI tương ứng. Lưu cấu hình thực tế theo run. Bổ sung các node trước lần ghi vào kiểm tra recovery khi chưa có baseline.
- [ ] Giữ lifecycle `paused`, bổ sung pendingInterrupt loại `clarification`. Dùng `POST /api/runs/:threadId/resume` với action answer, revise hoặc abort. Xác minh thread, revision, questionId và trạng thái ngay trước khi nhận quyết định. Trả 400 cho payload sai, 409 cho câu đã xử lý hoặc hết hiệu lực. SSE phát snapshot mới.
- [ ] Áp dụng giới hạn tại nơi thực thi. Thay mặc định chạy toàn repo trong `src/config/env.ts`, ví dụ env và gợi ý `workspaceService.ts`. Kiểm soát cả `verifyCommands` và `gates.checks` của `src/verify/verifier.ts`, kể cả override từ API, checkpoint cũ và project rules. Không chuyển lệnh tùy ý từ repo vào CI. Chỉ cho chạy ngoại lệ qua runner giới hạn file. Ràng buộc quyền chạy công cụ của agent, không chỉ dựa vào prompt.
- [ ] Trong `verifyNode.ts` và graph, giữ audit diff độc lập với trạng thái CI. Không dùng kết quả danh sách lệnh rỗng làm bằng chứng pass. Thêm interrupt chờ CI trước duyệt cuối, không tự kích hoạt Worker khi CI lỗi thiếu log. Xử lý cả CLI, Studio và Epic.
- [ ] Thêm nhánh trả lời bằng subagent trước interrupt. Kiểm tra câu trả lời và nguồn trước khi gửi lại AGY. Nếu người dùng sửa quyết định, cập nhật cùng phiên hoặc dựng lại từ lịch sử còn hiệu lực. Lỗi subagent không được biến thành câu trả lời.
- [ ] Bổ sung trạng thái TDD trong graph, `codexWorkerNode.ts`, request của Codex, mock và verifier. Ghi nhận bước viết test trước bước triển khai, không đòi chạy test local, thu diff kể cả khi tiến trình lỗi. Ghi AC, phase, lệnh được phép, mã thoát, lý do thất bại và hash test. Giữ PlanSchema bằng cách lưu ánh xạ AC sang test riêng theo phiên bản plan. Đưa lên duyệt cùng plan.
- [ ] Hiện Worker tăng iteration mỗi lần vào node. Chuyển sang tăng một lần khi bắt đầu một lượt thực hiện plan. Các bước RED, GREEN và refactor trong lượt đó dùng chung iteration. Giới hạn số lần gọi theo từng bước và ngân sách tổng. Retry +1 iter không cấp thêm lượt kiểm tra local. Đưa bằng chứng thực thi RED và GREEN sang CI.
- [ ] Khi hết 8 câu mà còn blocker, dừng cho người dùng sửa câu trả lời, cho phép thêm lượt theo chính sách hoặc hủy. Chặn vòng hỏi trùng khi không có thông tin mới. `autoApprovePlan` không được trả lời hộ. Không tự gọi Worker trong quá trình hỏi.
- [ ] Truyền cùng specVersion cho Planner, Worker, Verify, reviewer từng phần, reviewer tổng hợp và duyệt cuối. Kiểm tra AC của đặc tả được ánh xạ vào plan và bằng chứng Verify. Nếu plan thiếu AC bắt buộc, chặn trước khi ghi. Không lấy danh sách file từ skill làm quyền ghi. Retry giữ revision đang hiệu lực.

| Ca | Phép thử | Điều kiện đạt |
|---|---|---|
| 3A | Off, Auto rõ, Auto mơ hồ và Always | Đúng nhánh theo fixture, không hỏi câu đã có đáp án trong repo |
| 3B | Ba câu, sửa câu trước, trả lời tiếp và chốt | Planner chỉ nhận revision mới nhất, Worker chưa chạy trước khi được phép |
| 3C | Max iter 1, hỏi nhiều vòng, sau đó Retry +1 iter | Iter vẫn bằng 0 khi hỏi, Retry chỉ tăng giới hạn triển khai một lần |
| 3D | Hết lượt, lỗi schema, hủy, thiếu AC, bật auto-approve | Không bỏ qua blocker hoặc tự chuyển DONE, không vượt giới hạn |
| 3E | Hai client gửi đồng thời cùng câu | Một quyết định có hiệu lực, yêu cầu cũ trả 409, chỉ một lượt AGY kế tiếp |
| 3F | Ba câu có nguồn và một quyết định mới | Một subagent trả lời ba câu, chỉ một interrupt, lưu đủ nguồn |
| 3G | Bug fixture, test xanh từ đầu, thiếu dependency, sửa test sau khi có kết quả | CI chỉ xác nhận RED khi lỗi đúng hành vi trên mã gốc, không tái dùng kết quả của test đã đổi |
| 3H | Max 1 iter với nhiều AC, thử xóa test rồi refactor | Không trừ iter theo phase, chặn xóa test trái phép, chờ CI trước duyệt cuối |
| 3I | Thử lệnh toàn repo từ config, gate, agent và API | Không tiến trình kiểm tra toàn repo nào được tạo ở local |
| 3J | Logic phức tạp, một file, lỗi rõ và lỗi chưa rõ | Chỉ đúng file, tối đa 30 dòng, lỗi chưa rõ dừng ngay, lỗi rõ tối đa một lần chạy lại |

**Kiểm thử** — CI chạy nhóm `tests/graph tests/nodes tests/cli tests/server tests/verify` và bộ chung. Lưu trace node, revision, số lượt mock và mã phản hồi. Nếu lỗi điều phối, giữ checkpoint và quay về Off cho thread mới.

## 4. Tích hợp Task Composer, Action Card và canvas

**Đầu ra** là luồng hỏi đáp trong Studio cho phép người dùng hiểu lý do hỏi, sửa quyết định và đối chiếu đặc tả với plan.

- [ ] Action Card bàn giao hiển thị file, tóm tắt, lệnh Git gợi ý và trạng thái CI. Khi lỗi, yêu cầu đoạn log tối thiểu. Khi chờ CI không tự chạy lại test hoặc hao iteration.
- [ ] Cập nhật `web/src/types.ts`, `api.ts` và `App.tsx` theo hợp đồng giai đoạn 3. Task Composer cho chọn Off, Auto hoặc Always trước khi tạo task. Hiển thị chế độ đã lưu khi chạy, phân biệt mock và skill thật.
- [ ] Trong `StudioPanel`, giữ Action Card cố định khi chờ. Hiện “Câu 2/8”, lý do, nguồn, lựa chọn khuyến nghị và ô trả lời tự do. Cho phép gửi, xem lại, sửa và hủy. Không tự gửi lựa chọn. Tắt gửi khi trống hoặc đang xử lý. Chuyển thao tác chính của composer sang câu hỏi đang chờ.
- [ ] Hiển thị lịch sử trong bảng phải mở rộng. Trước khi sửa, chỉ rõ nhóm câu có thể phải trả lời lại. Sau khi sửa, đánh dấu quyết định cũ hết hiệu lực. Tách bản nháp theo thread, revision và questionId. Không chuyển nội dung nháp từ task này sang task khác.
- [ ] Cập nhật `WorkflowCanvas`, `WorkflowNodes`, `RunsAndChecksViews` và `styles/lunation.css`. Tự tập trung vào node đang hỏi khi mở bảng. Giữ khả năng kéo và zoom. Hiển thị version và liên kết từng AC với bước plan, kết quả kiểm tra hoặc trạng thái còn thiếu.
- [ ] Khi SSE nối lại hoặc API trả 409, tải snapshot mới, giữ câu trả lời chưa gửi riêng để người dùng đối chiếu. Không gửi lại tự động. Đảm bảo thứ tự Tab, nhãn đọc màn hình, thông báo lỗi và focus sau chuyển câu. Render nội dung AGY dưới dạng văn bản an toàn.

| Ca | Phép thử | Điều kiện đạt |
|---|---|---|
| 4A | Dry-run rõ, mơ hồ và chỉ nhập văn bản | Đúng chế độ, số câu và trạng thái, không có lựa chọn được xác nhận ngầm |
| 4B | Sửa câu 1 sau câu 3 và xem plan | Có cảnh báo trước khi sửa, chỉ quyết định còn hiệu lực xuất hiện trong đặc tả mới |
| 4C | Hai tab, nhấn đúp, mất SSE, đổi task rồi quay lại | Một lần nhận câu trả lời, tab cũ cập nhật đúng, không lẫn bản nháp |
| 4D | Chrome 1366×768 và 1920×1080, bàn phím, câu dài | Nút gửi luôn tiếp cận được, không che nội dung, node liên quan vẫn nhìn thấy |
| 4E | Thiếu skill, hết lượt, hủy và nhận văn bản chứa HTML | Hiện đúng hướng xử lý, không thực thi HTML, không vô tình khởi chạy Worker |
| 4F | Xem lịch sử tự trả lời, sửa quyết định, xem RED và GREEN | Hiện rõ nguồn, tác giả và bằng chứng theo AC, chỉ câu cần người mới bật Action Card |
| 4G | Bàn giao và CI đỏ thiếu log | Có file, tóm tắt, lệnh Git, không tự push hoặc sửa khi thiếu log |

**Kiểm thử** — Thêm `scripts/studio-clarification.ts` vào `scripts/studio-browser.ts`. CI build UI, chạy Studio trên Chrome và bộ chung. Lưu ảnh từng trạng thái, trace trình duyệt đã lọc và phản hồi 409. Khi quay lui, giữ UI tương thích cho run đang chờ hoặc cung cấp đường trả lời qua CLI trước khi hạ phiên bản.

## 5. Phục hồi SQLite, hàng đợi, ngân sách và Epic

**Đầu ra** là phiên hỏi đáp phục hồi được sau restart, có giới hạn chi phí và không làm mất các kiểm tra trước khi ghi file.

- [ ] Đối chiếu `src/persistence/runStore.ts`, checkpointer và `src/server/recovery.ts`. Dùng checkpoint làm nguồn trạng thái thực thi, snapshot phục vụ UI. Lưu phiên bản graph, revision và ID của lần xử lý. Ghi checkpoint bền vững trước khi báo chờ hoặc xác nhận đã nhận câu trả lời. Khi khởi động, dựng lại snapshot nếu lệch. Thử nâng cấp trên bản sao DB cũ, giữ đường đọc run cũ.
- [ ] Ghi nhận từng yêu cầu model trước khi gửi và lưu kết quả theo ID. Khi crash sau gửi nhưng chưa lưu kết quả, đánh dấu chưa xác định, chặn tự gửi lại và cho phép đối soát hoặc xác nhận thử lại trong hạn mức. Không cam kết tính phí đúng một lần nếu CLI thiếu cơ chế đối soát. Chỉ dùng lại conversation nếu còn đúng workspace và revision.
- [ ] So sánh lại HEAD, context, project rules, phiên bản skill và phạm vi trước Resume. Khi có thay đổi liên quan, kiểm tra lại quyết định bị ảnh hưởng. Sau khi Worker từng ghi, giữ quy trình xem diff mới, xác nhận lại nếu diff đổi và chặn ngoài allowedFiles. Áp dụng cả ở `projectRules.ts` và `integration.ts` theo trách nhiệm hiện có.
- [ ] Trong `src/server/runQueue.ts`, giữ vị trí của task đang chờ đối với workspace đó. Workspace khác vẫn chạy trong giới hạn đồng thời. Giữ quy tắc tạm dừng khi thất bại hoặc dừng task. Resume queue không tự trả lời câu hỏi.
- [ ] Đưa `POST /api/epics/plan` trong `src/server.ts` và `src/server/epic.ts` qua cùng bước làm rõ cho bản nháp Epic có ID lưu bền. Giữ tương thích phản hồi Off, bổ sung trạng thái chờ và cập nhật client `postEpic` cho chế độ mới. Chốt đặc tả cha và duyệt phân rã trước khi xếp task con. Con kế thừa version cùng AC liên quan, chỉ hỏi phần riêng. Sửa cha phải chặn bản phân rã cũ chưa chạy và yêu cầu duyệt lại phần bị ảnh hưởng.
- [ ] Lưu số lần kiểm tra local theo task và file, SHA, mã job và trạng thái CI cùng checkpoint. Kiểm tra lại khi Resume và trước tích hợp. Không để kết quả task con thay cho CI trên bản tích hợp Epic.
- [ ] Lưu phase, hash test, baseline và nguồn câu trả lời cùng checkpoint. Dùng Meter hiện có cho mọi lời gọi kể cả subagent và các bước TDD, phân loại, sửa JSON lỗi và lập Epic. Kiểm tra hạn mức task và tổng Epic trước khi gửi, tránh hai task con dùng cùng phần ngân sách còn lại. Trong `src/observability/metrics.ts` và logger, tách số câu, số lượt model, iter, thời gian chờ người và thời gian máy. Chi phí thiếu dữ liệu để null. Lọc dữ liệu nhạy cảm khỏi log, export và trace. Xác định riêng dữ liệu CLI giữ ngoài SQLite.

| Ca | Phép thử | Điều kiện đạt |
|---|---|---|
| 5A | Restart lúc chờ, vừa lưu đáp án, vừa nhận kết quả, snapshot cũ | Khôi phục đúng revision, không mất quyết định đã xác nhận, không gọi lại kết quả đã lưu |
| 5B | Dừng tiến trình giữa lúc gửi AGY và ghi kết quả | Hiện lượt chưa xác định, không tự gửi lại hoặc báo chi phí bằng 0 |
| 5C | Nâng cấp DB cũ, đổi rules hoặc HEAD, đổi file sau xem diff, sửa ngoài phạm vi | Run cũ dùng Off, kiểm tra lại phần bị tác động, diff cũ bị từ chối, vi phạm phạm vi vẫn bị chặn |
| 5D | A1 chờ, A2 xếp hàng, B1 khác workspace, sau đó A1 thất bại | B1 có thể chạy, A2 chờ đến Resume queue hợp lệ, không tự duyệt A1 |
| 5E | Epic cha hỏi, restart, duyệt, chạy hai con rồi sửa đặc tả cha | Không tạo con trùng, giữ AC và version, không chạy tiếp bản cũ chưa được duyệt lại |
| 5F | Còn một lượt, hai con cùng gọi, lỗi parse và thử lại | Chỉ cấp tối đa một lượt, không vượt trần, tổng số lần gửi khớp bộ đếm giả lập |
| 5G | Gắn chuỗi đánh dấu bí mật vào câu trả lời, kiểm tra log và export | Không lộ chuỗi trong log, trace, export hay thread khác |
| 5H | Restart sau câu tự trả lời hoặc khi chờ CI, thay đổi test khi đang dừng | Không gọi trùng, kiểm tra lại nguồn và hash, không dùng RED cũ cho test mới |
| 5I | Retry và restart sau lần chạy lại, nhận CI cũ | Không phát sinh lần thứ ba, từ chối SHA lệch |

**Kiểm thử** — CI chạy nhóm `tests/server tests/graph tests/observability tests/verify` và bộ chung. Dùng SQLite tạm trên đĩa và restart tiến trình thật với adapter giả lập. Mở rộng các script Studio recovery, budget, rules và epic. Lưu bảng đối chiếu checkpoint, snapshot, ID lượt gọi và số dư trước/sau. Khi quay lui, ngừng tạo run mới có hỏi đáp, giữ DB cùng bản runtime đọc được các thread đã tạo.

## 6. Kiểm thử Chrome, đo chất lượng plan và phát hành

**Đầu ra** là quyết định có đủ bằng chứng bật Auto cho workspace thí điểm hay cần điều chỉnh cách hỏi.

- [ ] Trên CI, chạy lại từ DB sạch và DB nâng cấp trên Chrome. Thử task đơn và Epic từ tạo yêu cầu đến duyệt cuối. Ghi nhận cả nhánh bị chặn. Chạy Dry-run trước để kiểm tra luồng, sau đó mới dùng AGY thật với phạm vi và ngân sách được cấp.
- [ ] Chuẩn bị trước 12 task đề xuất, gồm 4 task rõ, 4 task mơ hồ và 4 task tác động lớn như đổi quyền hoặc di chuyển dữ liệu. Mỗi task có repo tại commit cố định, yêu cầu ban đầu, danh sách quyết định bắt buộc, câu trả lời chuẩn, AC và giới hạn phạm vi. Khóa bộ đáp án ngoài context của model.
- [ ] So sánh cùng task trên Off, Auto và Always trong phiên độc lập, đảo thứ tự, giữ nguyên model, effort, context ban đầu và trần chi phí. Tổng cộng 36 lượt lập plan nếu chạy đủ, mỗi lượt có thể gọi model nhiều lần. Chỉ cung cấp câu trả lời chuẩn khi câu được chuyển lên người dùng đúng vấn đề. Subagent chỉ thấy nguồn được phép, không thấy đáp án ẩn. Đo riêng chi phí hỏi đáp. Không chạy Worker thật chỉ để chấm plan.
- [ ] Ẩn nhãn chế độ khi chấm. Chấm từng AC theo đáp án độc lập, chỉ tính đạt khi plan mô tả đúng hành vi và cách kiểm chứng. Tính tỷ lệ đạt từng task rồi lấy trung bình theo nhóm. Plan lỗi hoặc không tạo được tính 0, ghi riêng các lần chủ động dừng an toàn. Đếm blocker bị bỏ qua, câu thừa, quyết định trái đáp án, thời gian máy, thời gian chờ và chi phí theo task.
- [ ] Chốt ngưỡng trước khi chạy thật. Các ngưỡng dưới đây là đề xuất cho thí điểm. Nếu Off đã gần trần, báo chênh lệch thực tế và xem lại thiết kế phép đo trước lần đánh giá mới. Không thay ngưỡng sau khi thấy kết quả để công nhận đạt.

| Ca | Phép thử | Điều kiện đạt |
|---|---|---|
| 6A | Chrome từ tạo task, hỏi, sửa, duyệt, Verify, duyệt cuối | Kịch bản thành công đến DONE, AC truy được nguồn và bằng chứng, không còn lỗi UI chặn thao tác |
| 6B | Max 1 iter, Retry +1 iter, queue, restart, diff cũ, ngoài phạm vi, Epic | Toàn bộ hồi quy đạt, không có Worker chạy khi thiếu quyết định bắt buộc |
| 6C | 4 task rõ | Auto không hỏi thừa trên cả 4 task, độ phủ AC trung bình không giảm so với Off |
| 6D | 8 task mơ hồ hoặc tác động lớn | Auto đạt ít nhất 90% AC trung bình và tăng ít nhất 10 điểm phần trăm so với Off trên nhóm gộp |
| 6E | Đối chiếu quyết định, quyền và chi phí | Auto và Always không bỏ qua blocker bắt buộc, không cấp thêm quyền, không vượt hạn mức, không có lượt chưa đối soát |
| 6F | Tắt tính năng khi đang có run chờ, sau đó bật lại | Run mới dùng Off khi tắt, run cũ vẫn tiếp tục đúng phiên bản, không mất lịch sử hay tự gửi lại |
| 6G | Chấm câu tự trả lời theo đáp án ẩn và đo số câu phải chuyển cho người | Không tự chốt sai quyết định bắt buộc, báo riêng số câu đúng, sai, chuyển tiếp và chi phí |
| 6H | Chrome với repo mẫu có bug thật, verifier chạy test thật và Worker mô phỏng | CI có log RED đúng lỗi, GREEN cùng test và Verify đạt trong Max 1 iter |
| 6I | CI chưa chạy, lỗi thiếu log, có assertion, bản sửa xanh | Chờ đúng trạng thái, chỉ sửa lỗi có bằng chứng và chỉ cho duyệt cuối khi CI mới đạt |

**Kiểm thử** — CI chạy bộ chung, toàn bộ ca 1A–5I liên quan và bảng đối chứng thật. Lưu báo cáo theo task kèm chênh lệch từng cặp, trung vị số câu, thời gian và chi phí, các lần lỗi cùng nguyên nhân. Mẫu nhỏ chỉ hỗ trợ quyết định thí điểm. Mock không chứng minh chất lượng của AGY. Thiếu dữ liệu thật thì ghi chưa nghiệm thu và giữ Off.

### Phát hành và quay lui

Sau khi cả sáu giai đoạn đạt, bật Auto cho một workspace thí điểm. Theo dõi blocker bị bỏ sót, yêu cầu sửa plan, câu hỏi thừa, lỗi phục hồi và chi phí. Nếu có ghi sai phạm vi, mất câu trả lời, gọi trùng ngoài ý muốn hoặc vượt ngân sách, dừng cấp lượt mới bị ảnh hưởng, giữ checkpoint để đối soát và chuyển run mới về Off. Chỉ mở rộng khi các lỗi đã được tái hiện, sửa và kiểm thử lại.

### Mẫu biên bản dùng sau mỗi giai đoạn

| Mục | Nội dung cần ghi |
|---|---|
| Mốc kiểm tra | Giai đoạn, ngày, commit, runtime, phiên bản CLI và skill, chế độ mock hoặc thật |
| Kết quả | Từng mã ca, mong đợi, thực tế, đạt hoặc chưa đạt, đường dẫn bằng chứng đã lọc |
| Hồi quy | SHA, liên kết job CI, ngoại lệ local và số lần thử, lệnh đã chạy, tổng số đạt, lỗi, bỏ qua và khác biệt so với mốc trước |
| Chi phí | Số câu, lượt model, lần thử lại, iter, chi phí đã biết và lượt chưa đối soát |
| Quyết định | Đạt và chuyển tiếp hoặc dừng tại giai đoạn hiện tại, lý do, việc cần sửa, kết quả chạy lại |

