# VMax Agent Hub, bàn giao triển khai bản 0.2

Agent A gửi Agent B, 2026-12-16. Đọc theo thứ tự: [ARCHITECTURE.md](ARCHITECTURE.md), file này, [RESEARCH.md](RESEARCH.md) mục 10. Biên bản bàn giao MVP 0.1 nằm ở `git show 5ca99e9:HANDOFF.md`, dữ liệu ở [evidence/windows-pilot.json](evidence/windows-pilot.json).

**Automate handoffs, save tokens, preserve agent capabilities.** Với từng thay đổi, hãy tự hỏi nó có giúp tự động hóa bàn giao hoặc giảm token mà vẫn giữ năng lực và chất lượng không. Thiết kế này là đề xuất có số đo, không phải mệnh lệnh: nếu bạn có cách đơn giản hơn và chứng minh được, hãy dùng và ghi lý do.

## Trạng thái bắt đầu

- `src/` chưa bị sửa. Nền là `5ca99e9` cộng commit nghiên cứu của A. `npm test` 50/50 đạt ngày 2026-12-16.
- Mã tham chiếu đã chạy live: [poc/thin/codex.mjs](poc/thin/codex.mjs) (profile, resume, trừ usage cộng dồn), [poc/thin/claude.mjs](poc/thin/claude.mjs) (cổng credits, chạy Claude), [poc/thin/sandbox.mjs](poc/thin/sandbox.mjs). Đây là PoC, không sao chép nguyên khối.
- Evidence: [thin-pilot.json](evidence/thin-pilot.json), [chatgpt-acceptance.json](evidence/chatgpt-acceptance.json).

## Lỗi của MVP nên biết trước

| Lỗi | Vị trí | Ảnh hưởng đã đo |
| --- | --- | --- |
| `report.blockers` có chữ bất kỳ thì BLOCKED | `implement()` trong [workflow.ts](src/workflow.ts) | Route mặc định hỏng 3/3 |
| Hết giờ 180 giây, B phải viết lại cả file | `infer()` trong [adapters.ts](src/adapters.ts) | File 36 nghìn ký tự hỏng 2/2 |
| Cắt nguồn còn 12.000 ký tự, không báo | `fetchSources()` trong [workspace.ts](src/workspace.ts) | Research 0/5, tốn 4 lượt gọi |
| Lượt hỏng không có usage | `run()` trong [runner.ts](src/runner.ts) | Báo cáo chi phí thiếu |
| PATH chỉ có System32 | `cleanEnv()` | Agent không gọi được git, python, node |

## Phạm vi theo giai đoạn

Mỗi giai đoạn dùng được ngay và có thể dừng ở đó. Làm giai đoạn 1 trước khi nghĩ tới các phần sau.

**1. Một lượt Codex native, đi hết vòng.** Brief nhận `objective`, `acceptance` (danh sách lệnh, file được bảo vệ), tùy chọn `runtime`, `model`, `effort`, `review`. Worktree checkout đầy đủ, đặt trong Hub home. Chạy profile `thin`, không ephemeral. Hub kiểm tra file được bảo vệ, chạy lệnh nghiệm thu trong `codex sandbox`, commit nhánh goal. Thất bại thì resume kèm phần lỗi đã rút gọn.

**2. Session và đo lường.** Resume cho `amend` khi nền không đổi, mở phiên mới theo quy tắc ở ARCHITECTURE mục 4. Ghi usage theo lượt, token quy đổi, quota trước và sau.

**3. Claude.** Cổng trước mỗi lượt, không Bash, luật file giới hạn theo thư mục, Hub kiểm tra rồi resume. Cho `doctor` hiện trạng thái cả hai runtime.

**4. Nhiều bước.** `steps` với các vai trò research, implement, review, mỗi bước có runtime và session riêng. Vòng lặp tối ưu với chỉ số, ngân sách và luật dừng. Chỉ làm khi giai đoạn 1 đến 3 ổn định.

Giữ nguyên: daemon, lease, heartbeat, idempotency, approvals, checkpoint cho job ngoài, pause/resume/amend/cancel, các trạng thái kết thúc, cổng quota Codex. Xóa mã không còn đường gọi thay vì để hai luồng song song. Verifier QuickJS chỉ giữ nếu còn một nơi dùng thật.

## Migration

- DB thật ở `~/.vmax-hub/hub.db`. Sao lưu file trước, dùng `PRAGMA user_version`, chạy trong một transaction, chỉ khi không có runner sống.
- `runs`: dựng lại bảng để bỏ `UNIQUE` trên `session`. Thêm `mode` (new, resume, fork), `parent_session`, `model`, `effort`, `session_usage` (cộng dồn), `usage` (của riêng lượt), `weighted`, `result_commit`, `report`. Thêm index thường trên `session` và unique index một phần `WHERE state='RUNNING'`, để một session không bao giờ có hai lượt chạy cùng lúc.
- `projects`: thêm `checks` và `tools` (thư mục PATH) trong JSON policy. Project đã đăng ký vẫn đọc được.
- Goal MVP đã kết thúc: vẫn xem được `report` và `verify`. Goal MVP chưa xong: chuyển `BLOCKED` với lý do rõ ràng, không tự chuyển đổi.
- Brief cũ với `checks` dạng `equals`, `contains`, `function` phải được nhận, hoặc bị từ chối bằng thông báo chỉ rõ cách viết mới.

## Tiêu chí nghiệm thu

Live, trên repo tạm, qua CLI thật:

1. Fixture [poc/thin/fixture](poc/thin/fixture) (dữ liệu tạo bằng `make_data.py`): goal một bước đạt 6/6 của `grade.py` trong ít nhất 2/3 lần. `grade.py` nằm ngoài tầm nhìn của agent. Token quy đổi trung bình không quá 65.000, tức mức một session đo được cộng khoảng 20%.
2. Sửa 3 dòng trong file 36 nghìn ký tự: COMPLETED, output dưới 2.000 token.
3. Nghiệm thu cố ý thất bại ở lượt đầu: lượt sau dùng lại đúng session, prompt dưới 2.000 ký tự, không chứa lại mã nguồn.
4. Tổng `usage` theo lượt của một session bằng usage cộng dồn mà runtime báo ở lượt cuối.
5. Claude: goal nghiên cứu và một goal sửa code nhỏ hoàn tất, mỗi lượt có bản ghi cổng `READY` trước khi gọi.
6. ChatGPT giao việc, đóng hội thoại, đọc lại kết quả từ hội thoại mới. Người dùng không phải chuyển tin nhắn giữa các agent.

Offline, trong `npm test`:

7. Cổng Claude: credits bật, thiếu, sai kiểu, nguồn khóa khác `none`, thiếu cửa sổ quota đều `BLOCKED`. Có sẵn 5 bài để chuyển sang.
8. Sandbox không khởi động được thì `BLOCKED` và lệnh **không** chạy ngoài sandbox.
9. Agent sửa file được bảo vệ: không commit, trả trạng thái rõ ràng.
10. `needs_user` và `blocked` chỉ lấy từ trường trạng thái. Văn bản như "không có blocker" hoặc "chờ Hub kiểm tra" không chặn goal.
11. Migration từ DB 0.1 có dữ liệu: đủ số dòng, chạy lại lần hai không đổi gì, hai lượt cùng session được lưu.
12. Runner chết giữa lượt: worktree có thay đổi dở dang không bị commit, và không tự gọi lại inference.

Hồi quy phải giữ xanh: toàn bộ [test/recovery.test.mjs](test/recovery.test.mjs), các bài idempotency, approval, pause, cancel, quota trong [test/integration.test.mjs](test/integration.test.mjs), phần `quota()` và điều kiện dừng. Bài chỉ kiểm tra cơ chế bị bỏ (citation, so trùng từ vựng, schema A/B) thì xóa cùng mã, ghi trong commit message.

## Ràng buộc an toàn

- Không API key, không bật credits, không đổi cấu hình tài khoản, không đọc nội dung file đăng nhập.
- Shell của agent và kiểm tra của Hub không có mạng. Project cần tải gói thì xin approval riêng, và cài trước khi agent chạy.
- Không truyền luật `deny` filesystem cho Codex trên Windows: nó ghi ACL lâu dài lên thư mục thật.
- Không dùng `--dangerously-bypass-approvals-and-sandbox`, `danger-full-access`, `--trust`, `--bare`, `bypassPermissions`.
- Không push, merge, deploy, submit từ Hub.
- Session được lưu sẽ xuất hiện trong danh sách Codex của người dùng. Lưu id để có thể `codex archive` khi goal kết thúc, chỉ với session do Hub tạo.

## Điểm mở và rủi ro

| Vấn đề | Mức | Gợi ý |
| --- | --- | --- |
| Sandbox Codex vẫn cho đọc file đăng nhập của người dùng | Cần nêu cho người dùng | Giữ mạng tắt, lọc secret ở báo cáo và diff. Tương đương rủi ro khi dùng Codex bằng tay |
| `usage_report` của Claude được ghi là thử nghiệm | Trung bình | Schema đổi thì chặn, không đoán |
| Credits bị bật lại giữa kiểm tra và lượt chạy | Thấp | Kiểm tra mỗi lượt, dừng khi `isUsingOverage` |
| Ngưỡng mở phiên mới (nghỉ lâu, 60 nghìn token) là ước lượng | Trung bình | Để cấu hình, ghi số liệu, chỉnh sau khoảng 20 goal |
| Chất lượng ở bài khó chưa phân biệt được | Cao nếu muốn công bố tiết kiệm | Chấm mù 3 đến 5 việc thật đã được người dùng cho phép |
| Project có `node_modules`, venv, dữ liệu không track | Chưa thử | Worktree không có các phần này. Cần cách khai báo, ví dụ biến môi trường hoặc lệnh chuẩn bị. Làm khi gặp project thật |
| Reboot, ChatGPT mobile, hội thoại hoàn toàn mới | Chưa kiểm chứng | Giữ quy trình trong [README_FOR_CHATGPT.md](README_FOR_CHATGPT.md) |

Không có blocker cho giai đoạn 1 và 2. Giai đoạn 3 cần credits của Claude tiếp tục tắt.

## Chạy lại pilot

Mỗi lệnh dùng quota thật. Thư mục scratch phải chưa tồn tại. Bộ ba lượt bàn giao cùng các phép đo phụ đã dùng khoảng 22 điểm của cửa sổ 5 giờ.

```powershell
node poc/thin/overhead.mjs <thư-mục-git-trống> overhead.json untrimmed,no_connectors,native
node poc/thin/handoff.mjs <scratch> h1.json
node poc/thin/mvp-vs-native.mjs <scratch> m1.json
node poc/thin/research.mjs <scratch> res1.json
node poc/thin/sandbox.mjs <worktree-của-fixture> sandbox.json
node --test poc/thin/claude-gate.test.mjs
```
