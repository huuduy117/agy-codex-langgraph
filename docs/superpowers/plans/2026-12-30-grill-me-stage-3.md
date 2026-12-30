# Biên bản giai đoạn 3 · 30/12/2026

[CI đầu tiên](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52789265737) báo một lỗi hồi quy trong fixture kiểm tra ứng viên tích hợp qua CLI. Đã tách bộ kiểm tra mô phỏng ra khỏi đường chạy mặc định. CLI thật chờ xác nhận CI, không dùng cấu hình mock để bỏ qua cổng này.

| Ca | Đối chiếu |
|---|---|
| 3A | Off đi thẳng, Auto chỉ bỏ qua công việc rủi ro thấp có tiêu chí rõ, Always phỏng vấn. Kiểm tra cấu hình CLI và env. |
| 3B | Sửa quyết định đầu, hỏi lại phần sau, chỉ chuyển bản hiệu lực vào prompt Planner. |
| 3C | Không tính iter khi hỏi, cùng một iter cho hai bước Codex. Giữ hồi quy Retry +1 iter. |
| 3D | Câu trùng, hết lượt, schema sai hoặc hủy không tự động triển khai. AC bắt buộc được ghép vào plan và kiểm tra trước khi ghi. |
| 3E | REST nhận một trong hai yêu cầu đồng thời, trả 409 với bản cũ và 400 với dữ liệu giả. |
| 3F | Ba sự kiện có nguồn qua cùng vai trò đọc, một câu thiếu bằng chứng chuyển cho người dùng. Lịch sử được truyền lại có cấu trúc. |
| 3G | Repo tạm trên CI chứng minh lỗi assertion dự kiến rồi xanh với cùng file test. Chặn lỗi hạ tầng và bằng chứng sai hash. |
| 3H | Kiểm tra đầu ra bước viết test, phát hiện thay đổi ngoài test hoặc sửa test trong bước code. Chờ bằng chứng CI gắn đúng cây Git và parent trước DONE. |
| 3I | Kiểm tra phạm vi bằng Git, không thực thi lệnh trong cấu hình Verify hoặc gate ở luồng sản xuất. Hạn chế công cụ shell của worker. |
| 3J | Chỉ kiểm tra một file đã thay đổi theo yêu cầu rõ ràng, runner cố định, tối đa 30 dòng, một lần thử lại có giải thích. Ghi nhận lượt trước khi khởi chạy. |

Bằng chứng CI của task đích do người dùng xác nhận bằng URL và SHA. Server kiểm tra Git tree và parent, chưa xác minh tự động trạng thái job ở nhà cung cấp. Test thực thi trên GitHub dùng adapter giả và repo tạm, chưa gọi thêm AGY/Codex thật. Không chạy kiểm thử local.

[CI lần hai](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52789680126) đạt 153/154 test, fixture CLI kiểm tra bằng chứng thủ công theo revision vẫn cần bộ kiểm tra riêng. Đã cung cấp fixture riêng và giữ nguyên các assertion. [CI 33d81de](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52789902772) đạt 5/5 job, 154/154 test và Studio Chrome. Đạt 3A–3J, chuyển sang giai đoạn 4.
