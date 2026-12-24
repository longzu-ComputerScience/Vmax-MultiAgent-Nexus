# VMax Agent Hub 0.8

**Automate communication, not agent intelligence. Save tokens without sacrificing capability.**

Hub là lớp giao tiếp giữa ChatGPT, Claude và Codex trên máy bạn. Bạn giao việc trong ChatGPT, Hub chuyển nguyên văn yêu cầu tới agent, giữ đúng phiên, theo dõi và trả kết quả về. Agent làm việc trong thư mục của bạn với đúng công cụ, model và quyền bạn đã đặt cho nó. Hub không thêm quyền, không bớt quyền, không quy định agent phải làm thế nào.

Ba cách làm, bạn chọn hoặc để ChatGPT chọn:

1. **Codex làm trọn.**
2. **Claude làm trọn.**
3. **Claude nghiên cứu và lập plan, Codex thực thi.** Claude tự quyết kết quả về thẳng ChatGPT hay quay lại để nó xem và lập plan tiếp. Mỗi agent giữ phiên của mình qua mọi vòng.

Phần lớn công việc chỉ cần một agent. Không có bước review hay kiểm tra nào chạy thêm nếu bạn không yêu cầu.

Đọc thêm: [hướng dẫn cho ChatGPT](README_FOR_CHATGPT.md), [kiến trúc](ARCHITECTURE.md), [trạng thái nghiệm thu](HANDOFF.md).

## Cài đặt trên máy mới hoặc tài khoản mới

Cần có:

- Windows x64, Node.js từ 24.13, Git for Windows.
- VS Code với extension Claude Code và Codex, mỗi extension đã đăng nhập bằng gói subscription. Chỉ dùng một agent thì chỉ cần extension đó.
- Usage credits của Claude đang tắt. Hub không gửi việc khi credits bật hoặc khi phải dùng API key.
- Desktop Commander nối ChatGPT với máy này.

```powershell
npm ci
npm test
node bin/vmax.mjs doctor --refresh
node bin/vmax.mjs bridge install
```

- `npm test` biên dịch và chạy test offline, không gọi model.
- `doctor --refresh` đọc đăng nhập và quota, không gọi model.
- `bridge install` chỉ cần cho Claude trong cửa sổ VS Code. Lệnh thêm hai biến `CLAUDE_CODE_PLUGIN_DIRS` và `VMAX_BRIDGE_DIR` vào cài đặt VS Code và giữ nguyên mọi mục khác. Sau đó reload cửa sổ VS Code một lần. `bridge remove` gỡ ra.

Để mọi hội thoại ChatGPT đều biết có Hub, dán một lần đoạn cuối của [README_FOR_CHATGPT.md](README_FOR_CHATGPT.md) vào phần hướng dẫn của Project hoặc Custom instructions. Nhớ thay tên thiết bị và đường dẫn cho đúng máy.

Không cần đăng ký project, không cần file cấu hình. Chỉ cần nói thư mục làm việc trong lần giao đầu tiên.

## Dùng hằng ngày

1. Mở VS Code như bình thường. Hub tự chạy khi ChatGPT gọi lệnh đầu tiên và tự tắt khi hết việc.
2. Nói việc cần làm. Đóng ChatGPT thì việc vẫn chạy.
3. Xem trực tiếp trong panel Claude hoặc Codex, bấm Stop hoặc nhắn thêm ở đó cũng được.
4. Muốn làm tiếp thì nói tiếp với ChatGPT. Hub gửi vào đúng phiên cũ, agent còn nguyên bối cảnh.

Kết quả nằm sẵn trong thư mục của bạn. Hub không commit, không stage, không stash, không đổi nhánh, không push. Muốn commit thì bảo agent làm, theo quyền của nó.

### Phiên

- Lần đầu với một project đang có phiên mở, ChatGPT sẽ hỏi bạn chọn phiên nào, mở phiên mới hay chạy nền. Hub nhớ lựa chọn cho lần sau.
- Phiên đang mở trong VS Code: việc chạy ngay trong panel đó, với model, effort và chế độ quyền bạn đang chọn.
- Phiên đã đóng, hoặc chạy nền: Hub chạy lượt trong chính phiên đó. Mở phiên ra là thấy trong lịch sử.
- Thư mục mở phiên có thể khác Git repo, ví dụ thư mục cha chứa repo và dữ liệu.

### Quyền

Quyền là quyền của Claude và Codex, đặt trong chính hai công cụ đó. Khi agent cần xin phép:

- phiên trong VS Code hỏi bạn ngay trong panel;
- lượt chạy nền chuyển câu hỏi về ChatGPT (`NEEDS_APPROVAL`), ChatGPT hỏi bạn rồi trả lời giúp.

Thư mục chưa được trust thì Codex chỉ đọc và Claude hỏi nhiều hơn. Đó là hành vi của hai công cụ. Mở thư mục đó trong VS Code và chọn trust nếu bạn muốn khác đi.

### Quota và chi phí

Chỉ dùng subscription. Hub đọc quota trước mỗi lượt, không dừng ở mức phần trăm nào. Hết quota thì việc chờ tới giờ reset rồi tự chạy tiếp. Hub không bao giờ dùng credits hay API key. Bạn có thể đặt giới hạn cho từng việc: số lượt, số phút, phần trăm quota.

## Khi có gì đó không chạy

| Thấy | Nghĩa là |
| --- | --- |
| `WAITING_SESSION` | Đọc `reason`. Thường là cửa sổ VS Code cần reload một lần, hoặc phiên đang bận. Hub tự gửi khi sẵn sàng |
| `NEEDS_INPUT`, `NEEDS_APPROVAL` | Agent đang hỏi. Trả lời qua ChatGPT hoặc trong panel |
| `STOPPING` với Codex | Codex trong cửa sổ chỉ dừng được từ cửa sổ đó. Bấm Stop trong panel |
| `BLOCKED` | Lượt bị lỗi. Đọc `reason`, rồi `resume` để làm tiếp trong phiên cũ |

Sau khi VS Code cập nhật extension, chạy `doctor --refresh`.

## Nâng cấp từ bản cũ

Không phải cài đặt lại. Lệnh đầu tiên của 0.8 sao lưu dữ liệu thành `hub-0.7-<id>.db` rồi chuyển đổi. Project, phiên đã gắn và lịch sử được giữ. Việc cũ đang chờ quota hoặc chờ phiên vẫn chờ tiếp. Việc dừng ở một trạng thái không còn tồn tại thành `PAUSED`, vẫn `resume` hoặc `reply` được. Policy cũ (phạm vi ghi, check, giới hạn lượt) không còn tác dụng. Nếu một lượt của bản cũ còn đang chạy, Hub từ chối chuyển đổi cho tới khi lượt đó xong.

Cửa sổ VS Code mở từ trước cần reload một lần để nạp cầu nối mới. Cuộc trò chuyện vẫn còn.

Quay lại 0.7: `node bin/vmax.mjs stop`, cất thư mục `~/.vmax-hub`, đặt bản sao lưu thành `hub.db` trong thư mục trống rồi dùng mã ở commit `f4b1c36`.

## Dữ liệu

Ở `~/.vmax-hub`: yêu cầu, câu trả lời, trạng thái, số token và quota. Không có token đăng nhập hay bản sao cuộc trò chuyện. Hub từ chối lưu nội dung chứa API key hoặc token nhận ra được. `poc/` và `bench/` là mã nghiên cứu của các bản tới 0.7, không dùng để chạy việc.
