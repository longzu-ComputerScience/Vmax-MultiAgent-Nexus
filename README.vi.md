# Vmax Multi-Agent Nexus

**Automate communication, not agent intelligence. Save tokens without sacrificing capability.**
(Tự động hóa việc giao tiếp, không phải trí thông minh của agent.)

[English](README.md) · [Cài đặt](docs/INSTALL.md) · [Hướng dẫn cho ChatGPT](README_FOR_CHATGPT.md) · [Hướng dẫn cho Claude và Codex](docs/claude-and-codex.md) · [Kiến trúc](ARCHITECTURE.md)

Vmax Nexus giúp ChatGPT giao việc cho đúng phiên Claude Code và Codex trên máy bạn, rồi mang câu trả lời về. Bạn nói yêu cầu một lần. Nexus chuyển nguyên văn, theo dõi, chuyển kết quả giữa hai agent và giữ phiên qua mọi vòng.

Nexus chỉ là lớp giao tiếp. Agent dùng đúng công cụ, model, skill và quyền bạn đã đặt. Nexus không hạn chế agent, không nâng quyền, không chấm bài và không tự gọi model.

## Ba cách làm việc

![Ba cách làm việc. Một: ChatGPT giao Codex làm trọn. Hai: ChatGPT giao Claude làm trọn. Ba: Claude lập kế hoạch, Codex thực thi, kết quả về thẳng ChatGPT hoặc quay lại Claude cho vòng tiếp theo. Cuối cùng ChatGPT xem lại kết quả cùng bạn.](docs/images/workflows.svg)

1. **Codex làm trọn:** chủ yếu là viết mã, sửa lỗi, kiểm thử.
2. **Claude làm trọn:** nghiên cứu, lập luận, viết, giao diện, hoặc mã.
3. **Claude nghiên cứu và lập kế hoạch, Codex thực thi.** Sau mỗi vòng Claude quyết định kết quả về thẳng ChatGPT hay quay lại để nó xem tiếp.

Phần lớn công việc chỉ cần một agent. Cuối cùng ChatGPT xem lại kết quả cùng bạn.

## Cần có

- Windows x64 (mới kiểm chứng trên Windows 11), Node.js từ 24.13, Git.
- VS Code với extension Claude Code, Codex hoặc cả hai, đăng nhập bằng gói subscription, usage credits đang tắt.
- ChatGPT đã kết nối [Remote Desktop Commander](https://mcp.desktopcommander.app). Có thêm được kết nối hay không tùy gói và workspace của bạn.

## Cài đặt

**Cách A, bằng terminal** (đủ các bước ở [docs/INSTALL.md](docs/INSTALL.md#a-install-in-a-terminal)):

```powershell
git clone <REPOSITORY_URL> vmax-nexus
cd vmax-nexus
npm ci
npm test
node bin/vmax.mjs doctor --refresh
node bin/vmax.mjs bridge install
```

Thay `<REPOSITORY_URL>` bằng địa chỉ của repo này. Lệnh cuối chỉ cần cho Claude trong cửa sổ VS Code: sau đó reload mỗi cửa sổ một lần khi agent đang rảnh. Rồi [kết nối ChatGPT](docs/INSTALL.md#4-connect-chatgpt).

**Cách B, nhờ agent cài:** dán [prompt này](docs/INSTALL.md#b-let-an-agent-install-it) vào Claude Code hoặc Codex. Agent tự kiểm tra máy, cài Nexus và Vmax Workflow, chỉ hỏi bạn khi cần đăng nhập hoặc cho phép.

[Vmax Workflow](https://github.com/longzu-ComputerScience/vmax-workflow) là skill đồng hành, không bắt buộc.

## Dùng hằng ngày

Nói với ChatGPT, ví dụ: *Dùng Vmax Nexus. Trong `C:\work\my-app`, nhờ Codex tìm vì sao test đăng nhập lỗi rồi sửa.*

- Không cần đăng ký project. Nếu thư mục đang có phiên mở, ChatGPT hỏi một lần dùng phiên nào, Nexus nhớ cho lần sau.
- Xem trực tiếp trong panel Claude hoặc Codex, bấm Stop hoặc nhắn thêm ở đó cũng được. Đóng ChatGPT thì việc vẫn chạy.
- Agent cần xin phép thì hỏi bạn trong panel, hoặc qua ChatGPT nếu chạy nền.
- Nexus không commit, stage, stash, đổi nhánh hay push. Muốn thì bảo agent làm.

## Khi có gì đó không chạy

| Thấy | Nghĩa là |
| --- | --- |
| `WAITING_SESSION` | Đọc `reason`. Thường là phiên đang bận hoặc cửa sổ cần reload một lần. Tin tự gửi khi sẵn sàng |
| `WAITING_QUOTA` | Hết quota, tự chạy tiếp sau giờ reset |
| `NEEDS_INPUT`, `NEEDS_APPROVAL` | Agent đang hỏi bạn. Trả lời qua ChatGPT hoặc trong panel |
| `STOPPING` với Codex | Lượt trong cửa sổ Codex chỉ dừng được ở đó. Bấm Stop trong panel |
| `BLOCKED` | Lượt lỗi hoặc đăng nhập chưa an toàn. Đọc `reason`, rồi `resume` |
| `Nothing was sent` | Shell làm hỏng nội dung, hoặc file không phải UTF-8. Gửi lại bằng `--file` |

## Giới hạn

- Chỉ chạy trên Windows. Phụ thuộc vào hai giao diện còn có thể đổi của Codex và Claude Code.
- Khẩu hiệu là mục tiêu thiết kế, không phải kết quả benchmark. Chưa có phép đo nào so tổng token hay chất lượng khi có và không có Nexus.
- Chưa chứng minh bằng việc thật: đồng ý cho Claude sửa file qua ChatGPT, chờ hết quota rồi chạy tiếp, khởi động lại máy giữa chừng. Các phần này mới có test offline.

## Dữ liệu và tên cũ

Yêu cầu, câu trả lời, trạng thái và số token nằm ở `~/.vmax-hub` trên máy bạn, không có token đăng nhập. ChatGPT, Desktop Commander, Claude và Codex là dịch vụ trực tuyến, dữ liệu bạn gửi qua đó theo điều khoản của họ.

Đến bản 0.8 dự án có tên VMax Agent Hub. Lệnh `bin/vmax.mjs`, thư mục `~/.vmax-hub`, biến `VMAX_*`, plugin `vmax-bridge` và dòng `VMAX: ...` giữ tên cũ để phiên, cài đặt và lịch sử đang dùng không hỏng.

Chưa chọn giấy phép. Khi chưa có file `LICENSE`, mọi quyền được bảo lưu.
