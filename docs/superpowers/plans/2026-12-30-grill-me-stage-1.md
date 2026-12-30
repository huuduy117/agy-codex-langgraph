# Biên bản giai đoạn 1 · 30/12/2026

**Đạt 1A–1F sau đối chiếu độc lập.** CI ad79778 đạt 5/5 job. Chuyển sang giai đoạn 2. Không chạy lại AGY.

## Mốc đối chiếu

- Repo `huuduy117/agy-codex-langgraph`, nhánh `main`, mốc ban đầu `6d1576c`. Máy phát triển dùng Node 26.14.0, Git 2.56.1.windows.1. CI dùng Node 22.
- [Verification 400f099](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52676667471) đạt 5 job sau khi chạy lại job lint gặp ECONNRESET. Đã sửa lỗi theo log các lần trước về đường dẫn Linux, fixture checkpoint phụ thuộc repo, ID của React Flow, nhãn biểu mẫu, hook, kiểu tham số, gói format và xử lý lỗi trong probe.
- [Probe thật trên 400f099](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52676684775/job/163020601820) kết thúc đỏ với `unconfirmed_skill` sau khi 9 tiến trình AGY đều thoát 0. Không đổi kết luận lịch sử của GitHub. Output NDJSON chỉ có init, step_update và result. Bằng chứng CLI độc lập là dòng printmode.go từ log runner, đối chiếu qua 16 ký tự đầu SHA-256 của cascade_id với conversation_id trong từng lượt. Không dùng lời model tự nhận.
- [Đối chiếu CI trên ad79778](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52786692650) dùng `tests/adapters/grill-job.txt` và `tests/adapters/grill-print-mode.json` đã lọc. Kiểm tra trực tiếp 9 bản ghi của đợt chạy thật. Không phát lại prompt. Nhánh ghi log bằng `--log-file` cho các lần probe sau chưa chạy thật.
- Đã sử dụng 9/9 lượt, AGY 1.6.5 tích hợp sẵn, model và effort mặc định. Không có dữ liệu chi phí. Không chạy test, lint, compiler, build hoặc Chrome local. Runner Windows tạm thời đã tự gỡ đăng ký.

## Đối chiếu

| Ca | Bằng chứng |
|---|---|
| 1A | 7 lượt mở rộng `grill-me` nguồn system. 3 cặp trực tiếp, stream-json, stream-json có schema. Câu sau khác câu trước và ghi nhận đúng ý nghĩa lựa chọn A. Lượt 9 khôi phục đúng phiên của lượt 7. |
| 1B | Fixture CI kiểm tra timeout, hủy, thiếu lệnh, từ chối, output sai. Khi lỗi dừng và đối chiếu thay đổi workspace. |
| 1C | 2 repo tạm, marker khác nhau, dữ liệu có /other. Chỉ một lệnh hệ thống được mở rộng mỗi lượt hỏi. HEAD, index, file tracked và untracked được kiểm tra sau mỗi lần gọi, không có workspace_changed hoặc cross_workspace. |
| 1D | CI kiểm tra cờ tắt ở Planner, Reviewer và phiên đọc. Chỉ phiên hỏi truyền lệnh cố định. |
| 1E | Hai lượt reader tắt slash command, mỗi lượt đọc đúng marker và file, không suy đoán retention, trả needs_user. |
| 1F | 5 job trên push, cấu hình cả pull_request. Trigger PR chưa được chạy riêng. |

## Giao thức

Chọn stream-json kèm schema, gửi lại lịch sử có cấu trúc để không phụ thuộc phiên gần nhất. Có thể phục hồi bằng ID gắn đúng thread và repo. Không dùng `--continue`. Chỉ công nhận sự kiện mở rộng hệ thống có nguồn từ CLI. Lỗi `unconfirmed_skill` chỉ xảy ra sau các kiểm tra dữ liệu, cách ly và nối phiên trong `matrix`. Phép đối chiếu độc lập xử lý đúng phần bằng chứng còn thiếu.
