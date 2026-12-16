# Bàn giao VMax Agent Hub 0.2

**Agent B, 16/12/2026.** Mã nguồn ở `2a97094` trên `main`. Bắt đầu từ `85b7462`. Đọc [hướng dẫn ChatGPT](README_FOR_CHATGPT.md) để vận hành, [kiến trúc](ARCHITECTURE.md) để đánh giá biên quyền và [evidence](evidence/production-0.2.json) để kiểm tra số liệu theo lượt. Đề bài bàn giao ban đầu nằm ở `git show 85b7462:HANDOFF.md`.

## Kết quả

| Kiểm tra | Quan sát |
| --- | --- |
| Build, hồi quy, migration | `npm test` chạy `tsc` và 60/60 test offline, gồm recovery theo tiến trình thật, test PoC lưu trữ, cổng Claude, symlink, staged, protected, stale evidence, quota và rollback. |
| DB mặc định | DB 0.1 rỗng, không có daemon hoặc runner. Đã backup và migrate lên `user_version=2`. `integrity_check` của cả hai trả `ok`. Không đăng ký project thử trong home này. Test DB có dữ liệu ở [migration.test.mjs](test/migration.test.mjs). |
| ML qua CLI thật | 3 Goal, mỗi Goal đúng một session Codex GPT-6.2 Sol medium. Cả 3 qua 4 test, lệnh holdout và 6/6 tiêu chí ẩn. Grader ngoài repo thử, chạy sau commit qua sandbox. |
| File 36.000 ký tự | Đúng ba dòng thay đổi, 801 token output. Fork một lượt kiểm tra, hủy approval cũ, duyệt đúng diff của fixture và commit cục bộ. |
| Resume | Lỗi tương thích dẫn tới resume đúng session. Lần đầu traceback còn một dòng mã. Đã lọc, kiểm chứng lại bằng prompt 309 ký tự chỉ chứa lỗi và yêu cầu sửa. Đối chiếu delta resume và fork với tổng request cuối của hai session Hub, khớp từng trường. |
| Claude | Research tự tìm [tài liệu Python](https://docs.python.org/3.14/library/pathlib.html) và nêu đủ năm tên. Claude ghi nhận một nguồn phụ chỉ đọc được một phần. Goal sửa Python dùng Read, Write, Hub chạy check. Mọi inference Claude có preflight READY. |
| A/B và review | Claude nghiên cứu, Codex sửa rồi resume. Reviewer phiên mới phát hiện thay đổi `total(None)` thiếu trong brief dù test đạt, không commit. Amend thêm `acceptance.criteria`, resume Claude và review mới đạt, commit riêng. |
| Nghiệm thu lại | `goal verify` qua CLI thành công trên Goal ML đầu, file lớn và A/B. Canary bên ngoài worktree nhưng vẫn trong scratch đọc được, ghi bị chặn. |

Các pilot chạy trong quá trình phát triển bằng `node bin/vmax.mjs` trên repo scratch, không qua Desktop Commander. Sau pilot có bổ sung kiểm tra đường dẫn, evidence của các revision dùng chung cây, xử lý lỗi và test. Không lặp lại toàn bộ inference để đo lại thay đổi này. Bản cuối đã build, chạy regression và kiểm tra lại commit fixture trong sandbox. Daemon thử đã dừng. Session và worktree còn lưu để đối chiếu.

## Diễn giải token

Ba lượt ML lần lượt dùng 32.782, 42.237 và 42.557 token quy đổi. Trung bình **39.192** với 159.034 input, trong đó 147.364 cached, 4.031 output gồm 833 reasoning. Mốc tham chiếu 65.000 đạt trên fixture này. [Pilot A](evidence/thin-pilot.json) có trung bình 52.897 cho một session. Cùng model, effort, dữ liệu và bài chấm, nhưng cache, thời điểm và độ dài câu trả lời khác nhau. Không có đối chứng mới về chất lượng hay quota thực. Không suy rộng mức tiết kiệm. Cách quy đổi theo [giá credits](https://learn.chatgpt.com/docs/pricing) có trong evidence.

## Phần ChatGPT tự nghiệm thu

1. Qua Desktop Commander, gọi `guide` và `doctor --refresh` theo [README_FOR_CHATGPT.md](README_FOR_CHATGPT.md). Dùng repo thử riêng được cấp phép, ngoài TEMP và Hub home. Xem [ví dụ đăng ký và brief](README.md).
2. Tạo Goal có check, lưu id và key rồi đóng hội thoại. Mở hội thoại mới trên cùng máy, đọc `inbox`, `status` và `goal report G`. Gửi lại đúng key và brief để xác nhận `duplicate: true` và không phát sinh run.
3. Nếu dùng approval, xin quyết định người dùng sau khi xem diff. Kiểm tra `goal verify G`, nhánh và HEAD repo gốc. Ghi evidence mới riêng, giữ nguyên [nghiệm thu 0.1](evidence/chatgpt-acceptance.json).

Còn mở nghiệm thu liên hội thoại qua Desktop Commander, reboot, mobile, dự án thật có dependency không track, chấm mù nhiệm vụ khó và đo quota dài hạn. Mới thử live GPT-6.2 Sol và Sonnet 5.5 medium. Không dựa vào CLI để bảo đảm cách ly đọc hoặc bảo đảm hóa đơn tuyệt đối. Không dùng lại PoC thử credential hay filesystem deny.
