
# VMax Agent Hub, bàn giao MVP

2026-12-13, Agent B. Mã nguồn và bản build cục bộ chạy trên Windows x64. Bắt đầu với [README](README.md), [bootstrap và quy trình ChatGPT](README_FOR_CHATGPT.md), [quyết định kỹ thuật](ARCHITECTURE.md). Thiết kế và handoff gốc của Agent A ở commit `250b1b3`, bằng chứng trước triển khai ở [RESEARCH.md](RESEARCH.md).

## Trình tự và phạm vi

| Phase | Kết quả |
| --- | --- |
| 0 | TypeScript ESM, SQLite WAL, CLI, daemon, runner, preflight auth/quota, policy và verifier trước lần chạy thật |
| 1 | Execute trên repo tạm, checkout có chọn lọc, commit nhánh goal, idempotency và report |
| 2 | Bốn route, ledger, batch, gate, strategy, completion review. Claude ở trạng thái BLOCKED |
| 3 | Checkpoint có schema, backoff, timeout, WAITING_EXTERNAL, WAITING_QUOTA và approval cục bộ |
| 4 | Desktop Commander gọi CLI trực tiếp. Có hướng dẫn bootstrap, inbox và điều khiển bằng ChatGPT |
| 5 | Thử nghiệm Windows, lỗi giả lập và pilot nhỏ trên fixture. Đối chiếu bên dưới |

## LIVE, pilot trong quá trình phát triển

[Biên bản rút gọn](evidence/windows-pilot.json) lưu các lần bị chặn, chuyển trạng thái, thời gian DC, quota, session theo run id và digest. Node 24.13.0, Codex CLI 0.177.4, ChatGPT team, DC 0.3.6 trên lzu. Tất cả pilot cùng scratch Git có HEAD `04b2010`, file `example.txt` chứa thay đổi chưa commit của fixture. Đã đối chiếu sau pilot, chỉ có thay đổi đó ở cây gốc.

| Goal | Diễn biến | Kết quả |
| --- | --- | --- |
| `c8cc554e335e4c7a` | Execute. Gửi lại key trả duplicate. Preflight đầu chặn trước inference vì credits.balance là chuỗi 0. Chấp nhận thêm đúng dạng số 0, giữ điều kiện hasCredits và unlimited đều false. Resume thực hiện một lượt B trong 6,68 giây | COMPLETED sau 37,84 giây gồm thời gian sửa, 10,62 giây từ resume. `answer.txt` đổi từ baseline thành verified. Commit `e1024fb` |
| `90f7adf948034dbd` | Research. Hub tải RFC 2606 qua HTTPS. A đầu trả trống b_autonomy do research-only và schema cũ chặn. Sau sửa, resume dùng A và review ở hai phiên mới | COMPLETED sau 54,39 giây gồm thời gian sửa, 25,38 giây từ resume. Đúng bốn tên miền, khớp trích dẫn, không có lượt B. [Nguồn](https://www.rfc-editor.org/rfc/rfc2606.txt) |
| `b4e494a0aff84851` | Iterate v1. Hai đề xuất A liên tiếp bị từ chối vì nhiều metric chung một trường và quyền tự quyết của B để trống | STAGNATED, 28,32 giây. Làm rõ cách chọn metric chính. Quyền tự quyết để trống giới hạn B ở đúng kế hoạch |
| Cùng goal v2 | Amend trên cùng fixture. Ba phiên A, B, review. Handoff A sang B một lần. B tạo `x => x * 2`. Reviewer xác nhận intent | COMPLETED trong 38,60 giây từ amend, accuracy 0,25 lên 1 với 0, 2, -5 và 11. Commit `34959f6` |
| `03f0323c3d9e41a6` | Qua DC tạo goal có job giả lập, pause, resume, cancel | WAITING_EXTERNAL, PAUSED, WAITING_EXTERNAL, CANCELLED. 0 lượt inference |

Ghi nhận 9 lượt Codex, 8 lượt có usage với tổng 91.926 input, 1.735 output, 0 cached được báo. Thiếu usage của lần A đầu bị chặn bởi schema, đã chuyển ghi usage lên trước parse nội dung. Lượt A/B/review của iterate v2 dùng 33.856 input và 633 output, prompt lần lượt 2.375, 2.867 và 2.740 ký tự. Snapshot 5 giờ/tuần từ lượt direct đạt gate đến lượt review cuối là 12%/2% đến 24%/4%. Đây là quota chung với hoạt động khác, không thể quy toàn bộ chênh lệch cho Hub. Bằng chứng billing gồm auth và preflight cho từng lượt. Chưa đối soát hóa đơn.

Hai resume và một amend do Agent B thực hiện trong quá trình sửa lỗi pilot. Cần tạo lại fixture bằng đúng tài khoản Windows vì Git từ DC từ chối repo do tài khoản sandbox sở hữu. Không thay trust. Những lệnh DC thành công trong biên bản mất 804 đến 1.831 ms tại thiết bị, chưa tính thời gian truyền hoặc duyệt. `guide` trên home mặc định sau cài đặt trả trong 920 ms. ChatGPT phía người dùng chưa chấm số lần phải duyệt.

Raw evidence và DB của pilot nằm ở `C:\Users\asus\AppData\Local\Temp\vmax-test-yWpfAw\hub` trong thời gian Windows còn giữ thư mục tạm. Dùng `--home` với đường dẫn này để xem report hoặc verify các goal mẫu. Hub mặc định dùng home riêng. Đã chạy `goal verify` trên ba goal COMPLETED sau pilot. Hai kết quả triển khai qua kiểm tra lại, research khớp bản nguồn lưu trữ. Mã cuối bổ sung kiểm tra hash, dự phòng ngân sách review, warm-up cầu nối WASM và chỉnh report sau các lượt live. Không lặp inference để đo lại phần đã xác thực.

## SIM và kiểm chứng cục bộ

- `npm ci --ignore-scripts`, `npm run build`, `npm test`. 50 bài qua, dùng kho Git, SQLite, QuickJS và tiến trình Windows thật với provider mô phỏng. [Gate](test/gate.test.mjs) · [Integration](test/integration.test.mjs) · [Recovery](test/recovery.test.mjs) · [Hồi quy PoC](poc/workflow/gate.test.mjs)
- `node poc/hub/test-recovery.mjs`. 7/7 qua sau khi sửa phép đo đồng thời. Lần đầu 6/7 vì lấy mẫu sau khi A1 kết thúc. SQLite ghi B1 bắt đầu sớm hơn lúc A1 kết thúc 448 ms, A2 bắt đầu sau A1. Bài mới kiểm tra chồng lấn bằng timestamp của từng tiến trình.
- `npm audit --audit-level=high` báo 0 lỗ hổng tại thời điểm chạy. `git diff --check` kiểm tra whitespace. Discovery, quota và gate PoC dùng chung mã production. Các đường gọi inference cũ đã khóa tại helper chung. Các probe cũ được giữ làm tư liệu lịch sử.

| Tiêu chí handoff gốc | Mức kiểm chứng |
| --- | --- |
| 1, 2, 3, 13 | LIVE qua DC của phiên Codex này, execute chỉ B, research có A và reviewer, report có evidence |
| 4, 5, 6, 7 | LIVE một vòng A/B được duyệt và một lần revise plan rồi STAGNATED. SIM nhiều vòng dựa vào ledger, phản chứng, thí nghiệm trùng, stale, review bác bỏ hai lần và đổi chiến lược |
| 8, 9 | SIM 600 giây ảo chờ job, 0 lượt gọi, tự chạy sau checkpoint. LIVE gate giữ lại lượt khi billing chưa rõ. Quota cạn, overage, auth sai, review chạm ngưỡng dùng SIM |
| 10, 11 | LIVE client DC thoát sau nộp. SIM kill daemon, nhận lại runner, mất runner, retry trước dispatch và chặn lặp hiệu ứng |
| 12, 14, 15 | SIM kiểm tra file protected, registry, symlink, injection, thay policy, thay evidence, duyệt và từ chối, hai cây song song. LIVE nhánh cô lập, amend, pause, resume, cancel |

## Phần còn mở

- Claude chưa thể xác nhận subscription và overage trước inference. Profile và parser đã có, runtime bị khóa. Chưa có đối chứng Claude hoặc đánh giá chi phí profile trong Hub.
- Chưa kiểm chứng reboot Windows thật, khởi động lại ứng dụng DC, ChatGPT mobile, tự bootstrap ở hội thoại trống và số lần phê duyệt trên UI người dùng. Không có push vào hội thoại. [Quy trình kiểm tra](README_FOR_CHATGPT.md)
- Kiểm tra thực thi giới hạn ở text và hàm JavaScript độc lập. Cần verifier cô lập mới cho Python, ML hoặc native build. Chưa kiểm chứng target bất khả thi nhiều vòng, thay đổi file protected hay cạn quota bằng inference thật của bản MVP. Chưa có benchmark mù với workflow thủ công trên dự án thật. Các job dịch vụ cần publisher checkpoint đã được cấp quyền riêng.
- Chỉ có các nhánh kết quả cục bộ. Chưa thực hiện merge, push, deploy, submit hoặc thay đổi cấu hình toàn máy.
