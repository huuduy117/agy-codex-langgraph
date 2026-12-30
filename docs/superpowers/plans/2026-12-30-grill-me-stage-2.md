# Biên bản giai đoạn 2 · 30/12/2026

Đối chiếu bằng `tests/state/clarification.test.ts`, bộ test chung và Studio Chrome. Không chạy kiểm thử local. Không gọi thêm AGY thật. Thay đổi này chưa bật phỏng vấn trên workflow.

| Ca | Bằng chứng cần đối chiếu |
|---|---|
| 2A | Parse ba nhánh ask, ready, blocked và phục hồi câu chờ bằng MemorySaver |
| 2B | Từ chối ID trùng, lựa chọn không có, dữ liệu quá giới hạn, revision cũ, tiêu chí không rõ nguồn, blocker và xung đột |
| 2C | Sửa câu đầu sau ba câu, giữ bản đặc tả và lịch sử cũ, tạo phiên bản mới |
| 2D | Run cũ không có interview dùng null, không phát sinh lượt hỏi. Kiểm tra adapter cũ và dry-run |
| 2E | Đối chiếu câu trả lời dạng khóa và giá trị với nguồn đã cấp. Sai revision, mâu thuẫn hoặc thiếu dữ kiện cần người dùng. Danh tính do server xác định |
| 2F | Giá trị CI mặc định null, không suy ra đã pass từ việc không có dữ liệu |

Một lần sửa JSON lỗi tối đa. Test dùng runner giả trả lỗi schema lần đầu, kết quả hợp lệ lần sau và yêu cầu Meter ghi đủ hai lượt. Không đưa câu hỏi và câu trả lời của dự án thật vào fixture.

[CI ban đầu](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52787389620) đạt 142/143 test. Ca 2E đặt cả hai nguồn mâu thuẫn trong trường hợp đáng lẽ chỉ có một nguồn hợp lệ. Bộ kiểm tra đã từ chối như thiết kế. Giữ nguyên code, sửa fixture và thêm assertion cho cả hai trường hợp. [CI sau sửa](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52787652963) đạt 5/5 job trên 71fb7c8, 143/143 test, 23 file test, Chrome đạt. Đạt 2A–2F và chuyển sang giai đoạn 3.
