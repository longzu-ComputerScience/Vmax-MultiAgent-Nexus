<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/vmax-nexus-dark.svg">
    <img src="docs/images/vmax-nexus-light.svg" width="380" alt="Vmax Nexus">
  </picture>
</p>

<h1 align="center">Vmax Multi-Agent Nexus</h1>

<p align="center">
  <b>Lớp giao tiếp giữa ChatGPT, Claude Code và Codex trên máy tính của bạn.</b><br>
  Automate communication, not agent intelligence. Save tokens without sacrificing capability.
</p>

<p align="center">
  <a href="#3-quy-trình-làm-việc">Quy trình</a> ·
  <a href="#4-cài-đặt">Cài đặt</a> ·
  <a href="#5-kiến-trúc">Kiến trúc</a> ·
  <a href="#7-giới-hạn-hiện-tại">Giới hạn</a> ·
  <a href="#9-tài-liệu">Tài liệu</a>
</p>

## 1. Tổng quan

Kết hợp nhiều AI agent trong một dự án thường đòi hỏi người dùng tự chuyển yêu cầu, kế hoạch và kết quả giữa các ứng dụng. Mỗi lần bàn giao làm tăng thao tác thủ công, buộc phải trình bày lại bối cảnh và khiến tiến độ khó theo dõi.

Vmax Nexus tự động hóa khâu bàn giao này. Bạn mô tả công việc trong ChatGPT. ChatGPT giữ nguyên lời bạn khi đó đã là yêu cầu hoàn chỉnh, hoặc tổng hợp lại khi yêu cầu hình thành qua nhiều lượt trao đổi. Nexus chuyển yêu cầu đến phiên Claude Code hoặc Codex trên máy tính, theo dõi quá trình thực hiện và trả kết quả về ChatGPT để đánh giá.

Nexus chỉ đảm nhận việc giao tiếp. Mỗi agent vẫn sử dụng model, công cụ, skill và quyền truy cập do bạn thiết lập.

## 2. Tính năng chính

- **Giao việc từ một nơi.** Gửi yêu cầu, theo dõi tiến độ và nhận kết quả trong ChatGPT.
- **Bàn giao trực tiếp giữa các agent.** Kế hoạch của Claude được chuyển thẳng đến Codex. Câu hỏi của Codex được chuyển lại cho Claude.
- **Làm việc trên phiên gốc.** Tin nhắn xuất hiện trong panel Claude hoặc Codex ở VS Code, hoặc phiên chạy nền không cần cửa sổ.
- **Chuyển giữa VS Code và chế độ nền từ xa.** Yêu cầu ChatGPT chuyển, Nexus tự dừng lượt đang chạy, mở hoặc làm mới đúng tab rồi tiếp tục trong cùng phiên. Nexus không tự chuyển khi bạn chưa đồng ý.
- **Duy trì ngữ cảnh.** Yêu cầu tiếp theo sử dụng lại phiên trước đó cùng toàn bộ lịch sử.
- **Hoạt động độc lập với cuộc trò chuyện.** Công việc tiếp tục khi đóng ChatGPT. Kết quả được lưu trên máy tính.
- **Chỉ sử dụng gói subscription.** Nexus sử dụng tài khoản đã đăng nhập trong Claude Code và Codex, không dùng API key. Usage credits cần được tắt ở cả hai tài khoản để không phát sinh phí.

## 3. Quy trình làm việc

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/workflows-dark.svg">
    <img src="docs/images/workflows-light.svg" width="100%" alt="Ba quy trình làm việc. Quy trình 1: ChatGPT giao yêu cầu, Codex thực hiện toàn bộ, ChatGPT đánh giá. Quy trình 2: ChatGPT giao yêu cầu, Claude thực hiện toàn bộ, ChatGPT đánh giá. Quy trình 3: Claude lập kế hoạch, Codex thực hiện. Kết quả được gửi thẳng đến ChatGPT, hoặc quay lại Claude để xem xét trước khi Claude giao vòng tiếp theo hay gửi kết luận.">
  </picture>
</p>

| Quy trình | Phù hợp với |
| --- | --- |
| **Codex thực hiện toàn bộ** | Phát triển tính năng, sửa lỗi, kiểm thử, công việc lập trình kéo dài |
| **Claude thực hiện toàn bộ** | Nghiên cứu, phân tích, soạn thảo tài liệu, thiết kế giao diện |
| **Claude lập kế hoạch, Codex thực hiện** | Công việc cần nghiên cứu kỹ trước khi triển khai, hoặc cần nhiều vòng |

Bạn có thể chỉ định quy trình hoặc để ChatGPT lựa chọn. Phần lớn công việc chỉ cần một agent. Trong quy trình thứ ba, Claude quyết định ở mỗi vòng: kết quả của Codex được gửi thẳng đến ChatGPT, hay quay lại Claude để xem xét.

### 3.1. Ví dụ yêu cầu

Yêu cầu được viết bằng ngôn ngữ tự nhiên trong ChatGPT, kèm đường dẫn thư mục làm việc:

```text
Dùng Vmax Nexus. Trong C:\work\my-app, yêu cầu Codex tìm nguyên nhân
khiến test đăng nhập thất bại, sau đó sửa lỗi và chạy lại test.
```

```text
Dùng Vmax Nexus. Trong C:\work\my-app, yêu cầu Claude nghiên cứu và lập kế hoạch
cho tính năng xuất dữ liệu, sau đó Codex thực hiện. Claude xem xét kết quả
trước khi kết thúc.
```

Không cần khai báo dự án trước. Khi cần chọn phiên làm việc, ChatGPT sẽ hỏi và Nexus ghi nhớ lựa chọn cho các lần sau.

## 4. Cài đặt

Có hai cách cài đặt: [bằng terminal](#42-cài-đặt-bằng-terminal) hoặc [bằng AI agent](#43-cài-đặt-bằng-ai-agent).

### 4.1. Yêu cầu hệ thống

| Thành phần | Yêu cầu |
| --- | --- |
| Hệ điều hành | Windows x64, đã kiểm chứng trên Windows 11 |
| Công cụ | Git, Node.js 24.13 trở lên |
| Trình soạn thảo | VS Code với extension Claude Code, Codex hoặc cả hai |
| Tài khoản | Đăng nhập bằng gói subscription, đã tắt usage credits |
| ChatGPT | Kết nối được với [Remote Desktop Commander](https://mcp.desktopcommander.app), tùy theo gói và workspace |

### 4.2. Cài đặt bằng terminal

**Bước 1.** Tải và kiểm tra Nexus:

```powershell
git clone https://github.com/longzu-ComputerScience/Vmax-MultiAgent-Nexus.git vmax-nexus
cd vmax-nexus
npm ci
npm test
node bin/vmax.mjs doctor --refresh
```

`npm test` build chương trình và chạy bộ test offline. `doctor` kiểm tra trạng thái đăng nhập và hạn mức. Cả hai lệnh đều không gọi model.

**Bước 2.** Kết nối Claude trong VS Code. Bỏ qua bước này nếu bạn chỉ dùng Codex:

```powershell
node bin/vmax.mjs bridge install
```

Sau đó reload mỗi cửa sổ VS Code đang mở một lần, khi không có agent nào đang chạy.

**Bước 3.** Khởi động Remote Desktop Commander và giữ tiến trình hoạt động:

```powershell
npx @wonderwhy-er/desktop-commander@latest remote
```

**Bước 4.** [Kết nối ChatGPT](docs/INSTALL.md#4-connect-chatgpt) và thêm đoạn chỉ dẫn được cung cấp trong hướng dẫn.

### 4.3. Cài đặt bằng AI agent

Sao chép [prompt cài đặt](docs/INSTALL.md#b-let-an-agent-install-it) vào Claude Code hoặc Codex. Agent sẽ kiểm tra môi trường, cài đặt Nexus cùng Vmax Workflow và yêu cầu bạn xác nhận ở những bước cần thiết.

### 4.4. Tích hợp Vmax Workflow (tùy chọn)

[Vmax Workflow](https://github.com/longzu-ComputerScience/vmax-workflow) là skill dành cho Codex và Claude Code, định hướng agent nghiên cứu, triển khai và kiểm chứng dựa trên bằng chứng. Skill này bổ trợ cho Nexus nhưng hoạt động độc lập. Nexus không yêu cầu cài đặt và không tự chèn skill vào tin nhắn. Xem [hướng dẫn cài đặt](docs/INSTALL.md#5-optional-vmax-workflow).

## 5. Kiến trúc

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/architecture-dark.svg">
    <img src="docs/images/architecture-light.svg" width="100%" alt="Kiến trúc Vmax Nexus. ChatGPT kết nối đến máy tính qua Remote Desktop Commander. Trên máy, Nexus chuyển tin nguyên văn, duy trì phiên, hàng đợi và lịch sử. Claude Code nhận tin trong cửa sổ VS Code qua vmax-bridge hoặc chạy nền bằng claude -p. Codex nhận tin trong cửa sổ VS Code qua hàng đợi gốc hoặc chạy nền bằng app-server.">
  </picture>
</p>

| Nguyên tắc | Cách thực hiện |
| --- | --- |
| **Giữ nguyên quyền** | Không thay đổi permission mode, sandbox hoặc cấu hình. Yêu cầu cấp quyền được hiển thị trong panel, hoặc qua ChatGPT khi agent chạy nền |
| **Bảo toàn nội dung** | Từ chối gửi khi phát hiện nội dung bị shell làm thay đổi |
| **Không gửi trùng** | Mỗi lượt có một mã riêng và không được gửi lại khi chưa xác định kết quả |
| **Không can thiệp Git** | Bản thân Nexus không commit, stash, chuyển nhánh hoặc push. Thư mục làm việc không bắt buộc là repository |

Thiết kế chi tiết và lý do của từng ràng buộc được trình bày trong [ARCHITECTURE.md](ARCHITECTURE.md).

## 6. Trạng thái công việc

| Trạng thái | Ý nghĩa | Cách xử lý |
| --- | --- | --- |
| `WAITING_SESSION` | Phiên đang bận, hoặc tab VS Code chưa sẵn sàng | Đọc `reason`. Tin nhắn được gửi khi phiên sẵn sàng. Nếu có `decide`, ChatGPT hỏi bạn muốn tiếp tục ở đâu |
| `WAITING_QUOTA` | Lượt chạy dừng vì hết hạn mức của gói | Chờ đến khi hạn mức được đặt lại |
| `NEEDS_INPUT` | Agent cần thêm thông tin | Trả lời qua ChatGPT |
| `NEEDS_APPROVAL` | Agent chạy nền cần cấp quyền | Xem và quyết định qua ChatGPT |
| `STOPPING` | Lượt đang chạy đang được dừng | Với Codex mở trong VS Code, chọn Stop trong panel Codex |
| `BLOCKED` | Lượt chạy gặp lỗi, hoặc đăng nhập chưa đạt yêu cầu | Đọc `reason`, khắc phục rồi tiếp tục bằng `resume`. Riêng lượt Codex bị ngắt trong panel: nếu bạn bấm tiếp tục ngay tại đó trong vòng 30 phút, Nexus tự theo dõi tiếp và không gửi lại tin |

Khi agent đang làm việc, bạn có hai cách gửi thêm yêu cầu:

| Mục đích | Lệnh | Cách hoạt động |
| --- | --- | --- |
| Bổ sung hoặc điều chỉnh ngay | `reply GOAL --now` | Ngắt lượt đang chạy và gửi nội dung mới ngay trong cùng phiên |
| Giao việc tiếp theo | `reply GOAL` | Xếp hàng, gửi khi lượt đang chạy kết thúc |

Để chuyển nơi làm việc của phiên, dùng `surface GOAL background` hoặc `surface GOAL panel`. Lịch sử, session ID và thay đổi trong mã nguồn được giữ nguyên.

Các sự cố khác được hướng dẫn trong [phần xử lý sự cố](docs/INSTALL.md#troubleshooting).

## 7. Giới hạn hiện tại

- **Nền tảng.** Chưa hỗ trợ macOS và Linux.
- **Codex mở trong VS Code.** Chỉ cửa sổ Codex mới ngắt được lượt chạy của chính nó. Khi dùng `--now`, bạn cần chọn Stop trong panel. Nếu tin mới nằm trong hàng đợi mà chưa chạy, chọn Steer. Claude và Codex chạy nền được ngắt tự động.
- **Chuyển nơi làm việc.** Extension Claude không mở phiên được tạo ở chế độ nền (`--session background`). Nếu có thể cần xem trong VS Code, hãy bắt đầu bằng `--session new`. Phiên Codex chỉ rời VS Code sau khi bạn đóng tab của nó.
- **Hiệu quả token.** Tiết kiệm token là mục tiêu thiết kế, chưa phải kết quả đo lường. Với quy trình một agent, Nexus bổ sung khoảng 80 ký tự vào tin nhắn đầu tiên và không bổ sung ở các lượt sau. Tổng lượng token và chất lượng chưa được so sánh với cách làm thủ công. Claude chạy nền nạp toàn bộ cấu hình của bạn nên lượt đầu vẫn tiêu tốn token.
- **Phạm vi kiểm chứng.** Ba tình huống mới được kiểm thử offline: cho phép Claude sửa file qua ChatGPT, tiếp tục sau khi hết hạn mức, và khôi phục sau khi khởi động lại máy.
- **Phụ thuộc bên ngoài.** Nexus sử dụng hàng đợi của Codex app-server và mods API của Claude Code, là các giao diện có thể thay đổi. Phiên bản được kiểm chứng gần nhất là Claude Code 2.1.358 và Codex 0.180.0-alpha.5.1. Chạy lại `node bin/vmax.mjs doctor --refresh` sau khi cập nhật extension.

## 8. Bảo mật và quyền riêng tư

- Yêu cầu, câu trả lời, trạng thái và số token đã dùng được lưu trong `~/.vmax-hub` trên máy tính của bạn.
- Nexus không lưu token đăng nhập và từ chối yêu cầu chứa API key nhận dạng được.
- ChatGPT, Desktop Commander, Claude và Codex là dịch vụ trực tuyến. Nội dung gửi qua các dịch vụ này tuân theo điều khoản của từng nhà cung cấp.

> [!IMPORTANT]
> Khi đang hoạt động, Remote Desktop Commander cho phép ChatGPT thực thi lệnh dưới tài khoản Windows của bạn. Hãy tắt tiến trình này khi không sử dụng.

## 9. Tài liệu

| Tài liệu | Nội dung |
| --- | --- |
| [Hướng dẫn cài đặt](docs/INSTALL.md) | Cài đặt, cập nhật, chuyển máy, gỡ bỏ và xử lý sự cố |
| [Hướng dẫn cho ChatGPT](README_FOR_CHATGPT.md) | Cách ChatGPT giao việc, theo dõi và nhận kết quả |
| [Hướng dẫn cho Claude và Codex](docs/claude-and-codex.md) | Cách làm việc trong panel và quy ước bàn giao |
| [Kiến trúc](ARCHITECTURE.md) | Thiết kế hệ thống, ràng buộc và cơ chế khôi phục |

Các tài liệu trên được viết bằng tiếng Anh.

## 10. Phát triển

```powershell
npm ci
npm test
```

Mã nguồn nằm trong `src/`, bộ test trong `test/`. Các thư mục `poc/`, `bench/`, `evidence/` và [docs/history](docs/history) lưu hồ sơ nghiên cứu của các phiên bản trước. Hình minh họa được tạo bằng [docs/images/build.py](docs/images/build.py).

Dự án có tên VMax Agent Hub đến hết phiên bản 0.8.0. Lệnh `vmax.mjs`, thư mục `~/.vmax-hub`, các biến `VMAX_*` và plugin `vmax-bridge` được giữ nguyên để tương thích với dữ liệu hiện có.

## 11. Giấy phép

Dự án chưa công bố giấy phép. Mọi quyền được bảo lưu cho đến khi có file `LICENSE`.
