# VMax Agent Hub 0.8: bàn giao

> Tài liệu lịch sử. Dự án nay tên là Vmax Multi-Agent Nexus. Hướng dẫn đang dùng ở [README](../../README.md).

Ngày 24/12/2026, nền là 0.7.0 (`f4b1c36`). Mục tiêu của bản này: Hub chỉ còn là lớp giao tiếp. Báo cáo các bản trước: `git show f4b1c36:HANDOFF.md`.

**Phán quyết: PARTIAL.** Đường giao tiếp, ba cách làm, phiên VS Code, hủy và phục hồi đã chạy thật. Còn thiếu một bằng chứng ở cách 2: chế độ mặc định của Claude hỏi trước khi ghi file, và chỉ người dùng được đồng ý. Vì vậy `approve` và Claude ghi file qua Hub 0.8 mới có test offline. Hiển thị câu hỏi và `deny` đã chạy thật với cả hai agent.

Để đóng phần này: giao cho Claude một việc sửa file nhỏ, đồng ý khi được hỏi, rồi xem goal có `COMPLETED` không.

## Đã đổi gì

| | 0.7 | 0.8 |
| --- | --- | --- |
| Mã chạy (src và mod Claude) | 6.340 dòng, 20 file TypeScript | 2.570 dòng, 13 file |
| Bảng dữ liệu | 9 | 6 |
| Trường policy của project | 19 | 0 |
| Bước để giao việc cho repo mới | detect, ghi policy, add, chọn phiên, ghi brief, submit | `send THƯ_MỤC` |
| Phần Hub thêm vào prompt lượt đầu | Codex 502, Claude 901, planner 743, Codex nhận plan 608 ký tự | 80, 80, 351, 93 (thêm khoảng 27 cộng đường dẫn khi repo nằm trong workspace) |
| Lượt sau trong cùng phiên | 357 (planner) | 73 (planner), 0 (còn lại) |
| `guide` khi chưa có dữ liệu | 3.521 ký tự | 2.078 ký tự |

Bỏ hẳn: policy và phạm vi ghi, sandbox thứ hai, chặn tool và web của Claude, tự chạy check và gửi lỗi lại, review, worktree, commit, accept, approval của Hub, giới hạn lượt và thời gian mặc định, danh sách model, cắt PATH và cấu hình Git của agent, tắt tiến trình nền của agent, phụ thuộc `zod`.

Lý do từng ràng buộc còn lại ở [ARCHITECTURE.md](../../ARCHITECTURE.md#remaining-constraints-and-why).

## Đã kiểm chứng thật

Chi tiết và mã phiên ở [evidence/communication-0.8.json](../../evidence/communication-0.8.json).

| Việc | Goal | Kết quả |
| --- | --- | --- |
| Codex làm trọn, ghi trong repo và ngoài Git root | `0d69e490e30e42be` | 1 lượt, 50 giây |
| Claude nghiên cứu | `73452140d86249a5` | 1 lượt, 50 giây |
| Claude plan, Codex thực thi | `ad3fc0e553554630` | 1 + 1 lượt, 95 giây |
| Nhiều vòng, Claude quyết định | `fa6b92fda0514b95` | 3 + 2 lượt, mỗi agent một phiên |
| Codex hỏi ngược Claude rồi làm tiếp | `98abc65aa2904d47` | 3 + 2 lượt, cùng phiên |
| Web, tiến trình nền, app/MCP, 86 skill, tạo script | `4902edb668b74273` | Codex, đạt cả năm |
| MCP và skill của Claude chạy nền | `531b898e40b94223` | Có đủ. Lệnh Git bị hỏi quyền đúng như native |
| Phiên Claude mới trong VS Code, việc thứ hai cùng phiên, đổi model và effort | `26402ca47cb742e4`, `166afa375b924130` | Nhớ đúng bối cảnh |
| Phiên Codex mới trong VS Code, hỏi người dùng rồi làm tiếp | `2294ea86cb9b49f4` | Đúng phiên. Thư mục chưa trust nên Codex chỉ đọc |
| Hủy lượt đang chạy trong panel Claude | `693fd64a2c724871` | Dừng trong vài giây |
| Tắt runner giữa lượt trong cửa sổ | `50b51170d8ab432d` | Hoàn thành, một lượt gọi |
| Tắt runner giữa lượt chạy nền | `4294af9c59604384`, `a6456f47f9ac4893` | Ghi `LOST`, làm tiếp trong cùng phiên |
| Tắt daemon | `0794afbe9b4742b3` | Lệnh sau dựng lại, goal hoàn thành |
| Claude không ghi dòng cuối trong `claude+codex` | `11895769c1ca4f6d` | Giữ nguyên văn, hỏi ChatGPT, không gọi lại |
| Gửi trùng lệnh | `c9a127eba45e4c43` | Trả về cùng một goal |

Hub chính (`~/.vmax-hub`) đã chuyển lên định dạng mới: 6 goal, 7 lượt, 211 sự kiện và hai phiên đã gắn còn nguyên, bản sao lưu là `hub-0.7-1c05534e0fb540a2.db`. Không gửi gì vào project thật.

Test offline: 46 đạt ở 0.8.0, 52 đạt ở 0.8.1, 0 lỗi.

## 0.8.1: tính toàn vẹn của tin nhắn

Hai lượt thật bị cụt (4.483 còn 3.488 ký tự, 1.416 còn 389) vì prompt đi bằng `--text` qua Windows PowerShell 5.1, shell này không thoát dấu `"`. Hub nhận các mảnh thừa mà bỏ qua, và `guide` lại chỉ `--text` cho `reply`. Phát lại lệnh gốc cho đúng SHA-256 của bản cụt.

Đã sửa: CLI từ chối tham số thừa và `--text` bị shell làm đổi, `--file` giải mã nghiêm ngặt, `guide` dẫn sang `--file`, yêu cầu xin quyền của Claude nền hiện đủ (trước đây cắt ở 500 và 2.000 ký tự mà không báo). Hàng đợi, runner, cầu nối và Codex không đổi, không cần reload cửa sổ.

Bốn chiều giao tiếp đã đối chiếu từng ký tự với transcript native, ở cửa sổ VS Code và chạy nền: [evidence/integrity-0.8.1.json](../../evidence/integrity-0.8.1.json).

Còn lại: tin nhắn mà toàn bộ nằm trong một cặp `"..."` thì PowerShell 5.1 bỏ cặp ngoài và không để lại dấu vết. Lệnh đầu tiên dựng daemon giữ ống stdout mở với chương trình chờ ống đóng, có từ trước, Desktop Commander không bị ảnh hưởng.

Khoảng trắng: `.trim()` cũ xóa cả thụt đầu dòng đầu tiên, có thể là mã hoặc YAML, nên nay chỉ bỏ khoảng trắng ở cuối. Phần cuối vẫn bỏ vì không mang nghĩa và mod Claude nhận ra lượt của mình bằng đúng nội dung đã gửi.

Cùng đợt này dự án đổi tên và tài liệu được viết lại. Tên kỹ thuật được giữ, xem [ARCHITECTURE.md](../../ARCHITECTURE.md#names-kept-from-earlier-versions). Thư mục `bridge/` chưa đổi chữ nào vì các cửa sổ đang mở đang nạp nó. Phần mô tả trong `plugin.json` và nhãn trạng thái đổi được khi không có lượt nào chạy, sau đó reload cửa sổ.

## Lỗi tìm thấy khi chạy thật và đã sửa

- Đổi model cho phiên Codex đang mở trong cửa sổ bị lỗi trước khi gửi. Nay thiết lập được lưu lúc tạo phiên, còn khi khác model thì Hub chờ và nói rõ.
- Tiến độ ghi đè trạng thái đang xin quyền.
- Hai goal cùng một phiên khởi động cùng lúc thì goal sau bị `BLOCKED`. Nay goal sau chờ.
- Thư mục chứa một repo, nằm trong một repo khác, bị nhận nhầm repo ngoài.

## Giới hạn và phần chưa kiểm chứng

- Chưa chạy thật: `approve`, Claude ghi file, chờ rồi tự chạy lại khi quota hết (các đường này có test offline), dừng lượt trong cửa sổ Codex, khởi động lại máy.
- Cửa sổ Codex chỉ dừng lượt được từ chính nó.
- Claude chạy nền nay nạp đủ MCP, skill và plugin của người dùng nên lượt đầu tốn khoảng 30.000 token ghi cache. Bản 0.7 nhẹ hơn vì cắt các phần đó. Đây là giá của việc giữ đủ năng lực, không phải mức tiết kiệm.
- Phần giảm prompt là vài trăm ký tự mỗi lượt. Chưa có phép đo nào chứng minh 0.8 tốn ít token hay cho chất lượng cao hơn 0.7 trên cùng một việc.
- Cửa sổ VS Code mở từ trước cần reload một lần.
