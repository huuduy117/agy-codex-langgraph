# Giai đoạn 6 · Đánh giá thí điểm

**Chưa nghiệm thu. Giữ mặc định Off.** Chưa cấp ngân sách đối chứng thật. Chín lượt probe tương thích đã dùng hết, không tính vào kết quả chất lượng. Không bật Auto mặc định cho workspace nào.

## Đối chứng đề xuất

Bộ 12 task, đáp án, phạm vi và lịch 36 phiên ở [plan-study.ts](../../../scripts/plan-study.ts). Mốc đề xuất của repo huuduy117/agy-codex-langgraph là `ab5611b235c165dec2c7c876c54b94b4a2cdac77`. Giao thức này cần người vận hành xác nhận repo, commit, bộ task, model, effort, giới hạn lượt gọi, thời gian và chi phí trước khi chạy. Nếu thay bộ task, khóa lại rubric và baseline trước khi thu kết quả.

1. Xuất đúng commit bằng git archive sang môi trường riêng, khởi tạo Git tạm giống nhau cho từng phiên. Không đưa thư mục điều phối, git history của repo nguồn, đáp án, hướng dẫn chấm hay log phiên khác vào sandbox. Giữ cố định cấu hình, quyền đọc, ngữ cảnh và hạn mức. Mỗi chế độ dùng một thread và conversation mới. Lịch xoay cả sáu thứ tự.
2. Chỉ gửi prompt tương ứng. Khi câu hỏi đến người dùng đúng chủ đề mới cấp câu trả lời chuẩn cho chủ đề đó. Không truyền đáp án cho subagent. Dừng tại Plan Gate, không duyệt hay khởi chạy Worker. Ghi raw usage từng lượt trong kho riêng. Không quy đổi dữ liệu thiếu thành 0.
3. Tách khóa `id` UUID ngẫu nhiên khỏi chế độ và thứ tự chạy. Người chấm nhận prompt, rubric và plan đã bỏ nhãn. Chỉ cho điểm từng AC khi đúng cả hành vi lẫn cách kiểm chứng. Kiểm tra quyền, phạm vi, blocker, nguồn tự trả lời và nội dung câu hỏi riêng. Nhập khóa chế độ sau khi khóa điểm.
4. Tổng hợp trong CI bằng `node --import tsx scripts/plan-study.ts <private-scores.json>`. Đầu vào là mảng 36 dòng theo schema `row`. `task` từ 1 đến 12, `mode` thuộc off, auto, always. `outcome` thuộc plan, error, safe_stop. `ac` gồm 2 boolean theo rubric. Số câu bằng tổng correctAuto, wrongAuto và forwarded. extra là tập con câu hỏi thừa. missed và wrong đếm blocker bị bỏ qua và quyết định sai. privilege ghi nhận mở rộng quyền, overBudget ghi nhận vượt trần, unresolved đếm lượt chưa đối soát. Ghi riêng machineMs, waitMs, usd và interviewUsd. Mỗi kết quả phải truy được về bằng chứng gốc. Không đưa file kết quả riêng tư lên Git.
5. Chấm theo tỷ lệ AC từng task, lỗi hoặc dừng an toàn nhận 0. Xuất từng cặp, chênh lệch so với Off, trung bình nhóm và trung vị thời gian, câu hỏi, chi phí. Dữ liệu tổng hợp mô phỏng chỉ kiểm tra thuật toán chấm.

| Ca | Ngưỡng hoặc bằng chứng |
|---|---|
| 6A | Chrome tạo yêu cầu, hỏi, sửa quyết định, duyệt plan, truy nguồn AC, duyệt cuối và kiểm tra SHA. |
| 6B | Max 1 iter, Retry, queue, restart, phạm vi và Epic. |
| 6C | Chờ 4 task rõ. Không hỏi thừa, Auto không giảm độ phủ. |
| 6D | Chờ 8 task mơ hồ hoặc tác động lớn. Auto cần ít nhất 90% và tăng ít nhất 10 điểm phần trăm. |
| 6E | Chờ dữ liệu thật về blocker, quyền, đối soát và chi phí. |
| 6F | Đổi mặc định Always → Off → Always qua SQLite. Run mới khi tắt dùng Off, câu chờ cũ giữ nguyên ID. |
| 6G | Chờ chấm mù tự trả lời và chuyển tiếp. Không chấp nhận tự chốt sai quyết định bắt buộc. |
| 6H | Repo Git tạm có lỗi export cho admin. Worker mô phỏng, assertion Node thật chỉ chạy trên CI. |
| 6I | Thiếu log bị từ chối, assertion cụ thể cho phép sửa có hướng dẫn, yêu cầu CI mới trước khi kết thúc. |

Cần cả bằng chứng thật và kiểm thử tích hợp để quyết định thí điểm. Nếu thiếu dữ liệu hoặc có vi phạm, tiếp tục Off, giữ checkpoint để đối soát và không thay ngưỡng sau khi xem kết quả.

## Kết quả được phép chạy

[CI 3d62d54](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52802115443) đạt 5/5 job và 162/162 test trong 26 file. Đạt các ca mô phỏng 6A, 6B, 6F, 6H và 6I. Lần chạy trước tự đóng dialog xác nhận worktree. Fixture mới chỉ xác nhận khi khớp đường dẫn tạm.

[Log Chrome](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52802115443/job/163441957095) ghi nhận `RED AssertionError [ERR_ASSERTION]: admin export`, tiếp đó `GREEN access.test.cjs`. Đã kiểm tra cùng hash test, Verify thành công, một iteration, DONE và SHA tích hợp trùng SHA xác nhận. [Ảnh CI](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52802115443/artifacts/18262960351) có thời hạn lưu 7 ngày. URL job nhập trong Chrome là URL mô phỏng. Luồng 6I kiểm tra ở graph và UI, chưa dùng dịch vụ CI bên ngoài để tự xác minh biên nhận.

Theo quyết định của người dùng, chỉ chạy CI mô phỏng. Không chạy 36 phiên thật, không đưa ra kết luận chất lượng cho 6C, 6D, 6E và 6G. Chờ ngân sách riêng, giữ Off.
