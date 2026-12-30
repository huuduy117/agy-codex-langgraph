# Biên bản nghiệm thu nâng cấp Workflow Studio

Theo [kế hoạch 8 giai đoạn](2026-12-29-workflow-studio-large-projects.md). Kỹ sư thực hiện tự đối chiếu theo lựa chọn của chủ dự án. Chưa có đánh giá độc lập. Mốc ban đầu là HEAD `6d1576c2` kèm thay đổi có sẵn chưa commit, Node 26.14.0, Git 2.56.1.windows.1, Windows PowerShell và Chrome. Không dùng database đang hoạt động của người dùng để thử gián đoạn.

## Đối chứng

- 84/84 test trong 11 file. Typecheck, build backend, build web, Chrome, CLI Dry-run revise DONE 2/3 và git diff --check đều thành công.
- Mã nguồn đối chứng cục bộ lưu ở `dist/acceptance/baseline/source` trong lúc làm việc, không đưa vào Git. Không dựa vào riêng HEAD để tái hiện phiên bản này.
- Kịch bản kiểm thử dùng adapter giả lập, repo tạm và SQLite riêng. Phần đối chứng trên repo ngoài, bộ task và kinh phí tác nhân thật chờ chủ dự án chỉ định. Ảnh và log trong dist có thể bị thay thế trong lần chạy tiếp theo.

## 1. Phân tích phạm vi

| Ca | Bằng chứng |
|---|---|
| 1A | Test đỏ trước khi sửa vì không thấy src/z.ts. Sau sửa, tìm đủ src/z.ts, src/handler.ts qua alias và src/chi trả.test.ts qua import gián tiếp, kết quả lặp lại ổn định trên 1.000 file. |
| 1B | Fixture import vòng, file Unicode, file lớn, alias, credential giả và ngân sách 10 byte. Có cảnh báo, thiếu file yêu cầu hoặc phụ thuộc thì không tự duyệt. Không chuyển nội dung nguồn vào context. |
| 1C | CLI và Chrome hiển thị file tham khảo riêng. Từ chối không gọi worker. Thu hẹp danh sách chỉ còn invoice.ts được kiểm tra trực tiếp tại worker. Ảnh dist/impact.png. |
| R1–R6 | Ngoài kịch bản Studio cũ, scripts/studio-recovery.ts dùng tiến trình con thoát mã 42 giữa Worker hoặc Verify. Kiểm tra diff cũ, file ngoài phạm vi, HTTP 409, số lần gọi và nội dung sau Resume. Test server bổ sung trường hợp PID còn sống, thiếu baseline, HEAD đổi. |

Đã sửa lỗi bộ xem trước đọc cả file mới ngoài phạm vi khi có thêm một file hợp lệ. Thử lại bằng văn bản đánh dấu trong file ngoài phạm vi, kiểm tra cả giao diện và kết quả API. Ảnh dist/scope-blocked.png. Giới hạn phân tích tĩnh và cách phục hồi ghi trong README.

**Đạt giai đoạn 1** · 89/89 test đạt, không bỏ qua. Typecheck, build server, build UI, Chrome, CLI Dry-run revise DONE 2/3 và git diff --check thành công. Đã chạy lại sau khi sửa lọc diff và kiểm tra tương thích CLI tự duyệt. Log cục bộ ở dist/acceptance/phase1/.

## 2. Kiểm tra bằng chứng

| Ca | Bằng chứng |
|---|---|
| 2A | Trước khi sửa, cả 4 ca mới đều đỏ. Đã khóa cấu hình trống, worker PARTIAL/FAILED dù Reviewer APPROVE, lệnh timeout và mã thoát lỗi. |
| 2B | Lệnh đầu thành công, test hợp đồng trượt vì thiếu x.txt. Tạo file rồi kiểm tra lại cho kết quả đạt với phiên bản khác. |
| 2C | Lệnh thoát 0 ghi other.txt ngoài phạm vi bị chặn. Verifier chỉ nhận lệnh của cấu hình, tên bước trong plan không thành lệnh. |
| 2D | Sau sửa file giữa hai lần xác nhận, graph chạy lại Verify, không gọi worker lần hai. Chrome tải lại ở bước chờ, nhập bằng chứng rồi kiểm tra Checks. Ảnh dist/acceptance-checks.png. |

Cấu hình STUDIO_GATES trong README là tùy chọn cho server hoặc CLI. Bằng chứng thủ công là lời xác nhận của người dùng về bản đã kiểm tra. Việc lựa chọn đúng lệnh kiểm tra nghiệp vụ vẫn cần chủ dự án.

**Đạt giai đoạn 2** · 94/94 test đạt, không bỏ qua. Typecheck, build server, build UI, Chrome, CLI Dry-run revise DONE 2/3 và git diff --check thành công. Khi thêm ca nhập sai CLI, đã build lại và chạy lại 34/34 test thuộc CLI, verify, graph và config, gồm ca mới. Tổng cộng đã kiểm tra 95 ca riêng biệt. Log cục bộ ở dist/acceptance/phase2/.

## 3. Git worktree riêng

| Ca | Bằng chứng |
|---|---|
| 3A | Từ chối workspace dirty khi chưa xác nhận. A ghi rồi lỗi, B nhận đúng nội dung commit sạch sau Resume queue. So sánh HEAD, cây index, trạng thái Git và nội dung file người dùng trước/sau. |
| 3B | Restart ở bước duyệt giữ cùng worktree. Đổi branch hoặc di chuyển thư mục khiến POST resume trả 409. Khôi phục đúng vị trí, hai yêu cầu đồng thời chỉ có một được chấp nhận. |
| 3C | Đường dẫn có khoảng trắng và thư mục con dùng khóa hàng đợi gốc. Dọn bị từ chối nếu đang hoạt động hoặc có thay đổi chưa lưu. Dọn worktree sạch giữ branch. Thử setup với runner giả lập, kiểm tra lockfile, cờ npm và biến dữ liệu tách biệt. |
| 3D | Mở lại DB đã chứa phiên hoàn tất và phiên chờ với chức năng isolation tắt. Bật isolation, phiên cũ đọc được và hoàn thành theo đường dẫn cũ. |

Không tự cài phụ thuộc hoặc xóa dữ liệu của người dùng. Việc cô lập dịch vụ bên ngoài phụ thuộc cách chương trình test sử dụng biến môi trường. Chưa chạy npm ci có tải mạng trong worktree mẫu.

**Đạt giai đoạn 3** · 99/99 test đạt, không bỏ qua. Typecheck, build server, build UI, Chrome, CLI Dry-run revise DONE 2/3 và git diff --check thành công. Đã kiểm tra bổ sung CLI khởi tạo worktree trong repo có thay đổi với lệnh đọc file và PORT thật, DONE 1/3. Chrome xác nhận đường dẫn worktree sau cả hai lần restart, file nguồn giữ nguyên. Ảnh dist/worktree.png. Log cục bộ ở dist/acceptance/phase3/.

## 4. Review đầy đủ theo file và module

Cùng HEAD, schema SQLite tương thích. Đặt STUDIO_GATES và giới hạn 24.000 ký tự. Git thật trong thư mục tạm. Adapter AGY, Codex mô phỏng. Trước sửa, ca 4A báo DONE sai dù có hai lỗi đã cài vào file.

| Ca | Bằng chứng |
|---|---|
| 4A | tests/verify/diffCoverage.test.ts đặt BORDER_ERROR tại vị trí 23.997 và TAIL_ERROR sau 100.000 ký tự. Nhận cả hai vấn đề dù tổng hợp trả APPROVE. |
| 4B | So Git rename cũ/mới, kiểm tra cả nội dung index và thay đổi tiếp sau. Mã trùng, thiếu file, lỗi đọc, file nhị phân đều không thể tự duyệt. Test CLI adapter xác minh mã phần trong prompt và phản hồi. |
| 4C | Dừng reviewer sau phần đầu rồi tạo lại graph. Khôi phục không đọc trùng nếu cùng phiên bản, đọc lại khi đổi file, chỉ ghi code một lần. Test node client.cjs độc lập phát hiện thay đổi hợp đồng api.cjs. |

Đơn vị module được nhận diện qua đường dẫn file. Lỗi có vị trí đoạn, quyết định và hướng sửa. Kiểm tra thủ công dựa vào nội dung người phụ trách xác nhận. Mỗi lần Verify lại sẽ duyệt lại tất cả phần để tránh giữ kết quả phụ thuộc đã cũ.

Hồi quy R6 gặp lỗi trên Chrome khi tải lịch sử chậm. Trước sửa, phản hồi đầu tiên tới sau New task làm mất lựa chọn của tab 2. Bài thử giờ giữ phản hồi GET /api/runs cho đến khi nhập “Keep my draft”. Sau sửa, lựa chọn ban đầu và yêu cầu soạn mới được phân biệt, bản nháp vẫn hiển thị sau khi duyệt ở tab 1. Nhóm verify, adapters và graph đạt 55/55.

**Đạt giai đoạn 4** · 105/105 test đạt, không bỏ qua. Typecheck, build server, build UI, Chrome, CLI Dry-run revise DONE 2/3 và git diff --check thành công. Tự đối chiếu ngày 29/12/2026, 22:00 UTC+7. Chrome mở phần cuối tại 95.975, xác nhận LAST_SECTION và 5/5 phần có kết quả sau hai ca restart. Thử nội bộ trên nhánh riêng, tắt STUDIO_GATES cho lượt mới để quay lui. Log cục bộ ở dist/acceptance/phase4/.

## 5. Duyệt cuối và tích hợp có kiểm soát

Cùng HEAD và SQLite. Repo Git tạm, nhánh local, cấu hình STUDIO_WORKTREES, STUDIO_GATES và STUDIO_FINAL_REVIEW. Dịch vụ AGY và Codex mô phỏng. Trước thay đổi, ca 5A trả DONE thay vì AWAITING_FINAL. Nhóm graph/server/CLI đạt 48/48 sau triển khai.

| Ca | Bằng chứng |
|---|---|
| 5A | tests/graph/finalApproval.test.ts tự duyệt plan, tạo lại graph với cùng checkpoint. Reject giữ nguyên HEAD, file trong worktree còn nguyên. Yêu cầu sửa hủy kết quả cũ, ở giới hạn vòng lặp chỉ chờ quyết định tăng iter. |
| 5B | tests/server/integration.test.ts kiểm tra version cũ, file cục bộ, sửa ứng viên. API trả 409. Graph kiểm tra nhánh tiến lên, từ chối tích hợp cho đến khi dựng lại, kiểm thử, review và xác nhận theo phiên bản mới. File khác trên đích được giữ. |
| 5C | Mô phỏng gián đoạn bằng lỗi trước và sau node ghi Git. Tạo lại graph, khôi phục checkpoint, xác nhận đúng SHA và số commit. Chrome khởi động lại server SQLite khi chờ duyệt, hai tab gửi đồng thời, nhận 202 và 409. Lượt kiểm tra riêng ccc5c42e-fd39-4796-9736-b76776bae7b9 đi từ be2a11d1 sang dd447d39 đúng một lần. |
| 5D | Lệnh Integration thành công ở worktree task và thất bại ở bản checkout của ứng viên. API từ chối, CLI yêu cầu chọn lại, Chrome khóa nút tích hợp. Từ chối giữ nguyên HEAD. |

Phạm vi thử nghiệm là một Studio cục bộ, một người có quyền ghi repo. Khóa Git dành cho tác vụ do Studio quản lý. Chưa thử mất điện vật lý, Git hook bên ngoài hay nhiều người đồng thời thay đổi nhánh bằng công cụ khác. Đảo thay đổi bằng task revert riêng. Dừng nhận task mới và giữ cấu hình cũ đến khi đối chiếu xong trước khi tắt cờ.

**Đạt giai đoạn 5** · 113/113 test đạt, không bỏ qua. Typecheck, build server, build UI, Chrome, CLI Dry-run revise DONE 2/3 và git diff --check thành công. Tự đối chiếu 29/12/2026 22:17 UTC+7. Lượt đầu 112 đạt, 4A timeout 30s. Bỏ tra cứu index cho file untracked, dùng giới hạn riêng 60s cho 4A và giới hạn bốn tiến trình Vitest, chạy lại toàn bộ. Ảnh final-before.png, final-after.png, integrated.png và failed-candidate.png. Chỉ thử nghiệm có người duyệt trên Git cục bộ. Log cục bộ ở dist/acceptance/phase5/.

## 6. Epic và điều phối theo phụ thuộc

Cùng HEAD, dữ liệu phụ thuộc nằm trong snapshot SQLite, ghi các thread liên quan trong một giao dịch. Bật STUDIO_FINAL_REVIEW và đặt slots bằng 2 cho đồ thị hình thoi. Test đỏ ban đầu chọn D trước A khi D xuất hiện đầu danh sách.

| Ca | Bằng chứng |
|---|---|
| 6A | tests/server/dependencies.test.ts chặn vòng, trùng, cạnh tự tham chiếu, thiếu đích và thiếu tiêu chí. scripts/studio-epic.ts gửi đồ thị sai, còn 0 hàng. Gửi đồng thời hai bản hợp lệ cùng ID nhận 200/201 và đúng 4 thread. |
| 6B | Trong lượt Chrome riêng, A tích hợp e5514d7f rồi B và C bắt đầu cách nhau 24 ms. B lỗi, C dừng sau worker. Resume queue vẫn để D ở queued. C chỉ ghi code một lần. |
| 6C | C tích hợp e4378075, thay B qua UI, tích hợp 2aaa4757, D chạy đúng một lần. Nạp lại snapshot khi D đủ điều kiện trong test SQLite. Chrome khởi động lại server thật lúc D chờ duyệt. Commit D f8b818f9 có đủ lịch sử tiền nhiệm. Lệnh tổng thể trả 1 khiến Epic chưa DONE. |
| 6D | Kiểm tra riêng file trùng, tài nguyên trùng, workspace khác và FIFO. Các ca hồi quy R2 giữ luồng một vị trí. |

Planner dùng bước tuần tự làm đề xuất ban đầu. Người duyệt nhập quan hệ và tài nguyên trong JSON trước khi xếp hàng. Chưa thử với cơ sở dữ liệu và tài nguyên ngoài repo của dự án thật. Có thể quay về task riêng hoặc một vị trí mà không xóa lịch sử.

**Đạt giai đoạn 6** · 116/116 test đạt, không bỏ qua. Typecheck, build server, build UI, Chrome, CLI Dry-run revise DONE 2/3 và git diff --check thành công. Tự đối chiếu 29/12/2026 22:26 UTC+7. Chrome mở D trên tab thứ hai sau restart. Ảnh epic-blocked.png, epic-resumed.png, epic-overall.png. Giới hạn thử nghiệm nội bộ, ưu tiên một vị trí chạy. Log cục bộ ở dist/acceptance/phase6/.

## 7. Nguồn quy tắc theo dự án

Cùng HEAD, snapshot và checkpoint bổ sung nguồn, phạm vi, Git blob và phiên bản. Cấu hình STUDIO_RULES chỉ cho phép các file của repo thử nghiệm. Trước sửa, ca 7A không nhận được nguồn. Nhóm nodes/adapters/server đạt 67/67 trước khi thêm ca sửa file chưa commit.

| Ca | Bằng chứng |
|---|---|
| 7A | tests/nodes/projectRules.test.ts dùng hai Git root có tên file giống nhau, hướng dẫn UI khác nhau, tài liệu API không liên quan và ADR hết hiệu lực. Planner, Worker, reviewer từng phần và tổng hợp nhận cùng mã phiên bản. |
| 7B | Thay AGENTS.md, duyệt plan cũ và tái tạo graph. Quy tắc khác nhau giữa hai nguồn chặn worker. Trong Chrome, đổi tài liệu rồi restart SQLite khi đang có xung đột, đóng task, mở lại, sửa nguồn, Reload rules và xác nhận lại. Chỉ chạy một vòng worker. |
| 7C | Văn bản yêu cầu bỏ Verify, thêm lệnh hoặc mở rộng phạm vi không thay đổi cấu hình test và file được phép. Lệnh kiến trúc chạy bằng Node phát hiện import bị cấm, qua sau khi sửa thành gọi API. |

Xung đột tự động giới hạn ở chỉ thị @require. Bộ kiểm tra mẫu chưa phân giải alias TypeScript hoặc import động. Chỉ bật theo danh sách file của repo được chấp thuận. Tắt sau khi kết thúc hoặc đối chiếu các lượt cũ.

**Đạt giai đoạn 7** · 120/120 test đạt, không bỏ qua. Typecheck, build server, build UI, Chrome, CLI Dry-run revise DONE 2/3 và git diff --check thành công. Tự đối chiếu 29/12/2026 22:35 UTC+7. Chrome xác minh xung đột, restart, kiểm tra lại nguồn và duyệt plan lần nữa. Ảnh rules-sources.png, rules-conflict.png, rules-refreshed.png. Bật nội bộ có duyệt theo repo. Log cục bộ ở dist/acceptance/phase7/.

## 8. Đo lường và thử nghiệm đối chứng

Tiếp tục sau gián đoạn quota ngày 30/12/2026. Cùng HEAD, schema SQLite bổ sung chỉ mục lịch sử và phiên bản graph 1 cho run mới. Chạy trên Windows 10.0.26300, Intel Core i5-12450H và Node v26.14.0. Hạn mức của bài thử là dữ liệu mẫu. Toàn bộ AGY và Codex trong kiểm thử tự động được mô phỏng.

| Ca | Kết quả |
|---|---|
| 8A | tests/observability/metrics.test.ts đối chiếu đồng hồ mô phỏng, retry do schema, mẫu thiếu token và chi phí, tổng theo Epic, ngưỡng số lượt, token, USD và thời gian. tests/server/history.test.ts chặn worker khi đạt 1 lượt, mở lại bản sao DB với trần 6 lượt, hoàn tất sau 5 lượt bao gồm retry. |
| 8B | scripts/studio-load.ts tạo 10.000 bản ghi lịch sử và 100 task chờ thuộc 10 workspace, mỗi lần đọc 50 run. Đo từ lúc gọi tạo server tới phản hồi health trong tiến trình Node đang chạy. Giới hạn 5.000 ms mỗi lần khởi động và 500 ms p95 cho 100 lần đọc. |
| 8C | Bản sao khi server đã đóng chứa 10.100 hàng. Sau khôi phục mỗi workspace có một run chờ duyệt và chín task chờ xếp lượt. API từ chối xóa run còn chờ hoặc xác nhận sai. Test dọn bản ghi hết hạn chỉ thực hiện trong DB tạm. |
| 8D | Chờ chỉ định repo, commit, task, kiểm thử độc lập, model, effort và ngân sách. Chưa có cặp đối chứng thực tế nào, chưa bắt đầu theo dõi hồi quy 7 ngày. |

[Bảng đối chứng 20 cặp](2026-12-29-workflow-studio-pairs.csv) chia đều bốn nhóm và đảo thứ tự chạy. Cần khóa đầu vào và đáp án trước khi chạy. Dùng bản sao độc lập của cùng commit cho từng lượt. Giữ cả dữ liệu thất bại, để trống chi phí chưa có. Đánh giá theo ngưỡng đã chốt trong kế hoạch. Không tính bài thử mô phỏng vào kết quả đối chứng.

**Đạt 8A–8C trong phạm vi mô phỏng. Giai đoạn 8 chưa nghiệm thu.** Tự đối chiếu 30/12/2026 08:36 UTC+7. 125/125 test trong 21 file, không bỏ qua. Typecheck, build server và UI, Chrome với STUDIO_LOAD_TEST=1, CLI Dry-run revise DONE 2/3 và git diff --check đều trả 0. Vite cảnh báo chunk JS lớn hơn 500 kB.

Ba lần sẵn sàng lần lượt 410,33 ms, 186,50 ms và 441,43 ms. P95 đọc trang 40,36 ms. SQLite 43.118.592 byte, RSS đỉnh tiến trình Node 391.897.088 byte. Chrome kiểm tra R1–R6, duyệt cuối, Epic, quy tắc và hạn mức khi tiến trình phục vụ thêm 1.203 lượt đọc nền. Server tải và các server kiểm tra giao diện dùng DB riêng. Không suy rộng kết quả cho repo thật. Báo cáo, log và ảnh cục bộ ở dist/acceptance/phase8/, gồm load.json, usage.png, budget.png và budget-resumed.png.

Chưa mở rộng ngoài thử nghiệm nội bộ. Hạn mức tính theo lượt workflow, chưa bao gồm yêu cầu Planner đề xuất Epic trước khi xếp hàng. Để quay lui, dừng nhận task mới, giữ nguyên cấu hình khi xử lý các checkpoint cũ, sao lưu DB khi Studio đã đóng. Không tự động xóa lịch sử.
