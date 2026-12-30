# Biên bản giai đoạn 4 · 30/12/2026

Chrome trong GitHub Actions dùng dữ liệu mô phỏng và DB tạm. Lần đầu ghi nhận timeout khi gửi task ngay sau khi hủy phỏng vấn. Đã xác minh hàng đợi tạm dừng đúng thiết kế, thêm bước Resume queue. Ảnh màn hình câu dài cho thấy cần đưa ô trả lời ra ngoài phần cuộn.

| Ca | Bằng chứng |
|---|---|
| 4A | Chọn Auto và Always. Không gửi ngầm lựa chọn khuyến nghị. Nhập tự do và Ctrl+Enter. |
| 4B | Sau câu 3 mở lại câu 1, cảnh báo mất hiệu lực trước xác nhận và tạo đặc tả mới. |
| 4C | Giữ nháp qua chuyển task và phản hồi 409. Hai tab cùng cập nhật, gửi đúp không nhân quyết định. |
| 4D | Kích thước 1366×768 và 1920×1080, mở rộng và thu gọn, canvas vẫn hiển thị Planner, nút gửi tiếp cận được. |
| 4E | Thiếu skill, giới hạn câu hỏi, hủy và chuỗi HTML được hiển thị bằng text. |
| 4F | Nguồn subagent và lịch sử phiên bản, dữ liệu RED/GREEN được hiển thị khi có bằng chứng. |
| 4G | Snapshot bàn giao tổng hợp cho Chrome, URL và SHA, nút báo lỗi bị vô hiệu hóa khi thiếu log, chỉ bật sau khi có file và dòng cùng xác nhận. Không push từ UI. |

Ảnh CI được lưu trong artifact studio-clarification trong 7 ngày. Kiểm thử HTTP 409 ở trình duyệt dùng phản hồi mô phỏng, ở API dùng hai yêu cầu thật. Không gọi thêm model.

Đạt 4A–4G trên [CI 9f6d30b](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52791264613), 5/5 job. Đã nhận đủ ba ảnh question, specification, handoff và đối chiếu vị trí ô nhập sau lỗi 409. Chuyển giai đoạn 5.
