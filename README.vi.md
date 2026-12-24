<p align="center">
  <img src="docs/images/logo.svg" width="100%" alt="Vmax Nexus">
</p>

<p align="center"><a href="README.md">English</a> &nbsp;·&nbsp; <b>Tiếng Việt</b></p>

# Vmax Multi-Agent Nexus

**Automate communication, not agent intelligence. Save tokens without sacrificing capability.**<br>
Tự động hóa việc giao tiếp, không can thiệp vào trí tuệ của agent. Tiết kiệm token mà không đánh đổi năng lực.

Vmax Nexus giúp ChatGPT giao việc cho các phiên Claude Code và Codex trên chính máy của bạn, rồi mang câu trả lời về. Bạn chỉ cần mô tả công việc một lần. Nexus chuyển nguyên văn đến đúng phiên, theo dõi tiến độ, chuyển kết quả giữa các agent và giữ mọi phiên liền mạch từ vòng này sang vòng khác.

Nexus chỉ là lớp giao tiếp, không hơn. Agent vẫn dùng công cụ, model, skill và quyền của chính nó. Nexus không hạn chế agent, không nâng quyền, không chấm điểm kết quả và không tự gọi model.

[Cài đặt](docs/INSTALL.md) · [Hướng dẫn cho ChatGPT](README_FOR_CHATGPT.md) · [Hướng dẫn cho Claude và Codex](docs/claude-and-codex.md) · [Kiến trúc](ARCHITECTURE.md) (các tài liệu này viết bằng tiếng Anh)

## Ba cách làm việc

<p align="center">
  <picture>
    <source media="(max-width: 600px)" srcset="docs/images/workflows-small.vi.svg">
    <img src="docs/images/workflows.vi.svg" width="100%" alt="Ba cách làm việc. Một: ChatGPT giao yêu cầu cho Codex làm trọn. Hai: tương tự với Claude. Ba: Claude nghiên cứu và lập kế hoạch, Codex thực thi. Dòng cuối của Claude quyết định đường đi: đã xong, kết quả của Codex về ChatGPT, hoặc quay lại Claude cho vòng tiếp theo. Ở cả ba cách, ChatGPT xem lại kết quả.">
  </picture>
</p>

Bạn chọn cách làm, hoặc để ChatGPT chọn. Phần lớn công việc chỉ cần một agent. Ở cách thứ ba, trong mỗi vòng Claude quyết định Codex báo kết quả cho ChatGPT hay trả về cho Claude, còn câu hỏi của Codex sẽ đến Claude. Không ai phải sao chép nội dung giữa các cửa sổ.

## Bạn có được gì

- **Làm việc trong phiên thật.** Công việc hiện trực tiếp trong panel Claude hoặc Codex ở VS Code. Bạn có thể theo dõi, bấm dừng hoặc tự nhắn thêm. Khi không có cửa sổ nào mở, chính phiên đó chạy ở nền.
- **Giữ nguyên năng lực gốc.** Agent nạp cài đặt, chỉ dẫn, MCP server và skill của bạn như bình thường. Khi cần xin quyền, agent hỏi bạn: ngay trong panel, hoặc qua ChatGPT nếu đang chạy nền.
- **Tin nhắn trọn vẹn.** Yêu cầu, kế hoạch và câu trả lời được chuyển đầy đủ. Nếu shell làm hỏng nội dung trên đường vào, Nexus từ chối gửi thay vì gửi một nửa.
- **Công việc không bị mất.** Đóng ChatGPT thì việc vẫn chạy. Mất kết nối không khiến yêu cầu bị gửi hai lần. Hết hạn mức thì công việc chờ đến giờ reset.
- **Chỉ dùng gói subscription.** Trước mỗi lượt, Nexus kiểm tra đăng nhập và hạn mức. Nexus không gửi gì nếu lượt đó có thể dùng API key hoặc credit trả phí.
- **Thư mục của bạn, Git của bạn.** Agent làm việc ngay tại nơi bạn làm việc. Bản thân Nexus không bao giờ commit, stage, stash, chuyển nhánh hay push.

## Các thành phần kết nối ra sao

<p align="center">
  <picture>
    <source media="(max-width: 600px)" srcset="docs/images/architecture-small.vi.svg">
    <img src="docs/images/architecture.vi.svg" width="100%" alt="Claude Code và Codex làm việc trên máy bạn, trong phiên của chính bạn, với model, công cụ, skill và quyền của bạn. Nexus là đường mảnh bên dưới. Nexus đưa tin vào phiên trong cửa sổ VS Code đang mở, hoặc chạy chính phiên đó ở nền khi không có cửa sổ. ChatGPT đến Nexus qua Desktop Commander.">
  </picture>
</p>

Chi tiết, cùng lý do của từng ràng buộc còn lại, có trong [ARCHITECTURE.md](ARCHITECTURE.md).

## Yêu cầu

- Windows x64. Mới kiểm chứng trên Windows 11. Chưa hỗ trợ macOS và Linux.
- Node.js 24.13 trở lên và Git. Đã kiểm chứng với Node 24.13.
- VS Code có extension Claude Code, Codex hoặc cả hai, đăng nhập bằng gói subscription. Usage credits của Claude và credits của Codex phải đang tắt.
- ChatGPT đã kết nối [Remote Desktop Commander](https://mcp.desktopcommander.app). Bạn có thêm được kết nối này hay không tùy vào gói và workspace.

## Cài đặt

**Cách A. Bằng terminal.** Đây là bản rút gọn, hướng dẫn đầy đủ ở [docs/INSTALL.md](docs/INSTALL.md#a-install-in-a-terminal):

```powershell
git clone https://github.com/longzu-ComputerScience/Vmax-MultiAgent-Nexus.git vmax-nexus
cd vmax-nexus
npm ci
npm test
node bin/vmax.mjs doctor --refresh
node bin/vmax.mjs bridge install
```

`npm test` build chương trình và chạy bộ test offline, không gọi model. Lệnh cuối chỉ cần khi bạn dùng Claude trong cửa sổ VS Code: chạy xong, hãy reload mỗi cửa sổ đang mở một lần. Sau đó [kết nối ChatGPT](docs/INSTALL.md#4-connect-chatgpt).

**Cách B. Để agent cài giúp.** Dán [prompt này](docs/INSTALL.md#b-let-an-agent-install-it) vào Claude Code hoặc Codex. Agent sẽ kiểm tra máy, cài Nexus và Vmax Workflow, và chỉ hỏi khi cần bạn đăng nhập hoặc đồng ý. Prompt viết bằng tiếng Anh. Muốn agent trả lời bằng tiếng Việt, bạn thêm một câu yêu cầu ở cuối.

### Skill đồng hành: Vmax Workflow

[Vmax Workflow](https://github.com/longzu-ComputerScience/vmax-workflow) là một skill riêng, giúp Codex và Claude Code làm việc dựa trên bằng chứng. Skill này hợp để dùng cùng Nexus nhưng không bắt buộc. Nexus không đòi hỏi, không kiểm tra và không tự chèn skill vào tin nhắn. [Cách cài đặt](docs/INSTALL.md#5-optional-vmax-workflow).

## Công việc đầu tiên

Hãy nói với ChatGPT, chẳng hạn:

> Dùng Vmax Nexus. Trong `C:\work\my-app`, nhờ Codex tìm nguyên nhân test đăng nhập bị lỗi rồi sửa.

> Dùng Vmax Nexus. Trong `C:\work\my-app`, để Claude nghiên cứu và lập kế hoạch cho tính năng xuất dữ liệu mới, sau đó Codex thực hiện. Claude cần xem lại kết quả trước khi kết thúc.

Nexus chỉ cần một thư mục, không phải khai báo dự án. Nếu thư mục đó đang có phiên mở, ChatGPT sẽ hỏi một lần xem dùng phiên nào, và Nexus ghi nhớ lựa chọn này.

## Khi công việc phải chờ hoặc gặp lỗi

| Bạn thấy | Ý nghĩa |
| --- | --- |
| `WAITING_SESSION` | Đọc `reason`. Thường là phiên đang bận, hoặc cửa sổ VS Code cần reload một lần. Tin nhắn sẽ tự được gửi |
| `WAITING_QUOTA` | Đã hết hạn mức của gói. Công việc chạy tiếp sau giờ reset |
| `NEEDS_INPUT`, `NEEDS_APPROVAL` | Agent đang hỏi bạn. Trả lời qua ChatGPT hoặc ngay trong panel |
| `STOPPING` với Codex | Lượt đang chạy trong cửa sổ Codex chỉ dừng được tại đó. Hãy bấm Stop trong panel |
| `BLOCKED` | Lượt bị lỗi hoặc trạng thái đăng nhập chưa an toàn. Đọc `reason`, rồi dùng `resume` |
| `Nothing was sent` | Shell làm hỏng nội dung, hoặc file không phải UTF-8. Hãy gửi bằng `--file` |

Sau khi cập nhật extension, hãy chạy `node bin/vmax.mjs doctor --refresh`. Các trường hợp khác có trong [hướng dẫn cài đặt](docs/INSTALL.md#troubleshooting).

## Những giới hạn cần biết

- Nexus dựa vào các giao diện còn có thể thay đổi: hàng đợi của Codex app-server và mods API của Claude Code. Phiên bản trong lần kiểm chứng thực tế gần nhất: Claude Code 2.1.357 và Codex 0.180.0-alpha.5.1.
- Khẩu hiệu là mục tiêu thiết kế, không phải kết quả benchmark. Bản 0.8 thêm khoảng 80 ký tự vào tin nhắn đầu tiên khi dùng một agent, các lượt sau không thêm gì. Chúng tôi chưa đo tổng token hay chất lượng so với khi không dùng Nexus. Claude chạy nền nạp toàn bộ cấu hình của bạn nên lượt đầu có tốn token.
- Chưa được chứng minh khi dùng thật: đồng ý cho Claude sửa file qua ChatGPT, chờ qua lúc hết hạn mức, và khởi động lại máy giữa chừng. Các phần này mới có test offline.

## Quyền riêng tư

Nexus lưu yêu cầu, câu trả lời, trạng thái và số token trong `~/.vmax-hub` trên máy bạn. Nexus không bao giờ lưu token đăng nhập và từ chối các yêu cầu chứa API key nhận dạng được. ChatGPT, Desktop Commander, Claude và Codex là dịch vụ trực tuyến, nội dung bạn gửi qua đó tuân theo điều khoản của từng dịch vụ. Khi đang chạy, Remote Desktop Commander cho phép ChatGPT thực thi lệnh dưới tài khoản Windows của bạn, vì vậy hãy tắt khi không dùng.

## Những tên cũ bạn vẫn gặp

Đến hết bản 0.8.0, dự án mang tên VMax Agent Hub. Lệnh `bin/vmax.mjs`, thư mục `~/.vmax-hub`, các biến `VMAX_*`, plugin `vmax-bridge` và dòng kết `VMAX: ...` được giữ nguyên tên để phiên, cài đặt và lịch sử hiện có tiếp tục hoạt động.

## Phát triển

`npm test` chạy toàn bộ test offline. `poc/`, `bench/`, `evidence/` và [docs/history](docs/history) là hồ sơ nghiên cứu của các phiên bản trước, phần lớn bằng tiếng Việt, không cần để chạy Nexus. Các hình trong README được vẽ bằng [docs/images/build.py](docs/images/build.py).

## Giấy phép

Dự án chưa chọn giấy phép. Khi chưa có file `LICENSE`, mọi quyền được bảo lưu.
