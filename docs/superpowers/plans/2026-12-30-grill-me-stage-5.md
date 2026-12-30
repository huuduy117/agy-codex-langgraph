# Biên bản giai đoạn 5 · SQLite, ngân sách và Epic

Áp dụng cho Studio, một coordinator giữ khóa SQLite. Các bài thử dùng Git và SQLite tạm, adapter mô phỏng. Không mở DB người dùng. [Bản đầu](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52799600911) qua 156 kiểm thử và Chrome. [Bản mở rộng](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52800043792) thêm hai ca SQLite.

| Ca | Trước | Sau và điều kiện kiểm tra |
|---|---|---|
| 5A | Snapshot mất state và câu đang chờ. Planner đã ghi kết quả nhưng bước graph lỗi trước checkpoint. | Khôi phục đúng ID và revision từ checkpoint. Khóa kết quả theo thread, namespace của bước và hash request. Tổng số lần gửi Planner qua hai lần mở DB bằng 1. |
| 5B | Dừng process trong adapter Planner sau khi ghi attempt ID. | Sau restart vẫn 1 call, 1 incomplete, chi phí null. Thiếu xác nhận ID trả 409. Sau xác nhận thành 2 call với ID riêng. Worker bị dừng cũng cần duyệt diff. |
| 5C | Bản sao DB thiếu bảng kết quả và run thiếu version. Đổi HEAD, rules, sửa file sau preview và ngoài phạm vi. | Run cũ giữ Off dù mặc định mới là Always. Chặn nguồn cũ, diff cũ hoặc sai phạm vi. Sau khi sửa đúng phạm vi phải xem lại diff. |
| 5D | A1 chờ, A2 cùng workspace, B1 khác workspace. | B1 hoàn tất, A2 vẫn chờ sau restart và khi A1 thất bại. Hai yêu cầu Resume queue chỉ một được nhận. |
| 5E | Epic cha chờ rồi restart. | Giữ ID câu, duyệt phân rã trước khi tạo con. Gửi lại không tạo trùng. Con nhận revision và AC được phân công. Đổi cha bằng cách lưu trữ bản cũ, hủy phần chưa chạy và duyệt lại bản mới. Không tự hoàn tác commit đã tích hợp. |
| 5F | Hai con cùng xin lượt cuối và thử lại sau lỗi schema. | Cấp 1/1. Ca lỗi schema riêng tính 2/2. Hạn mức nhóm gồm cha, con và lần thay thế. Không suy ra giá khi thiếu dữ liệu. |
| 5G | Đáp án gắn marker. | Không thấy marker trong log bước hoặc báo cáo usage. Từ chối phỏng vấn khi bật biến tracing ngoài. |
| 5H | SQLite đang chờ CI, sửa file test. | Giữ version và hash qua restart. Chặn bằng chứng cũ, không phát sinh lượt Worker mới. |
| 5I | Lần chạy file thứ hai đã được ghi. | Mở lại DB vẫn chặn lần ba. Từ chối commit khác tree. CI Epic yêu cầu URL job riêng cùng SHA tích hợp. |

## Giới hạn vận hành

Snapshot chi tiết, checkpoint và bảng kết quả có thể chứa nội dung riêng tư. Chỉ sử dụng Studio trên máy tin cậy. Giới hạn quyền đọc DB và bản sao lưu. API báo cáo chỉ xuất số liệu. AGY và Codex có thể giữ lịch sử phiên cùng log trong profile riêng, ngoài phạm vi dọn SQLite. Dấu nhận diện skill hệ thống dựa trên bản cài CLI, kích thước và mốc sửa file, không phát hiện được thay đổi phía nhà cung cấp giữ nguyên binary. Chi phí chưa đối soát giữ null. Người vận hành tự kiểm tra URL job, kết quả và SHA trước khi xác nhận. Không cam kết thanh toán đúng một lần.

Khi quay lui, đặt mặc định Off cho run mới, lưu bản sao DB khi đã đóng server và giữ runtime đọc được graph v2 cho các phiên đang chờ.

Đã xử lý hai lỗi trong Chrome khi restart dùng lại kết nối đã đóng và khi duyệt đồng thời cùng phiên bản trả về 409. Đạt 5A–5I theo [CI ab5611b](https://github.com/huuduy117/agy-codex-langgraph/actions/runs/52801002224), 5/5 job, 159 kiểm thử và Chrome. Chuyển giai đoạn 6.
