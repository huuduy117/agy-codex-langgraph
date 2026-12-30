# Biên bản giai đoạn 1 · 30/12/2026

**Chưa nghiệm thu. Dừng trước giai đoạn 2.** Đây là biên bản rà soát mã và cấu hình. Chưa có kết quả chạy CI, chưa gửi prompt thật. Chưa thay đổi runtime của Studio, Planner, Reviewer hay Worker.

## Mốc đối chiếu

- Repo `huuduy117/agy-codex-langgraph`, nhánh `main`, HEAD lúc bắt đầu `6d1576c2deda1f1f0cac31f717c3e3def3ecbfb3`. Đây là mốc trước thay đổi, chưa phải SHA cần nghiệm thu. Nhiều thay đổi từ các bước trước chưa commit, gồm `package.json`, `src/server/worktree.ts` và `scripts/studio-browser.ts`. Cần có các phụ thuộc này trên nhánh chạy CI. Không gom toàn bộ workspace bằng `git add .`.
- Máy phát triển dùng Node 26.14.0, Git 2.56.1.windows.1, AGY 1.6.5. `agy changelog` xác nhận lệnh tích hợp `/grill-me` có thể gom câu hỏi thành nhóm. `agy --help` liệt kê stream-json, JSON Schema, conversation và cờ tắt slash command. Chưa có bằng chứng lệnh chạy trong print mode.
- Chọn mặc định của AGY theo yêu cầu. Không truyền `--model` hoặc `--effort`, không cần file skill rời. Runner phải dùng đúng profile được tin cậy và không có override trùng tên. Chưa xác nhận danh tính hoặc quota của runner.
- Truy vấn GitHub CLI tại thời điểm kiểm tra trả về 0 workflow và 0 runner riêng của repo. Không chạy test, lint, typecheck, build hoặc browser ở local. Số lượt gọi model qua probe bằng 0.

## Đối chiếu

| Ca | Đã chuẩn bị | Bằng chứng còn thiếu |
|---|---|---|
| 1A | Probe trực tiếp, stream, schema, gửi lại lịch sử và nối phiên với lựa chọn A | Hai lượt thật liên kết đúng, sự kiện CLI kích hoạt lệnh và kết quả có cấu trúc |
| 1B | Fixture thiếu skill, hủy, timeout, từ chối và sai schema, không tự retry | Job tests đạt |
| 1C | Hai repo Git tạm, marker riêng, lệnh giả trong JSON, so HEAD, index, file và trạng thái sau mỗi lượt kể cả khi lỗi | Kết quả mock và probe thật về cách ly dữ liệu và không ghi file |
| 1D | Đã đọc buildArgs, thêm assertion Planner và Reviewer giữ cờ tắt, chỉ luồng hỏi mở lệnh | CI xác nhận cả ba vai trò |
| 1E | Hai tiến trình AGY độc lập đóng vai subagent đọc yêu cầu, yêu cầu trích nguồn và trả needs_user nếu thiếu chính sách | Kết quả thật trên hai repo, xác nhận đúng marker và nguồn |
| 1F | Workflow push/PR và workflow thủ công tách biệt | URL run, SHA và kết luận từng job trên GitHub |

## Bàn giao và tiếp tục nghiệm thu

1. Rà soát và đưa lên nhánh CI phiên bản dự án đầy đủ đã được duyệt, bao gồm phần thay đổi từ trước cần cho Studio. Dùng `git diff --cached --name-only` trước commit. Gợi ý `git commit -m "ci: verify Studio and probe built-in AGY grill-me"` và `git push -u origin HEAD` sau khi đã kiểm tra nhánh và phần stage.
2. Workflow `Verification` dùng Node 22 trên Ubuntu. Đối chiếu SHA trong job summary cho lint (Biome correctness), format (khoảng trắng và newline theo EditorConfig), types-build, tests (Vitest và dry-run) và studio (Chrome). Không tính job bị bỏ qua là đạt. Nếu lỗi chỉ yêu cầu chẩn đoán, stack trace hoặc failed assertion liên quan.
3. Probe thật chỉ chạy thủ công trên `main` đã rà soát. Dùng runner cách ly mang nhãn `self-hosted` và `agy-probe`, môi trường GitHub `agy-probe`, AGY 1.6.5 đã đăng nhập. Dùng `agy` trên PATH hoặc biến `AGY_BIN`. Không đưa token vào repo. Ưu tiên runner dùng một lần, tách khỏi mã PR chưa tin cậy.
4. Khi có ngân sách, chạy `gh workflow run grill-probe.yml --ref main -f max_calls=9`. Đây là mức đề xuất cần phê duyệt lúc dispatch. Tối đa 2 lượt đọc yêu cầu, 6 lượt kiểm tra ba giao thức, 1 lượt nối phiên. Giới hạn theo lần gọi CLI, không suy ra chi phí hay số request nội bộ. Timeout 90 giây mỗi lượt, không tự thử lại.
5. Kiểm tra kết quả trên đúng SHA của main, kể cả bộ chung sau merge. Workflow ghi loại sự kiện, hash rút gọn, thời lượng, mã thoát và số lần gọi. Đối chiếu nguồn sự kiện thật trước khi công nhận. `slash_command_executed` và `skill_loaded` là tên sự kiện dự kiến, chưa xác minh với stream thực. Thiếu bằng chứng thì giữ trạng thái chưa đạt. Không dùng lời model tự khai làm xác nhận. Chỉ chuyển sang giai đoạn 2 khi đủ cả sáu ca.
