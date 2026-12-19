# VMax Agent Hub 0.4

Bạn nói chuyện với ChatGPT. ChatGPT giao việc cho Claude Code hoặc Codex trên máy bạn qua Hub. Hub giữ phiên làm việc, chạy kiểm tra của project, báo lỗi lại cho agent sửa và lưu kết quả thành commit cục bộ. Bạn không phải chép prompt hay kết quả giữa các agent.

Đọc thêm: [hướng dẫn cho ChatGPT](README_FOR_CHATGPT.md), [kiến trúc và giới hạn bảo mật](ARCHITECTURE.md), [trạng thái nghiệm thu](HANDOFF.md), [cách đo benchmark](bench/README.md).

## Cài đặt

Cần Windows x64, Node.js từ 24.13, Git for Windows và extension Codex, Claude Code của VS Code đã đăng nhập bằng gói subscription. Tắt Usage credits của Claude. Claude dùng sandbox của Codex để chạy lệnh, thiếu Codex thì Claude vẫn đọc và sửa file nhưng không có shell.

```powershell
npm ci
npm test
node bin/vmax.mjs doctor --refresh
```

Mỗi lệnh trả một dòng JSON. `npm test` chạy offline, không gọi model. Chạy `npm run build` sau khi sửa mã.

Để mọi hội thoại ChatGPT đều biết có Hub, dán một lần đoạn cuối của [README_FOR_CHATGPT.md](README_FOR_CHATGPT.md) vào phần hướng dẫn của Project hoặc Custom instructions.

## Dùng hằng ngày

1. Mở máy, mở VS Code như bình thường. Hub tự khởi động khi ChatGPT gọi lệnh đầu tiên.
2. Lần đầu với một repo, nói với ChatGPT đường dẫn repo. Hub đề xuất quyền và các lệnh kiểm tra, ChatGPT hỏi bạn một lần rồi đăng ký.
3. Nêu việc cần làm. Có thể đóng ChatGPT, việc vẫn chạy.
4. Hỏi ChatGPT tình trạng, hoặc xem trực tiếp trong panel VS Code nếu đã cấp quyền `panel`. Bạn có thể nhắn thêm ngay trong panel.
5. Khi xong, commit nằm ở nhánh `vmax/...`. Đồng ý thì ChatGPT chạy `goal accept` để đưa vào nhánh của bạn. Muốn sửa tiếp thì nói tiếp, Hub dùng lại đúng phiên cũ.

Hub không push, merge, deploy, cài gói toàn cục hay đổi cách thanh toán.

## Quyền của project

`project detect --repo ABS` tạo policy gợi ý. Ví dụ:

```json
{
  "native": true,
  "web": false,
  "checkout": true,
  "panel": true,
  "write": ["**", "package.json", "tests/**"],
  "protected": ["data/golden"],
  "checks": {
    "test": { "argv": ["npm", "run", "--silent", "test"], "timeoutSeconds": 900 }
  },
  "approval": false
}
```

```powershell
node bin/vmax.mjs project add churn --repo 'C:\projects\churn' --policy-file 'C:\briefs\policy.json'
```

| Quyền | Ý nghĩa |
| --- | --- |
| `write` | Nơi agent được sửa. `**` không gồm test, file cấu hình, `package.json`, script, file ẩn và hướng dẫn cho agent. Muốn cho sửa thì ghi rõ tên |
| `protected` | Không bao giờ được sửa, dù `write` có cho |
| `checks` | Lệnh Hub chạy để nghiệm thu, trong sandbox. Trượt thì agent tự sửa, mặc định tối đa hai lần |
| `checkout` | Sửa ngay trong thư mục đang mở. Cần khi project có `node_modules` hoặc môi trường ảo. Không cấp thì Hub dùng worktree riêng |
| `panel` | Chạy trong phiên VS Code để bạn xem và can thiệp |
| `web` | Cho tra cứu công khai |
| `approval` | Hỏi bạn trước mỗi commit đã kiểm tra |
| `maxCalls`, `minutes`, `maxUsage` | Hạ trần số lượt, thời gian, phần trăm quota. Trần mặc định 12 lượt, 60 phút, 80% |

File chứa bí mật như `.env`, khóa và thư mục `.git`, `.claude`, `.codex`, `node_modules` không bao giờ được đưa vào commit của Hub. Khi thư mục đang có thay đổi dở, Hub không đụng vào mà chuyển sang worktree. Giới hạn chung cho mọi project đặt ở `~/.vmax-hub/policy.json`. Đổi `checkout` và `panel` sau này bằng `project access P --policy-file ABS.json`.

Chỉ đăng ký repo bạn tin. Sandbox chặn ghi ra ngoài nhưng agent vẫn có thể đọc file khác trên máy.

## Xem trực tiếp trong VS Code

Codex dùng được ngay. Claude cần bật cầu nối một lần:

```powershell
node bin/vmax.mjs bridge paths
node bin/vmax.mjs bridge install
```

Lệnh thêm hai biến `CLAUDE_CODE_PLUGIN_DIRS` và `VMAX_BRIDGE_DIR` vào cài đặt VS Code, giữ nguyên mọi mục khác. Mở phiên Claude mới sau khi cài. `bridge remove` gỡ hai biến đó.

- Phiên đang mở giữ nguyên model và effort bạn đã chọn.
- Chọn phiên: `session list P`, `session bind P ID --provider claude`. Tạo mới: `session new P --provider codex`. Không mở cùng một phiên Claude ở hai cửa sổ.
- Hủy việc: trạng thái `STOPPING` nghĩa là lượt trong VS Code có thể chưa dừng. Claude thường dừng trong vài giây. Với Codex, bấm Stop trong panel.
- Phiên Codex với extension 26.1215 (codex-cli 0.179): chỉ cửa sổ đang giữ phiên mới chạy được hàng đợi của phiên đó, và panel chỉ chạy tin nhắn do chính người dùng gõ. Vì vậy Hub làm như sau:
  - Không cửa sổ nào giữ phiên: Hub chạy lượt ngay trong phiên đó, với model, quyền và lịch sử của phiên. Xong thì trả quyền và model về như cũ. Lượt nằm trong lịch sử, người dùng mở phiên là thấy và nhắn tiếp được.
  - Một cửa sổ VS Code đã mở phiên: cửa sổ giữ phiên cho tới khi đóng (đã thử 20 phút và qua 6 giờ máy ngủ). Hub chờ ở `WAITING_SESSION` và không tính lượt gọi. Đóng cửa sổ đó, hoặc giao cho Codex chạy nền (`panel: false`), hoặc dùng panel Claude.
  - Trong lúc Hub chạy, panel mở phiên đó chỉ thấy ảnh chụp kèm nút Retry. Bấm Retry sau khi Hub xong thì thấy đủ lượt.

## Nâng cấp và quay lại bản cũ

Chạy `node bin/vmax.mjs stop` và chờ việc đang chạy kết thúc. Lần mở đầu tiên sau nâng cấp, Hub sao lưu dữ liệu cũ thành `hub-<phiên bản>-<id>.db` rồi mới chuyển đổi. Bản 0.4 dùng cùng định dạng dữ liệu với 0.3. Để quay lại, dừng Hub, giữ riêng toàn bộ thư mục home, rồi đặt bản sao lưu thành `hub.db` trong home trống với mã cũ. Dữ liệu sau thời điểm sao lưu chỉ có ở bản mới.

Sau khi VS Code cập nhật extension, chạy `doctor --refresh`. Phần panel dựa trên giao diện còn thử nghiệm của hai extension. Khi không xác nhận được, Hub chờ và nêu lý do, không gửi bừa.

## Dữ liệu

Mặc định ở `~/.vmax-hub`, một kho chung cho mọi project. `--home ABS` tách môi trường thử. Không đặt home trong repo, trong TEMP hay thư mục đồng bộ đám mây. `clean` dọn worktree đã xong. `poc/` là mã nghiên cứu cũ, không dùng cho công việc thật.
