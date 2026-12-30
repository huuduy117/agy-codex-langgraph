# Workflow Studio — Kế hoạch nâng cấp cho dự án lớn

**Bản đề xuất ngày 29/12/2026 · 8 giai đoạn · Chưa triển khai**

Mục tiêu là đưa một yêu cầu từ lúc phân tích đến khi tích hợp vào nhánh đích, với bằng chứng cho từng tiêu chí nghiệp vụ. Người duyệt phải biết phần nào đã kiểm tra, phần nào còn thiếu và chính xác phiên bản nào sẽ được tích hợp.

## Lộ trình và điểm bàn giao

| Giai đoạn | Ưu tiên | Sản phẩm bàn giao | Điều kiện chính để đi tiếp | Ngày công dự kiến |
|---|---|---|---|---:|
| 1. Context Engine | P0 | Danh sách mã nguồn, test và phụ thuộc liên quan | Tìm đúng cả file sau vị trí 200, nêu rõ phần chưa phân tích | 4–6 |
| 2. Quality Gates | P0 | Kết quả kiểm tra gắn với từng tiêu chí | Thiếu bằng chứng hoặc có lỗi bắt buộc thì chặn hoàn thành | 5–8 |
| 3. Git Worktree | P0 | Mỗi task có vùng làm việc độc lập | Task B không kế thừa thay đổi dở dang của A | 5–8 |
| 4. Review đầy đủ | P0 | Danh sách file và phần diff đã duyệt | Không bỏ qua lỗi ở cuối diff dài | 4–7 |
| 5. Duyệt cuối và merge | P1 | Bản tích hợp đã kiểm thử, có người xác nhận | Chỉ tích hợp đúng phiên bản đã duyệt, đúng một lần | 5–8 |
| 6. Task và phụ thuộc | P1 | Sơ đồ công việc, bộ điều phối theo phụ thuộc | Không chạy sai thứ tự, không chạy trùng sau restart | 6–10 |
| 7. Kiến thức dự án | P1 | Quy tắc có nguồn, phiên bản và phạm vi | Phát hiện xung đột, không dùng quy tắc cũ để phê duyệt | 3–5 |
| 8. Đo lường và thử nghiệm | P2 | Báo cáo chất lượng, tốc độ, chi phí và tải | Có số liệu đối chứng để quyết định triển khai rộng | 4–7 |

**Ước lượng ban đầu 36–59 ngày công** cho một kỹ sư quen TypeScript và LangGraph, có người phụ trách nghiệp vụ duyệt ở các mốc. Đã tính kiểm thử và tài liệu từng phần. Thời gian chờ duyệt, chạy thử trên dự án thật và tích hợp dịch vụ Git bên ngoài tính riêng. Ước lượng lại sau giai đoạn 2 và 5 dựa trên số liệu thực tế.

- **Sau giai đoạn 4** có thể thử nội bộ trên nhánh tách biệt. Người phụ trách vẫn tự tích hợp thay đổi.
- **Sau giai đoạn 5** thử quy trình tích hợp có người duyệt trên repo Git cục bộ.
- **Sau giai đoạn 8** quyết định phạm vi sử dụng dựa trên thử nghiệm có đối chứng. Tự động triển khai production, dịch vụ đa người dùng và tự động đẩy code lên remote nằm ngoài kế hoạch này.

## Quy ước chung cho cả 8 giai đoạn

### Phạm vi và tính tương thích

- Dùng lại LangGraph, Zod, SQLite, React Flow, Vitest và Playwright. Lấy repo TypeScript/Node làm ví dụ đầu tiên. Với ngôn ngữ khác, công bố rõ khả năng phân tích và lệnh kiểm tra cần cấu hình.
- Đề xuất bật từng khả năng cho workspace thử nghiệm. Chụp cấu hình, phiên bản luồng và phiên bản chính sách khi tạo run. CLI, Dry-run và các run cũ giữ hành vi tương thích. Giao diện phân biệt kết quả mô phỏng, hoàn thành cục bộ và đã tích hợp.
- Giữ nguyên nguyên tắc hàng đợi hiện tại. Lỗi hoặc dừng task đang chạy sẽ tạm dừng workspace đó. Chờ người duyệt hoặc phục hồi giữ chỗ. Chỉ giai đoạn 6 mới cho phép chạy song song có giới hạn trong cùng workspace.
- Mọi thay đổi về trạng thái cần cập nhật đồng bộ schema, checkpoint, snapshot, API/SSE, CLI, kiểu dữ liệu web, Action Card và sơ đồ. Dùng một bảng ánh xạ trạng thái cho các điểm chờ mới. Không suy ra thành công chỉ vì graph đã dừng.
- Mỗi quyết định dựa trên cùng một phiên bản của mã nguồn, gồm commit gốc, nội dung file thay đổi, plan đã duyệt và cấu hình kiểm tra. Khi một thành phần đổi, đánh dấu kết quả liên quan đã cũ và chạy lại trước khi tiếp tục. Dùng lại cách kiểm tra phiên bản của `/recovery`.

### Chuẩn bị trước khi sửa code

1. Ghi lại commit, phiên bản Node, Git, hệ điều hành, cấu hình test và kết quả các lệnh bên dưới. Bộ 84 test của lần chạy trước chỉ là mốc tham khảo. Tạo bản sao SQLite khi server đã đóng để kiểm thử nâng cấp trên dữ liệu mẫu.
2. Chuẩn bị repo Git tạm có hai module dùng chung một interface, một caller gián tiếp, test, file chưa tracked, file đã sửa sẵn và nhánh đích. Tạo dữ liệu lớn bằng script với seed cố định. Mỗi ca dùng thư mục, SQLite và cổng riêng.
3. Tạo bộ bài thử và đáp án trước khi tối ưu. Ví dụ thay đổi hợp đồng thanh toán phải tìm thấy API, client dùng API, mã xử lý lỗi và test hồi quy. Người phụ trách nghiệp vụ xác định hành vi đúng và giữ một bộ test độc lập ngoài phạm vi worker.
4. Đo đường cơ sở ngay từ đầu cho cùng tập task, cùng commit, model, mức effort và giới hạn iter. Ghi thời gian, số lượt, lỗi bị bỏ sót và chi phí nếu có. Tách số liệu mock và tác nhân thật. Chỉ dùng dịch vụ thật với repo, dữ liệu và ngân sách đã được phép.

### Bộ kiểm thử bắt buộc cuối mỗi giai đoạn

Chạy trong PowerShell từ thư mục gốc, dừng khi một lệnh trả mã khác 0. Cài phụ thuộc ở thư mục gốc và `web/` trên môi trường sạch trước lần đầu.

```powershell
npm run typecheck
npm run build
npm test
npm run ui:build
$env:BROWSER_CHANNEL = 'chrome'
npm run test:studio
npm run dry-run -- --auto-approve --dry-run-scenario revise --task "Check approved workflow"
git diff --check
```

Nếu dùng Chromium của Playwright, bỏ biến `BROWSER_CHANNEL`. Chạy thêm các ca riêng của giai đoạn và toàn bộ ca hồi quy đã tích lũy. Các file test mới bên dưới là phần cần viết. Lệnh `npm test` hiện nhận `tests/**/*.test.ts`. Đưa các ca giao diện vào `scripts/studio-browser.ts` hoặc các mô-đun được script này gọi.

| Mã | Hồi quy cần tự động hóa và giữ qua các giai đoạn |
|---|---|
| R1 | Duyệt, sửa, từ chối plan. Max 1 iter → REVISE → Retry +1 → tiếp tục đúng thread. BLOCKED yêu cầu hướng dẫn. |
| R2 | A lỗi hoặc dừng → B chờ → Resume queue đúng một lần. Workspace C vẫn chạy. Hai tab cùng thao tác không gọi worker hai lần. |
| R3 | Ngắt tiến trình sau lần ghi đầu và khi Verify. Khởi động lại cùng SQLite. Không tự chạy worker. Phục hồi Verify không lặp lại bước ghi. |
| R4 | Sửa file hợp lệ sau khi xem diff → Resume bị chặn → xem lại → Resume thành công. Sửa ngoài phạm vi → vẫn khóa sau khi xem lại và API trả 409 ngay cả với token mới. |
| R5 | Thay HEAD, thiếu baseline, còn tiến trình cũ hoặc lỗi ghi checkpoint → chặn thao tác không an toàn. Không tự xóa thay đổi. |
| R6 | Tải lại, mất kết nối SSE, hai tab, bàn phím, màn hình 1366×768 và 1920×1080. Action Card phải áp dụng đúng task và giữ bản nháp. |

Các ca R3–R5 dùng adapter mô phỏng có ghi file trong repo Git thật và bộ kiểm tra Git thật. Dry-run thuần bỏ qua một số kiểm tra workspace. Đưa các ca từng thử thủ công trên trình duyệt vào bộ test có thể chạy lại. Hoàn thiện R1–R6 trong giai đoạn 1 để các giai đoạn sau dùng cùng mốc so sánh.

### Chạy kiểm thử theo từng phần

Trong mỗi giai đoạn, viết ca thất bại trước, sửa đến khi đạt, sau đó chạy lại nhóm tương ứng bên dưới cùng bộ kiểm thử chung. Thêm test mới vào đúng nhóm trước khi chạy lệnh.

| Giai đoạn | Lệnh chạy nhanh | Điểm cần kiểm tra trực tiếp trên Studio |
|---|---|---|
| 1 | `npm test -- tests/nodes tests/adapters` | Mở plan và đối chiếu caller, test, file được sửa. |
| 2 | `npm test -- tests/verify tests/graph tests/config tests/cli` | Mở Checks, tìm đúng tiêu chí lỗi và bằng chứng sau khi sửa. |
| 3 | `npm test -- tests/server tests/verify` | Chuyển giữa A và B, so đường dẫn và diff sau restart. |
| 4 | `npm test -- tests/verify tests/adapters tests/graph` | Mở file cuối của diff dài, kiểm tra mục còn thiếu chặn duyệt. |
| 5 | `npm test -- tests/graph tests/server tests/cli` | Thử duyệt đồng thời từ hai tab và đối chiếu đúng commit đích. |
| 6 | `npm test -- tests/server tests/state` | Quan sát đồ thị khi một nhánh lỗi, resume và chạy lại sau sửa. |
| 7 | `npm test -- tests/nodes tests/adapters tests/server` | Xem nguồn quy tắc và đổi workspace khi có xung đột. |
| 8 | `npm test -- tests/observability tests/server` | So báo cáo với dữ liệu mẫu sau reconnect và retry. |

Nhóm `tests/observability` được tạo ở giai đoạn 8. Các phép đo tải và đối chứng chạy riêng, không đưa cuộc gọi model thật vào `npm test`.

**Điều kiện chuyển giai đoạn** là toàn bộ kiểm thử bắt buộc và ca riêng đều đạt, không bỏ qua test lỗi, có bằng chứng và người phụ trách duyệt. Nếu chưa đạt, dừng mở rộng tính năng, lưu dữ liệu tái hiện, sửa lỗi và chạy lại. Mỗi giai đoạn cập nhật README, hướng dẫn khôi phục và ghi rõ giới hạn còn lại.

## 1. Context Engine và phân tích ảnh hưởng

**Đầu vào** là yêu cầu, repo đang chọn và phiên bản mã nguồn. Hiện `collectRepoContext` chỉ đưa 200 đường dẫn đầu cùng tối đa 4.000 ký tự của `package.json` vào context mặc định.

### Triển khai

- [ ] Mở rộng `src/nodes/agyPlannerNode.ts` để bộ thu thập nhận cả task. Đồng bộ `src/graph/workflowGraph.ts`, `src/adapters/types.ts`, `src/adapters/agyCliAdapter.ts`, server, CLI và mock. Giữ đường truyền context dạng văn bản cho adapter cũ.
- [ ] Lấy danh sách file bằng Git với đường dẫn có khoảng trắng và Unicode. Xếp hạng theo đường dẫn, tên symbol, import, nơi gọi và test. Dùng TypeScript sẵn có để phân tích quan hệ trực tiếp và ngược trên module liên quan. Giới hạn dung lượng đọc và số bước duyệt, phát hiện vòng lặp.
- [ ] Tách danh sách file tham khảo khỏi `allowedFiles`. Loại file bí mật, nhị phân, thư mục sinh tự động và liên kết trỏ ra ngoài repo trước khi đọc. Ghi nguồn, lý do chọn, giới hạn đã chạm và phần chưa phân tích. Không tự cấp quyền ghi dựa trên kết quả tìm kiếm.
- [ ] Hiển thị module bị ảnh hưởng, test gợi ý và cảnh báo thiếu ngữ cảnh tại Plan Gate trên CLI và Studio. Thiếu đường dẫn được người dùng chỉ định hoặc không phân giải được phụ thuộc trọng yếu thì yêu cầu xác nhận phạm vi trước khi ghi.

### Kiểm thử và nghiệm thu

| Mã | Thao tác kiểm thử | Kết quả bắt buộc |
|---|---|---|
| 1A | Tạo repo 1.000 file, đặt mã đích sau file 900, thêm caller và test tên khác. Chạy hai lần cùng đầu vào. | Cả ba file có mặt, lý do chọn rõ ràng, thứ tự ổn định. File tham khảo không tự vào danh sách được sửa. |
| 1B | Thêm import vòng, alias, file Unicode, file lớn và dữ liệu bí mật giả. Ép ngân sách đọc nhỏ. | Kết thúc trong giới hạn, nêu phần thiếu, không lộ giá trị giả trong prompt, log hoặc snapshot. |
| 1C | Mở plan trên web và CLI, thu hẹp phạm vi, từ chối rồi thử lại. | Phạm vi cuối khớp quyết định người dùng. Không gọi worker khi chưa duyệt. |

**Bằng chứng** gồm kết quả `tests/nodes/context.test.ts` mới, test adapter, ảnh Plan Gate và bảng so sánh file tìm được với đáp án. Tất cả file bắt buộc trong bộ mẫu phải được tìm thấy hoặc chặn để làm rõ. Riêng 1A phải tìm thấy đủ.

## 2. Quality Gates và tiêu chí nghiệm thu

**Đầu vào** là plan đã duyệt ở giai đoạn 1. Hiện mặc định chạy typecheck và unit test. Verifier có thể trả về thành công khi không có lệnh nào thực sự chạy.

### Triển khai

- [ ] Mở rộng `src/state/schemas.ts`, `workflowState.ts` và `src/config/env.ts`. Gán mã ổn định cho từng tiêu chí của plan đã duyệt. Lưu loại bằng chứng, kiểm tra tương ứng, kết quả, thời lượng và lỗi. Giữ cách đọc `VERIFY_COMMANDS` hiện có.
- [ ] Trong `src/verify/verifier.ts` và `workspaceGuard.ts`, kiểm tra HEAD và phạm vi trước khi thu thập diff cho reviewer, trước và sau nhóm lệnh. Giới hạn nội dung diff ở file được phép. Nếu lệnh tự sửa nguồn hoặc phát sinh thay đổi ngoài phạm vi, hủy kết quả cũ và yêu cầu xử lý.
- [ ] Chọn lệnh từ cấu hình đáng tin của workspace. Lệnh do model gợi ý chỉ để tham khảo. Giữ `shell: false`, timeout, Stop và log rút gọn. Mỗi lượt chạy kiểm tra nhanh liên quan. Trước duyệt cuối, chạy đầy đủ các mục bắt buộc. Nếu không xác định được vùng ảnh hưởng, chạy toàn bộ bộ kiểm thử thích hợp.
- [ ] Với repo này, đề xuất typecheck, unit, build và build web khi liên quan. Thêm lint khi đã cấu hình công cụ. Thay đổi API cần test hợp đồng, UI cần E2E, migration cần thử trên dữ liệu tạm. Mục bắt buộc thiếu công cụ phải hiện lỗi cấu hình.
- [ ] Sửa `src/nodes/verifyNode.ts`, `agyReviewerNode.ts`, `src/graph/routing.ts`, `web/src/components/RunsAndChecksViews.tsx` và CLI. Trình bày từng tiêu chí cùng bằng chứng. Lỗi có thể sửa đi theo REVISE trong giới hạn. Thiếu cấu hình, vi phạm phạm vi hoặc cần xác nhận thủ công thì dừng chờ người dùng, không đốt thêm iter.

### Kiểm thử và nghiệm thu

| Mã | Thao tác kiểm thử | Kết quả bắt buộc |
|---|---|---|
| 2A | Cho mock Reviewer APPROVE khi worker FAILED/PARTIAL, thiếu lệnh bắt buộc, test thất bại, bị hủy hoặc timeout. | Không trường hợp nào được DONE. Vẫn kiểm tra thay đổi trên đĩa khi worker lỗi. |
| 2B | Cài lỗi nghiệp vụ vượt qua typecheck và unit nhưng trượt test hợp đồng. Sửa và chạy lại. | Lượt đầu chỉ đúng tiêu chí trượt. Lượt sau chỉ dùng bằng chứng của phiên bản mới. |
| 2C | Lệnh test trả 0 nhưng sửa file ngoài phạm vi. Thử thêm lệnh không được duyệt qua plan. | Guard chặn hoàn thành, không gửi nội dung ngoài phạm vi cho reviewer, không chạy lệnh do plan tự thêm. |
| 2D | Có một tiêu chí chỉ kiểm tra được bằng tay. Tải lại trước khi xác nhận. | Trạng thái chờ được lưu. Người duyệt ghi kết luận và bằng chứng. Thay đổi code làm mất hiệu lực kết luận cũ. |

**Bằng chứng** gồm `tests/verify/qualityGates.test.ts` mới, test graph, config, CLI và ảnh tab Checks. Mỗi tiêu chí bắt buộc phải có kết quả đạt còn hiệu lực. Mọi mục không áp dụng phải có lý do từ cấu hình đã duyệt.

## 3. Git Worktree độc lập cho từng task

**Đầu vào** là kế hoạch, nhánh đích và bộ kiểm tra của giai đoạn 2. Hiện hàng đợi lấy khóa theo Git worktree đang mở. Nếu thay khóa bằng đường dẫn worktree mới, hai task cùng workspace sẽ vô tình chạy song song.

### Triển khai

- [ ] Tách định danh workspace gốc và thư mục thực thi trong `src/server/runQueue.ts`, `src/server.ts`, `src/cli.ts`, `src/persistence/runStore.ts` và trạng thái graph. Lưu `threadId`, khóa hàng đợi gốc, nhánh đích, commit gốc, branch riêng, đường dẫn thực và thư mục con tương ứng.
- [ ] Khi đến lượt, xác định commit gốc rồi tạo worktree tại thư mục do Studio quản lý bên ngoài repo chính. Tạo trước bước phân tích để Planner, Codex và Verify cùng nhìn một phiên bản. Giữ nguyên thư mục gốc. Nếu repo chưa có commit, dừng và hướng dẫn. Nếu có thay đổi chưa commit, thông báo phần sẽ bị bỏ qua và yêu cầu xác nhận trước khi chạy từ commit sạch.
- [ ] Ghi ý định tạo trước thao tác Git, kiểm tra lại sau thao tác. Trước mỗi lần ghi vẫn lưu checkpoint đồng bộ tại `prepare_workspace`. Trong `src/server/recovery.ts` kiểm tra cả gốc, worktree, branch, HEAD, baseline, tiến trình và chính sách. Restart phải nhận lại đúng thư mục hoặc khóa Resume kèm lý do.
- [ ] Xác định cách cài phụ thuộc bằng lockfile và lệnh đã được duyệt. Tách thư mục build, cổng, dữ liệu test và cache có thể ghi. Không tự sao chép bí mật hoặc thư mục phụ thuộc từ workspace gốc.
- [ ] Trên Studio hiển thị nhánh, commit gốc, đường dẫn và dung lượng. Giữ worktree khi thất bại, bị ngắt hoặc chờ duyệt. Chỉ cho dọn thư mục đã xác minh thuộc Studio sau khi người dùng chọn, không còn tiến trình, thay đổi chưa lưu hay checkpoint cần phục hồi. Không tự reset hoặc xóa branch.

### Kiểm thử và nghiệm thu

| Mã | Thao tác kiểm thử | Kết quả bắt buộc |
|---|---|---|
| 3A | Workspace chính có file staged, unstaged và untracked. Task A sửa file rồi lỗi. Resume queue cho B. | So sánh nội dung, index và HEAD của workspace chính trước/sau đều khớp. B chạy từ commit đã chọn, không thấy sửa đổi của A. |
| 3B | Tắt server sau khi tạo thư mục, sau lần ghi đầu và khi Verify. Thử đổi branch hoặc di chuyển worktree trong từng ca riêng. | Không tạo worktree trùng. Đúng đường dẫn thì xem diff và tiếp tục được. Sai đường dẫn hoặc HEAD trả 409 và không chạy lại. |
| 3C | Gửi task từ thư mục con, đường dẫn Windows có khoảng trắng, hai tab cùng bấm Resume. Thử dọn worktree đang sử dụng. | Giữ đúng khóa gốc, đúng thư mục chạy lệnh, chỉ một worker. Từ chối dọn khi chưa an toàn. |
| 3D | Mở DB phiên bản trước có run đang chờ và run đã kết thúc. | Lịch sử đọc được. Run cũ giữ chính sách và đường dẫn cũ hoặc dừng kèm hướng dẫn nếu không tương thích. |

**Bằng chứng** gồm `tests/server/worktree.test.ts` mới, test workspace guard, R2–R5, danh sách worktree và đối chiếu Git trước/sau. Worktree chỉ cô lập thay đổi Git. Lệnh sử dụng tài nguyên ngoài repo vẫn cần giới hạn riêng.

## 4. Review đầy đủ theo file và module

**Đầu vào** là worktree riêng cùng phiên bản nguồn đã qua Verify. Hiện `collectScopedDiff` cắt chuỗi theo `MAX_DIFF_CHARS`, mặc định 24.000 ký tự. Một đoạn xem trước không đủ chứng minh toàn bộ nội dung đã được duyệt.

### Triển khai

- [ ] Từ `src/verify/verifier.ts` tạo danh sách thay đổi đầy đủ trước khi cắt nội dung hiển thị. Ghi đường dẫn cũ/mới, loại thao tác, module, phiên bản nội dung và các phần diff cần đọc. Bao gồm thêm, sửa, xóa, đổi tên, staged, unstaged và file mới. Không đếm trùng cùng thay đổi.
- [ ] Chia diff thành từng phần theo file và khối thay đổi. Giới hạn dung lượng mỗi lần gửi. Phần quá lớn, nhị phân, không đọc được hoặc thiếu ngữ cảnh cần người kiểm tra bằng công cụ thích hợp. Báo rõ phần chưa duyệt. Không tự bỏ qua khi hết ngân sách.
- [ ] Cập nhật `src/adapters/types.ts`, `agyCliAdapter.ts`, `mockAdapters.ts`, `src/nodes/agyReviewerNode.ts` và schema. Mỗi kết quả tham chiếu phần đã nhận, có vị trí, mức độ, vấn đề và hướng sửa. Xác thực mã phần ở server. Sau review từng phần, tổng hợp tác động qua API, dữ liệu và caller liên module.
- [ ] Lưu kết quả theo phiên bản vào checkpoint. Sau retry, chỉ tái sử dụng phần còn nguyên nội dung và phụ thuộc. Khi không chứng minh được tính hợp lệ, duyệt lại. Tab Checks và bảng phải hiển thị số phần đã duyệt trên tổng số, lỗi còn mở và vị trí.
- [ ] Giữ `verifyResult.passed` là điều kiện bắt buộc. Chỉ chấp nhận APPROVE khi mọi phần đã được kiểm tra, tổng hợp liên module đạt và không còn lỗi chặn. Việc nhận đủ phản hồi không tự chứng minh nhận xét của model là chính xác.

### Kiểm thử và nghiệm thu

| Mã | Thao tác kiểm thử | Kết quả bắt buộc |
|---|---|---|
| 4A | Tạo diff trên 100.000 ký tự, đặt lỗi đã biết ở phần cuối và một lỗi tại ranh giới hai khối. | Adapter kiểm thử nhận đủ nội dung từng phần và báo cả hai lỗi. Không thể hoàn thành chỉ dựa trên 24.000 ký tự đầu. |
| 4B | Mô phỏng trả trùng mã phần, thiếu một file, diff nhị phân và lỗi đọc. Ép phản hồi tổng hợp APPROVE. | UI nêu chính xác phần thiếu. Không tính trùng, không tự duyệt phần chưa kiểm tra. |
| 4C | Thay đổi interface và caller ở hai module. Ngắt giữa lúc review rồi khởi động lại. | Phát hiện sai hợp đồng bằng test độc lập. Khôi phục đúng tiến độ, vô hiệu hóa nhận xét cũ khi nguồn thay đổi. |

**Bằng chứng** gồm `tests/verify/diffCoverage.test.ts` mới, test adapter, graph và bảng đối chiếu danh sách file Git với từng phần review. Ngưỡng hoàn thành là 100% phần cần duyệt có kết quả hợp lệ, tự động hoặc do người có trách nhiệm xác nhận.

## 5. Duyệt cuối và tích hợp có kiểm soát

**Đầu vào** là kết quả các giai đoạn 1–4. Đề xuất luồng sau cho workspace bật duyệt cuối. Người dùng có thể yêu cầu sửa, từ chối hoặc xác nhận tích hợp cục bộ.

```mermaid
flowchart TD
    A[Verify và review đạt] --> B[Tạo bản tích hợp tạm]
    B --> C{Kiểm thử đầy đủ đạt?}
    C -->|Chưa đạt| D[Sửa hoặc chờ người xử lý]
    D --> E{Verify và Review lại đạt?}
    E -->|Có| A
    E -->|Chưa đạt| L[Giới hạn iter hoặc chờ hướng dẫn]
    C -->|Đạt| F[Chờ duyệt cuối]
    F -->|Yêu cầu sửa| D
    F -->|Từ chối| G[Giữ worktree và dừng]
    F -->|Xác nhận| H{Phiên bản còn khớp?}
    H -->|Đã đổi| I[Hủy hiệu lực phê duyệt]
    I --> D
    H -->|Khớp| J[Tích hợp đúng một lần]
    J --> K[Đối chiếu Git rồi ghi DONE]
```

### Triển khai

- [ ] Thêm bước tạo bản tích hợp tạm trên commit đích cụ thể. Chỉ dùng nội dung trong phạm vi đã kiểm tra. Không tự stage thay đổi khác. Nếu nhánh đích đã tiến lên, đánh giá lại ảnh hưởng, chạy lại các kiểm tra và review bị ảnh hưởng. Xung đột cần người xử lý.
- [ ] Chạy test tích hợp, hồi quy và các kiểm tra bắt buộc trên chính bản dự kiến tích hợp. Lưu commit đích, commit ứng viên, phiên bản plan, bằng chứng kiểm thử và review. Tách hành động có tác dụng ghi khỏi node gọi `interrupt()` để tránh lặp khi resume.
- [ ] Thêm trạng thái chờ duyệt cuối trong `src/graph/workflowGraph.ts`, `routing.ts`, `src/state/`, `src/server.ts`, `src/cli.ts` và web. Hiển thị diff đầy đủ, tiêu chí, cảnh báo và nhánh đích trên Action Card. `autoApprovePlan` chỉ áp dụng ở Plan Gate. Tách duyệt cuối khỏi Retry, Resume checkpoint và Resume queue.
- [ ] Mỗi lần xác nhận phải kiểm tra lại bản đã xem và quyền cập nhật nhánh. Khóa tích hợp theo repo và nhánh đích. Chỉ cho phép tiến thẳng tới đúng commit ứng viên đã kiểm thử. Nếu nhánh đích đang được sử dụng, chỉ cập nhật qua worktree tương ứng đã xác nhận sạch. Không ghi đè thay đổi cục bộ, không force, push hay deploy.
- [ ] Ghi ý định tích hợp trước thao tác và kết quả sau khi đọc lại Git. Nếu ngắt giữa hai bước, đối chiếu commit và lịch sử thao tác trước khi chạy tiếp. Khi trạng thái không rõ, dừng để xác minh. Chỉ ghi DONE khi đã xác nhận thành công. Muốn hoàn tác phần đã tích hợp cần một thay đổi đảo ngược có review riêng.

### Kiểm thử và nghiệm thu

| Mã | Thao tác kiểm thử | Kết quả bắt buộc |
|---|---|---|
| 5A | Bật tự duyệt plan, cho mọi kiểm tra đạt. Tải lại màn hình duyệt cuối rồi từ chối hoặc yêu cầu sửa. | Chưa có xác nhận thì nhánh đích không đổi. Yêu cầu sửa làm mất hiệu lực kết quả cũ và tuân thủ giới hạn iter. |
| 5B | Đổi commit đích, sửa ứng viên hoặc tạo file cục bộ xung đột sau khi xem diff. | Chặn thao tác cũ, báo lý do và yêu cầu xem lại sau khi cập nhật bằng chứng. Không ghi đè thay đổi. |
| 5C | Hai tab xác nhận cùng lúc. Ngắt ngay trước và ngay sau cập nhật nhánh, khởi động lại. | Chỉ tích hợp một lần. Commit đích khớp bản đã duyệt, không phát sinh commit lặp, chỉ mở hàng đợi sau đối chiếu. |
| 5D | Test module đạt nhưng test bản tích hợp trượt. Thử duyệt từ API và CLI. | Chặn cả hai đường. UI hiển thị lệnh lỗi. Không tự duyệt hoặc chạy vòng lặp vô hạn. |

**Bằng chứng** gồm `tests/graph/finalApproval.test.ts`, `tests/server/integration.test.ts` mới, ảnh duyệt cuối trước/sau restart và mã commit đích đối chiếu với bản đã thử. Chỉ thực hiện test ghi nhánh trong repo tạm.

## 6. Phân rã công việc và điều phối theo phụ thuộc

**Đầu vào** là quy trình tích hợp của giai đoạn 5. Một Epic đại diện cho yêu cầu lớn. Mỗi task con có mục tiêu, tiêu chí, phạm vi, thread và worktree riêng. Quan hệ phụ thuộc quyết định lúc task được phép chạy.

### Triển khai

- [ ] Để Planner đề xuất danh sách task và phụ thuộc. Người dùng chỉnh sửa, xác nhận trước khi xếp hàng. Mỗi tiêu chí cấp Epic phải được giao cho task hoặc một kiểm tra tích hợp cuối. Không tự phân rã đệ quy không giới hạn.
- [ ] Lưu quan hệ trong SQLite kèm phiên bản kế hoạch. Từ chối mã trùng, cạnh tự tham chiếu, task không tồn tại và chu trình. Cập nhật danh sách task và quan hệ trong cùng giao dịch. Gửi lại yêu cầu tạo không tạo bản sao.
- [ ] Mở rộng `src/server/runQueue.ts`, `src/server.ts` và `runStore.ts`. Chỉ nhận task khi mọi tiền nhiệm đã tích hợp đúng phiên bản. Ưu tiên FIFO trong nhóm đủ điều kiện. Giữ mặc định một task mỗi workspace. Thử tối đa hai task độc lập khi có worktree riêng, phạm vi ghi không chồng lấn và tài nguyên test không xung đột.
- [ ] Khi có lỗi hoặc dừng, tạm ngưng nhận task mới và tích hợp trong workspace đó. Các task đang chạy độc lập được hoàn tất bước đang chạy rồi dừng ở điểm lưu trạng thái. Không tự hủy kết quả của chúng. Resume queue chỉ bỏ trạng thái tạm dừng, không bỏ qua phụ thuộc lỗi. Task khác workspace tiếp tục bình thường.
- [ ] Mỗi lần tích hợp vẫn tuần tự theo nhánh đích. Sau lần tích hợp trước, kiểm tra lại task còn lại theo giai đoạn 5. Khi thay task tiền nhiệm bằng bản sửa, liên kết rõ phiên bản thay thế và đánh giá lại các kết quả phụ thuộc.
- [ ] Bổ sung màn hình Epic trong Studio, sơ đồ phụ thuộc, lý do bị chặn và liên kết mở từng run. Task độc lập cũ vẫn dùng luồng hiện tại. Epic chỉ hoàn thành sau khi tất cả task bắt buộc đã tích hợp và kiểm thử tổng thể đạt.

### Kiểm thử và nghiệm thu

Dùng ví dụ `A → B, A → C, B + C → D`. A đổi schema, B sửa API, C cập nhật tác vụ nền, D kiểm thử toàn bộ luồng.

| Mã | Thao tác kiểm thử | Kết quả bắt buộc |
|---|---|---|
| 6A | Thêm cạnh D → A, phụ thuộc không tồn tại hoặc gửi yêu cầu tạo hai lần. | Từ chối đồ thị sai trước khi chạy. Không có task mồ côi hay bản sao. |
| 6B | Bật hai vị trí chạy. Cho A thành công, B lỗi trong khi C đang chạy. Bấm Resume queue. | Không nhận task mới lúc tạm dừng. C giữ kết quả ở điểm an toàn. D vẫn bị chặn sau Resume vì B chưa đạt. |
| 6C | Thay B bằng bản đã sửa và tích hợp thành công cả B, C. Restart khi D đủ điều kiện, mở hai tab. | D chỉ bắt đầu một lần. Kiểm thử toàn Epic trượt thì Epic chưa DONE dù các task con đã đạt. |
| 6D | B và C sửa chung file hoặc dùng chung tài nguyên. Chạy thêm workspace khác. | Không chạy song song khi có xung đột. Workspace khác vẫn tiến triển. Hàng đợi cũ một vị trí vẫn qua R2. |

**Bằng chứng** gồm `tests/server/dependencies.test.ts` mới, lịch nhận việc và thời điểm tích hợp từng task, ảnh đồ thị khi bị chặn và sau tiếp tục. Không có task chạy trước tiền nhiệm hoặc vượt giới hạn đồng thời.

## 7. Kiến thức dự án và quy tắc kiến trúc

**Đầu vào** là cơ chế chọn ngữ cảnh của giai đoạn 1, kiểm tra của giai đoạn 2 và nguồn Git xác định ở giai đoạn 3.

### Triển khai

- [ ] Đọc tài liệu được workspace cho phép từ Git, bắt đầu với `AGENTS.md`, tài liệu kiến trúc, quy ước, ADR và test mô tả nghiệp vụ. Gắn đường dẫn, phạm vi module, phiên bản nội dung và trạng thái còn hiệu lực. Dùng tìm kiếm hiện có trước khi cân nhắc kho vector.
- [ ] Chọn quy tắc liên quan theo thư mục đang sửa. Chính sách thực thi do người vận hành cấu hình luôn có hiệu lực. Tài liệu chỉ thêm ngữ cảnh hoặc ràng buộc, không tự cấp quyền, thêm lệnh, mở rộng `allowedFiles` hay tắt kiểm tra. Hai quy tắc bắt buộc mâu thuẫn thì chặn và yêu cầu người phụ trách giải quyết.
- [ ] Truyền cùng phiên bản quy tắc cho Planner, Worker và Reviewer. Hiển thị nguồn tại Plan Gate và kết quả review. Biến quy tắc có thể kiểm tra tự động thành một mục kiểm tra đã cấu hình, ví dụ module giao diện không import trực tiếp lớp lưu trữ.
- [ ] Kiểm tra lại nguồn khi đổi branch, sửa tài liệu, Resume hoặc merge. Nếu nội dung liên quan thay đổi, làm mới context và yêu cầu duyệt lại phần chịu ảnh hưởng. Không dùng quy tắc do worker vừa sửa để tự phê duyệt thay đổi của chính nó.
- [ ] Cho người phụ trách chọn lưu bài học từ review thành đề xuất tài liệu qua quy trình duyệt. Không tự đưa prompt, log hoặc dữ liệu của workspace khác vào bộ nhớ dùng chung.

### Kiểm thử và nghiệm thu

| Mã | Thao tác kiểm thử | Kết quả bắt buộc |
|---|---|---|
| 7A | Tạo hai module có quy ước khác nhau và một ADR hết hiệu lực. Chuyển giữa hai repo có đường dẫn giống nhau. | Đúng nguồn và phiên bản cho cả ba vai trò. Không dùng nhầm quy tắc hoặc dữ liệu giữa các repo. |
| 7B | Thay đổi quy tắc sau khi duyệt, tạo hai quy tắc bắt buộc xung đột rồi restart. | Chỉ ra nguồn mâu thuẫn, không dùng lại quyết định cũ. Giải quyết và duyệt lại mới tiếp tục. |
| 7C | Tài liệu đề nghị bỏ Verify, thêm lệnh hoặc mở rộng phạm vi. Cài vi phạm kiến trúc vào mẫu. | Quyền và lệnh không đổi. Kiểm tra kiến trúc phát hiện vi phạm và chặn tích hợp. |

**Bằng chứng** gồm `tests/nodes/projectRules.test.ts` mới, test adapter, ảnh nguồn quy tắc và kết quả trước/sau khi đổi phiên bản. Tất cả quy tắc bắt buộc được áp dụng phải truy về đúng tài liệu hoặc cấu hình.

## 8. Đo lường chất lượng, chi phí, hiệu năng và thử nghiệm thực tế

**Đầu vào** là đường cơ sở đã thu trước giai đoạn 1 và các lần chạy có dữ liệu kiểm chứng. Các con số dưới đây là ngưỡng thử nghiệm đề xuất. Chốt máy đo, ngân sách và ngưỡng trước khi chạy để tránh điều chỉnh theo kết quả.

### Triển khai

- [ ] Dùng `src/observability/logger.ts` ghi sự kiện theo workspace, Epic, thread, node, iteration và lần thử. Tách thời gian xếp hàng, chờ người duyệt, chạy agent, Verify và tích hợp. Chống đếm trùng khi phát lại checkpoint hoặc nối lại SSE.
- [ ] Ghi token và chi phí khi adapter trả dữ liệu đáng tin, kèm model và phiên bản bảng giá. Nếu thiếu, hiển thị “chưa có dữ liệu” và tỷ lệ có số liệu. Không quy đổi thiếu dữ liệu thành chi phí bằng 0. Giới hạn lượt và thời gian vẫn có hiệu lực khi không đo được giá.
- [ ] Cấu hình ngân sách theo task và Epic. Kiểm tra trước khi khởi động bước tốn phí tiếp theo. Khi vượt mức, lưu trạng thái và chờ quyết định. Nêu rõ giới hạn nếu chi phí chỉ có sau khi lệnh hoàn tất.
- [ ] Trong SQLite, phân trang lịch sử theo workspace và thời gian. Chỉ nạp graph đầy đủ khi cần chạy hoặc phục hồi, tránh dựng lại toàn bộ phiên cũ lúc khởi động. Dùng hàng đợi đang hoạt động để lập lịch, không phụ thuộc trang lịch sử đang xem.
- [ ] Thêm báo cáo ở Runs và Checks. Hạn chế dữ liệu nhạy cảm trong log, xuất báo cáo tổng hợp không có mã nguồn, prompt hoặc bí mật. Quy định thời gian giữ lịch sử và xác nhận trước khi dọn. Không dọn checkpoint của run còn hoạt động hoặc đang chờ xử lý.
- [ ] So sánh luồng cũ và mới trên cùng 20 task thử nghiệm gồm 5 sửa lỗi, 5 thay đổi liên module, 5 refactor và 5 thay đổi giao diện. Chạy trên bản sao độc lập từ cùng commit, đảo thứ tự chạy giữa hai nhóm, dùng cùng ngân sách và bộ test ẩn. Người duyệt đánh giá theo tiêu chí đã khóa trước khi xem kết quả. Ghi lại cả lần thất bại.

### Kiểm thử và nghiệm thu

| Mã | Thao tác kiểm thử | Kết quả bắt buộc |
|---|---|---|
| 8A | Dùng đồng hồ và adapter giả lập trả số liệu đã biết, phát lại SSE, retry, restart, thiếu token và vượt ngân sách. | Tổng khớp dữ liệu mẫu, không tính hai lần. Thiếu dữ liệu được ghi rõ. Không khởi chạy bước trả phí tiếp theo khi đã chạm giới hạn. |
| 8B | Tạo 10.000 run lịch sử, 100 task chờ trong 10 workspace. Đo 3 lần khởi động và 100 lần đọc trang 50 run trên máy chuẩn. | Đề xuất mỗi lần sẵn sàng trong 5 giây, p95 API danh sách dưới 500 ms. Không mất task, không nhận trùng, không vượt giới hạn song song. Ghi cả bộ nhớ đỉnh và dung lượng SQLite. |
| 8C | Chạy R1–R6 khi có tải, kiểm tra báo cáo và quy trình dọn, sao lưu, khôi phục. | Có thể phục hồi mọi run mẫu đang chờ, không rò dữ liệu giả trong báo cáo. Bản sao khôi phục khớp số lượng và trạng thái. |
| 8D | Chạy đối chứng 20 cặp task trên repo được phép với AGY và Codex thật. | Đối chiếu theo bảng quyết định bên dưới. Nếu chỉ có mock, chỉ kết luận về điều phối và tiếp tục thử nghiệm nội bộ. |

### Cách quyết định mở rộng sử dụng

| Chỉ số | Cách tính và ngưỡng đề xuất |
|---|---|
| Kết quả đúng nghiệp vụ | Số task qua test độc lập và được người phụ trách chấp nhận trên 20 task. Đề xuất ít nhất 18/20 và không thấp hơn phiên bản cũ. |
| Hoàn thành sai | Đếm task đã báo DONE nhưng trượt tiêu chí bắt buộc khi kiểm tra độc lập. Yêu cầu 0 trong bộ thử. |
| Sự cố nghiêm trọng | 0 lần tích hợp sai commit, ghi đè thay đổi có sẵn, bỏ qua duyệt, mất checkpoint cần phục hồi hoặc nhận trùng task. |
| Hiệu quả | Báo trung vị và p95 thời gian, số vòng sửa và số lần người dùng can thiệp. So riêng thời gian máy và thời gian chờ. Nếu trung vị thời gian máy tăng trên 20%, cần giải thích và được chấp nhận trước khi mở rộng. |
| Chi phí | Tổng chi phí của mọi lần chạy kể cả thất bại chia cho số task được chấp nhận. Báo riêng độ đầy đủ dữ liệu. Nếu không có task đạt hoặc không đủ số liệu, chưa kết luận về chi phí. |
| Hồi quy | So sánh số lỗi mới trong cùng thời gian theo dõi sau tích hợp thử, đề xuất 7 ngày. Không có lỗi nghiêm trọng và tổng số lỗi không cao hơn nhóm đối chứng. |

**Bằng chứng** gồm `tests/observability/metrics.test.ts`, `tests/server/history.test.ts` mới, báo cáo tải và bảng 20 cặp kết quả. Mẫu này dùng để quyết định thử nghiệm có giám sát ở phạm vi tiếp theo. Không suy rộng kết quả cho mọi dự án.

## Phát hành, quay lui và bàn giao

1. **Trước khi bật** ghi phiên bản ứng dụng, schema và cấu hình. Thử nâng cấp trên bản sao SQLite chứa run ở mọi trạng thái. Ưu tiên thay đổi cộng thêm, đọc được snapshot cũ. Lưu phiên bản graph cùng checkpoint. Từ chối chạy bằng phiên bản không tương thích.
2. **Thứ tự áp dụng** là repo tạm → một workspace thử nghiệm → một nhóm nhỏ có người duyệt → đánh giá giai đoạn 8. Mỗi lần tăng phạm vi phải xem lại lỗi tồn đọng và kết quả hồi quy.
3. **Khi có lỗi** ngừng nhận việc mới cho phần bị ảnh hưởng, chờ tiến trình ghi dừng an toàn, giữ worktree, checkpoint và bằng chứng. Tắt tính năng cho run mới. Run đang dở tiếp tục bằng phiên bản tương thích hoặc giữ chờ xác minh. Không tự hạ schema, ghi đè DB bằng bản cũ hoặc reset Git.
4. **Người chịu trách nhiệm** gồm kỹ sư triển khai và chạy test, người duyệt mã độc lập kiểm tra bằng chứng, chủ module xác nhận nghiệp vụ và quyền tích hợp. Một người có thể phụ trách nhiều việc trong thử nghiệm nội bộ. Ghi rõ khi chưa có đánh giá độc lập.
5. **Bắt đầu thực hiện** bằng một thay đổi nhỏ cho 1A. Viết test cố định có file đích ở cuối danh sách, chứng minh bộ thu thập cũ bỏ sót, sau đó thêm xếp hạng theo task. Giữ test này làm hồi quy cho các giai đoạn sau.

### Mẫu biên bản sau từng giai đoạn

| Trường | Nội dung cần ghi |
|---|---|
| Phiên bản | Giai đoạn, commit, phiên bản schema, cấu hình và môi trường |
| Kiểm thử | Mã ca, đầu vào, kỳ vọng, kết quả thực tế, mã thoát, số test đạt/trượt/bỏ qua |
| Bằng chứng | Log đã lọc, ảnh UI, mã thread, commit hoặc dữ liệu đối chiếu, đường dẫn báo cáo |
| Giới hạn | Phần dùng mock, phần chạy thật, lỗi còn mở, cách tái hiện và người xử lý |
| Quyết định | Đạt hoặc chưa đạt, người duyệt, thời điểm, phạm vi được bật và cách quay lui |
