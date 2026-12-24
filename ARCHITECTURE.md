# Kiến trúc VMax Agent Hub 0.8

**Hub connects agents. It does not govern their intelligence or capabilities.**

Quy tắc thiết kế: cơ chế nào cản trở ChatGPT hoặc agent, dù rất ít, thì bỏ, trừ khi chứng minh được rằng thiếu nó Hub không chuyển được lời, hoặc vi phạm một yêu cầu cốt lõi của người dùng (chỉ dùng subscription, không mất và không gửi trùng lượt, không lộ credential).

## Đường đi của một yêu cầu

```text
ChatGPT → Desktop Commander → bin/vmax.mjs (một lệnh, một dòng JSON)
                                   │
                              hub.db (SQLite WAL)
                                   │
                    daemon → một runner cho mỗi goal
                                   │
          ┌────────────────────────┴───────────────────────┐
   phiên đang mở trong VS Code                  không có cửa sổ giữ phiên
   Codex: hàng đợi native của thread            Codex: app-server, cùng thread
   Claude: mod vmax-bridge trong cửa sổ         Claude: claude -p, cùng session
          └────────────────────────┬───────────────────────┘
                     câu trả lời nguyên văn → ChatGPT hoặc agent kia
```

| File | Việc |
| --- | --- |
| [cli.ts](src/cli.ts) | Lệnh cho ChatGPT, `guide`, report gọn |
| [store.ts](src/store.ts) | Project, goal, lượt chạy, sự kiện, phiên đã gắn. Chống gửi trùng |
| [daemon.ts](src/daemon.ts) | Khởi động runner, đánh thức việc đang chờ, tự tắt khi hết việc |
| [runner.ts](src/runner.ts) | Một lượt từ lúc chọn phiên tới lúc có kết quả, hủy, phục hồi, chuyển câu hỏi xin quyền |
| [flow.ts](src/flow.ts) | Soạn tin nhắn, đọc dòng cuối, chuyển giao giữa hai agent |
| [codex.ts](src/codex.ts), [claude.ts](src/claude.ts) | Nói chuyện với từng công cụ, đọc tài khoản và quota |
| [bridge.ts](src/bridge.ts), [register.js](bridge/hooks/register.js) | Hộp thư giữa Hub và cửa sổ Claude |
| [session.ts](src/session.ts) | Liệt kê, tìm, mở, tạo phiên native |
| [git.ts](src/git.ts) | Nhận ra repo và so sánh trước, sau. Chỉ đọc |
| [provider.ts](src/provider.ts), [common.ts](src/common.ts) | Tiến trình, môi trường, cổng subscription, kiểu dữ liệu |
| [migrate.ts](src/migrate.ts) | Nâng dữ liệu từ mọi bản cũ |

## Năng lực native được giữ thế nào

- Codex: `thread/start` không kèm sandbox, approval, tool hay web. Codex tự lấy `config.toml` và mức trust của thư mục. Hub chỉ cố định cách đăng nhập và địa chỉ của gói ChatGPT để không thể rơi sang API key.
- Claude chạy nền: `claude -p` với user, project và local settings như bình thường, nên có đủ CLAUDE.md, MCP, skill, plugin, hook. `--permission-prompt-tool stdio` đưa câu hỏi xin quyền về Hub thay vì tự từ chối.
- Phiên trong VS Code giữ nguyên thiết lập của người dùng. Hub chỉ đổi model hoặc effort khi yêu cầu nêu rõ, và chỉ cho lượt của việc đó. Phiên Codex đang mở không đổi được từ ngoài: khác model thì Hub chờ và nói rõ, không gửi bằng model khác.
- Môi trường của agent là môi trường của người dùng, trừ các biến chuyển sang API trả tiền hoặc máy chủ khác, và biến riêng của tiến trình Claude hoặc VS Code đã gọi Hub.
- Tiến trình nền agent để lại sau lượt không bị Hub tắt. Chỉ `cancel` mới dừng cả cây tiến trình của lượt do Hub chạy.
- Thư mục làm việc là nơi người dùng mở phiên. Git repo có thể nằm trong đó, hoặc bao quanh nó, hoặc không có. Không cần repo sạch.

## Hub thêm gì vào tin nhắn

Lời của người dùng đi trước, nguyên văn. Sau đó, chỉ ở lượt đầu của mỗi agent: `--context` nếu có, đường dẫn project nếu khác thư mục phiên, và một câu về cách báo khi cần câu trả lời. Với `claude+codex`, Claude nhận thêm giải thích về bốn dòng cuối:

| Dòng cuối | Hub làm |
| --- | --- |
| `VMAX: codex` | Chuyển plan cho Codex, kết quả về ChatGPT |
| `VMAX: codex_return` | Chuyển plan cho Codex, kết quả quay lại phiên Claude |
| `VMAX: question` | Từ Codex: câu hỏi sang Claude. Còn lại: `NEEDS_INPUT` cho ChatGPT |
| `VMAX: done` hoặc không có dòng nào | Xong. Riêng Claude trong `claude+codex` mà không ghi dòng nào thì hỏi ChatGPT bước tiếp theo |

Agent đơn không cần ghi dòng nào. Câu trả lời không đọc được vẫn được lưu nguyên văn. Hub không gọi lại agent vì định dạng, không chấm điểm, không tự sửa.

## Những ràng buộc còn lại và lý do

| Ràng buộc | Vì sao phải có |
| --- | --- |
| Chỉ gửi khi xác nhận được subscription, credits tắt, không có API key | Yêu cầu cốt lõi về chi phí. Không đọc được thì chờ và đọc lại |
| Chờ khi quota đã hết | Provider sẽ từ chối lượt. Hub giữ việc và tự chạy lại |
| Mỗi phiên một lượt của Hub tại một thời điểm | Hai lượt chen nhau trong một phiên làm lẫn câu trả lời. Các phiên khác nhau chạy song song, không giới hạn số lượng |
| Một mã giao cho mỗi lượt, không tự gửi lại khi chưa rõ kết quả | Chống chạy trùng. Mất runner thì tra lượt cũ trước. Lượt bị đứt được làm tiếp trong cùng phiên bằng một tin ngắn, tối đa ba lần đứt rồi hỏi |
| Cửa sổ Claude phải có cầu nối bản 7 (reload một lần) | Không có cầu nối thì không có đường chính thức nào để gửi vào cửa sổ đang mở |
| Từ chối yêu cầu chứa API key hoặc token theo dạng đã biết, che chúng trong câu trả lời | Người dùng yêu cầu không ghi secret vào dữ liệu của Hub |
| `--turns`, `--minutes`, `--percent` | Chỉ có khi người dùng đặt |
| Không chuyển đổi dữ liệu khi lượt của bản cũ còn chạy | Nếu chuyển, kết quả của lượt đó sẽ mất |

Cửa sổ VS Code của Codex chỉ dừng lượt được từ chính nó. Đây là giới hạn của provider.

## Trạng thái và phục hồi

`QUEUED`, `RUNNING`, `NEEDS_APPROVAL`, `NEEDS_INPUT`, `WAITING_QUOTA`, `WAITING_SESSION`, `STOPPING`, `PAUSED`, `BLOCKED`, `COMPLETED`, `CANCELLED`.

- Mã giao được ghi xuống trước khi gửi. Runner chết thì runner mới tra mã đó trong phiên native: đã xong thì lấy kết quả, còn chạy trong cửa sổ thì theo dõi tiếp, đã đứt thì ghi `LOST` và làm tiếp, chưa tới thì gửi.
- `cancel` và `pause` chờ xác nhận lượt native đã dừng. `cancel --force` bỏ qua bước chờ khi người dùng đã tự kiểm tra.
- Codex đọc từ ngoài thấy lượt đang chạy trong cửa sổ như đã đứt. Hub chỉ coi là xong khi có `completedAt` hoặc không cửa sổ nào giữ phiên.
- Câu trả lời, usage và quota của từng lượt nằm trong bảng `runs`. Bản ghi đầy đủ là lịch sử của chính Claude và Codex.

## Hộp thư Claude

Hub ghi một file vào `inbox`, đúng một cửa sổ giành được file bằng thao tác đổi tên. Cửa sổ đối chiếu mã phiên, mã dùng một lần và hạn giao, chạy lệnh `/usage` có sẵn để xác nhận subscription (không gọi model), rồi mới gửi. Biên nhận quay về qua `out`. Mod không xem và không chặn công cụ nào.

Ai chạy được mã dưới tài khoản Windows của người dùng thì cũng ghi được vào hộp thư, giống như họ gõ được vào panel. Hub không tạo thêm quyền cho họ: lượt vẫn chạy trong chế độ quyền người dùng đã chọn.

## Phụ thuộc vào giao diện thử nghiệm

Codex app-server (`thread/queue/*`) và Claude Mods API còn có thể đổi. Đã thử với Codex 0.180.0-alpha.5.1 và Claude Code 2.1.357. Sau khi extension cập nhật, chạy `doctor --refresh`. Danh sách phiên Codex đọc từ file trạng thái của Codex ở chế độ chỉ đọc.

Căn cứ nghiên cứu ban đầu ở [RESEARCH.md](RESEARCH.md). Thiết kế các bản trước xem bằng `git show f4b1c36:ARCHITECTURE.md`.
