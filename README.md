<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
    <img src="docs/images/logo-light.svg" width="340" alt="Vmax Nexus">
  </picture>
</p>

# Vmax Multi-Agent Nexus

**Nói việc cần làm một lần trong ChatGPT. Claude Code và Codex làm ngay trên máy bạn, rồi ChatGPT cùng bạn xem lại kết quả.**

[Ba cách làm việc](#ba-cách-làm-việc) · [Cài đặt](#cài-đặt) · [Cách hoạt động](#cách-hoạt-động) · [Giới hạn](#giới-hạn-cần-biết) · [Tài liệu](#tài-liệu)

## Bạn đang làm người đưa thư cho các agent

Dùng ChatGPT, Claude và Codex cùng lúc thường diễn ra thế này: bàn ý tưởng trong ChatGPT, chép yêu cầu sang Claude để lập kế hoạch, chép kế hoạch sang Codex để viết mã, rồi chép kết quả ngược về để xem đã ổn chưa. Mỗi lần chuyển, bạn kể lại bối cảnh, dễ rơi mất chi tiết, và phải tự nhớ việc nào đang nằm ở cửa sổ nào.

Vmax Nexus nhận phần đưa thư đó. Đây là một lớp giao tiếp mỏng chạy trên máy bạn: chuyển yêu cầu đến đúng phiên Claude Code hoặc Codex, theo dõi đến khi xong và giữ câu trả lời để ChatGPT đọc.

| Tự làm bằng tay | Với Vmax Nexus |
| --- | --- |
| Chép yêu cầu, kế hoạch và kết quả giữa ba cửa sổ | Nói một lần. Tin nhắn được chuyển nguyên văn, kế hoạch của Claude đi thẳng sang Codex |
| Kể lại bối cảnh mỗi khi mở phiên mới | Việc sau tiếp tục trong phiên trước, agent còn nguyên lịch sử |
| Tự nhớ việc nào đang chạy ở đâu | Hỏi ChatGPT, hoặc xem trực tiếp trong panel ở VS Code |
| Canh từng cửa sổ cho đến khi xong | Đóng ChatGPT thì việc vẫn chạy, câu trả lời được lưu trên máy |

> **Automate communication, not agent intelligence. Save tokens without sacrificing capability.**
>
> Nexus chỉ lo việc chuyển tin. Agent vẫn suy nghĩ và làm việc bằng model, công cụ, skill và quyền của chính nó, như khi bạn mở phiên trực tiếp.

## Ba cách làm việc

<p align="center"><img src="docs/images/workflows.svg" width="760" alt="Ba cách làm việc. Một: ChatGPT giao việc, Codex làm trọn, ChatGPT xem lại. Hai: ChatGPT giao việc, Claude làm trọn, ChatGPT xem lại. Ba: Claude nghiên cứu và lập kế hoạch, Codex thực thi. Mỗi vòng, Claude chọn kết quả của Codex về thẳng ChatGPT hay quay lại Claude để làm thêm vòng. Cuối cùng ChatGPT xem lại."></p>

Mỗi viên màu là một phần việc. Mỗi mũi tên là một tin nhắn do Nexus chuyển, mang màu của bên gửi. Nét đứt chỉ có khi Claude muốn xem lại kết quả hoặc làm thêm vòng.

Bạn giao việc bằng lời bình thường trong ChatGPT:

**1. Codex làm trọn**, hợp với mã, sửa lỗi và kiểm thử.

> Dùng Vmax Nexus. Trong `C:\work\my-app`, nhờ Codex tìm nguyên nhân test đăng nhập bị lỗi rồi sửa.

**2. Claude làm trọn**, hợp với nghiên cứu, viết và giao diện.

> Dùng Vmax Nexus. Trong `C:\work\my-app`, nhờ Claude viết lại trang hướng dẫn cho người mới dễ hiểu hơn.

**3. Claude lập kế hoạch, Codex thực thi**, hợp với việc cần nghiên cứu kỹ trước khi làm.

> Dùng Vmax Nexus. Trong `C:\work\my-app`, để Claude nghiên cứu và lập kế hoạch cho tính năng xuất dữ liệu, sau đó Codex thực hiện. Claude xem lại kết quả trước khi kết thúc.

Bạn không chọn thì ChatGPT chọn. Phần lớn công việc chỉ cần một agent. Ở cách thứ ba, câu hỏi của Codex sẽ đến Claude trước, bạn không phải đứng giữa.

Nexus chỉ cần biết thư mục, không phải khai báo dự án. Nếu cần chọn phiên, ChatGPT hỏi bạn một lần và Nexus ghi nhớ lựa chọn đó.

## Cài đặt

**Cần có:** Windows x64, Node.js 24.13 trở lên, Git, VS Code với extension Claude Code, Codex hoặc cả hai. Đăng nhập extension bằng gói subscription và tắt usage credits. Phía ChatGPT cần kết nối được [Remote Desktop Commander](https://mcp.desktopcommander.app), điều này tùy vào gói và workspace của bạn.

### Cách A. Bằng terminal

```powershell
git clone https://github.com/longzu-ComputerScience/Vmax-MultiAgent-Nexus.git vmax-nexus
cd vmax-nexus
npm ci
npm test
node bin/vmax.mjs doctor --refresh
node bin/vmax.mjs bridge install
```

`npm test` build chương trình và chạy bộ test offline. `doctor` kiểm tra đăng nhập và hạn mức. Cả hai đều không gọi model. Lệnh cuối chỉ cần khi bạn dùng Claude trong cửa sổ VS Code: chạy xong, reload mỗi cửa sổ đang mở một lần, lúc không có agent nào đang làm việc.

Tiếp theo là nối ChatGPT với máy. Chạy lệnh này và để nó hoạt động:

```powershell
npx @wonderwhy-er/desktop-commander@latest remote
```

Rồi làm theo [các bước kết nối ChatGPT](docs/INSTALL.md#4-connect-chatgpt), trong đó có đoạn chỉ dẫn để dán vào ChatGPT.

### Cách B. Để agent cài giúp

Dán [prompt cài đặt](docs/INSTALL.md#b-let-an-agent-install-it) vào Claude Code hoặc Codex. Agent kiểm tra máy, cài Nexus cùng Vmax Workflow, và chỉ dừng lại khi cần bạn đăng nhập, đồng ý hoặc chọn. Prompt viết bằng tiếng Anh. Muốn agent trả lời bằng tiếng Việt, bạn thêm một câu ở cuối.

### Dùng cùng Vmax Workflow

Nexus lo đường truyền, còn [Vmax Workflow](https://github.com/longzu-ComputerScience/vmax-workflow) lo cách làm. Đây là skill riêng, giúp Codex và Claude Code nghiên cứu, thực hiện và kiểm chứng dựa trên bằng chứng. Hai dự án hợp để dùng cùng nhau nhưng không phụ thuộc nhau: Nexus không đòi hỏi và không tự chèn skill vào tin nhắn. [Cách cài đặt](docs/INSTALL.md#5-optional-vmax-workflow).

## Cách hoạt động

<p align="center"><img src="docs/images/architecture.svg" width="760" alt="ChatGPT kết nối đến máy của bạn qua Desktop Commander. Trên máy, Nexus chuyển nguyên văn tin nhắn, giữ phiên, hàng đợi và lịch sử. Phiên Claude Code hoặc Codex đang mở ở VS Code nhận tin ngay trong cửa sổ, qua vmax-bridge với Claude và hàng đợi gốc với Codex. Phiên không mở cửa sổ thì chạy ở nền. Nexus không gọi model, không thêm luật, không đổi quyền."></p>

- **Phiên thật.** Tin nhắn hiện ngay trong panel Claude hoặc Codex. Bạn xem, bấm Stop hoặc nhắn thêm như thường. Khi không có cửa sổ nào mở, chính phiên đó chạy ở nền.
- **Quyền vẫn là của bạn.** Nexus không đổi permission mode, sandbox hay cài đặt. Khi cần xin phép, agent hỏi trong panel, hoặc qua ChatGPT nếu đang chạy nền.
- **Đủ chữ hoặc không gửi.** Nếu shell làm hỏng nội dung trên đường vào, Nexus từ chối thay vì gửi một nửa.
- **Chỉ dùng gói subscription.** Nexus kiểm tra trước mỗi lượt và không gửi nếu lượt đó có thể tính vào API key hoặc credit trả phí.
- **Không đụng vào Git.** Bản thân Nexus không commit, stash, chuyển nhánh hay push. Thư mục không cần là repo, cũng không cần sạch.

Lý do của từng ràng buộc có trong [ARCHITECTURE.md](ARCHITECTURE.md).

## Khi công việc dừng lại

ChatGPT đọc được các trạng thái này và giải thích cho bạn. Bảng dưới để bạn tra nhanh.

| Trạng thái | Ý nghĩa và việc cần làm |
| --- | --- |
| `WAITING_SESSION` | Phiên đang bận, hoặc cửa sổ VS Code cần reload một lần. Tin nhắn sẽ tự được gửi |
| `WAITING_QUOTA` | Hết hạn mức của gói. Việc được giữ lại để chạy tiếp sau giờ reset |
| `NEEDS_INPUT`, `NEEDS_APPROVAL` | Agent đang hỏi bạn. Trả lời qua ChatGPT hoặc ngay trong panel |
| `STOPPING` với Codex | Lượt đang chạy trong cửa sổ Codex chỉ dừng được tại đó. Bấm Stop trong panel |
| `BLOCKED` | Lượt bị lỗi hoặc đăng nhập chưa an toàn. Xem `reason`, xử lý, rồi nhờ ChatGPT `resume` |
| `Nothing was sent` | Nội dung bị hỏng trên đường vào. Gửi lại bằng `--file` |

Các lỗi khác có trong [phần xử lý sự cố](docs/INSTALL.md#troubleshooting).

## Giới hạn cần biết

- **Mới chạy trên Windows.** Đã kiểm chứng trên Windows 11, chưa hỗ trợ macOS và Linux.
- **Chưa có số đo về tiết kiệm token.** Khẩu hiệu là mục tiêu thiết kế. Với một agent, Nexus thêm khoảng 80 ký tự vào tin nhắn đầu tiên và không thêm gì ở các lượt sau, nhưng chúng tôi chưa so tổng token hay chất lượng với khi không dùng Nexus. Claude chạy nền nạp toàn bộ cấu hình của bạn nên lượt đầu vẫn tốn token.
- **Ba tình huống mới có test offline,** chưa được chứng minh khi dùng thật: đồng ý cho Claude sửa file qua ChatGPT, chờ qua lúc hết hạn mức, và khởi động lại máy giữa chừng.
- **Phụ thuộc vào giao diện còn thay đổi.** Nexus dùng hàng đợi của Codex app-server và mods API của Claude Code. Lần kiểm chứng thực tế gần nhất: Claude Code 2.1.357 và Codex 0.180.0-alpha.5.1. Sau khi cập nhật extension, chạy lại `node bin/vmax.mjs doctor --refresh`.

## Quyền riêng tư

Nexus lưu yêu cầu, câu trả lời, trạng thái và số token đã dùng trong `~/.vmax-hub` trên máy bạn. Nexus không lưu token đăng nhập và từ chối yêu cầu chứa API key nhận dạng được.

ChatGPT, Desktop Commander, Claude và Codex là dịch vụ trực tuyến, nội dung đi qua đó tuân theo điều khoản của từng bên. Khi đang chạy, Remote Desktop Commander cho phép ChatGPT thực thi lệnh dưới tài khoản Windows của bạn. **Hãy tắt nó khi không dùng.**

## Tài liệu

Các tài liệu này viết bằng tiếng Anh để agent cũng đọc được.

| Bạn muốn | Đọc |
| --- | --- |
| Cài đặt, cập nhật, chuyển máy, gỡ bỏ | [docs/INSTALL.md](docs/INSTALL.md) |
| Hướng dẫn cho ChatGPT khi giao việc | [README_FOR_CHATGPT.md](README_FOR_CHATGPT.md) |
| Làm việc trong panel Claude và Codex | [docs/claude-and-codex.md](docs/claude-and-codex.md) |
| Hiểu thiết kế và mã nguồn | [ARCHITECTURE.md](ARCHITECTURE.md) |

## Phát triển và giấy phép

Mã nguồn ở `src/`, test ở `test/`, chạy bằng `npm test`. `poc/`, `bench/`, `evidence/` và [docs/history](docs/history) là hồ sơ nghiên cứu của các bản trước, không cần để chạy Nexus. Các hình được vẽ bằng [docs/images/build.py](docs/images/build.py).

Đến hết bản 0.8.0, dự án mang tên VMax Agent Hub. Lệnh `vmax.mjs`, thư mục `~/.vmax-hub`, các biến `VMAX_*` và plugin `vmax-bridge` giữ tên cũ để cài đặt và lịch sử hiện có tiếp tục hoạt động.

Dự án chưa chọn giấy phép. Khi chưa có file `LICENSE`, mọi quyền được bảo lưu.
