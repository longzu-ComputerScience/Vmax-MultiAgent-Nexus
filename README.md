# VMax Agent Hub 0.6

**Automate communication, minimize token usage, preserve agent capabilities.**

Bạn chỉ giao việc trong ChatGPT. ChatGPT chọn một trong ba cách, hoặc theo đúng cách bạn chọn:

1. Codex làm trọn.
2. Claude làm trọn.
3. Claude nghiên cứu và lập plan, Codex thực thi. Claude tự quyết kết quả của Codex về thẳng ChatGPT hay quay lại để Claude lập plan tiếp, và tự quyết khi nào dừng.

Hub chỉ là đường truyền: chuyển yêu cầu và kết quả, giữ đúng phiên của từng agent, chạy kiểm tra của project và bảo vệ thay đổi có sẵn của bạn. Agent dùng công cụ và skill của chính nó. ChatGPT luôn xét kết quả cuối và báo lại cho bạn.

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
5. Khi xong, kết quả nằm sẵn trong repo của bạn, trên nhánh đang mở, chưa commit. Muốn commit thì nói với ChatGPT. Muốn sửa tiếp thì nói tiếp, Hub dùng lại đúng phiên và đúng repo đó.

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
| `checkout` | Cho agent sửa ngay trong repo đang mở, kể cả khi có thay đổi chưa commit. Đây là cách làm mặc định. Không cấp thì Hub báo thiếu quyền, không tự chuyển sang worktree |
| `commit` | `false` là cấm Hub commit. Không ghi gì thì Hub chỉ commit khi bạn yêu cầu |
| `panel` | Chạy trong phiên VS Code để bạn xem và can thiệp |
| `workspace` | Thư mục bạn mở Claude hoặc Codex, khi nó không phải là chính Git repo: thư mục cha chứa repo, hoặc một thư mục con của repo |
| `folders` | Thư mục của workspace, ngoài repo, mà agent được ghi, ví dụ `artifacts`. Mặc định phần ngoài repo chỉ để đọc |
| `web` | Cho tra cứu công khai |
| `approval` | Hỏi bạn trước mỗi commit |
| `maxCalls`, `minutes`, `maxUsage` | Hạ trần số lượt, thời gian, phần trăm quota. Trần mặc định 12 lượt, 60 phút. Quota không có trần mặc định, `maxUsage` chỉ có tác dụng khi bạn đặt |

File chứa bí mật như `.env`, khóa và thư mục `.git`, `.claude`, `.codex`, `node_modules` không bao giờ được đưa vào commit của Hub. Giới hạn chung cho mọi project đặt ở `~/.vmax-hub/policy.json`. Đổi `checkout`, `panel`, `commit`, `workspace` và `folders` sau này bằng `project access P --policy-file ABS.json`.

Chỉ đăng ký repo bạn tin. Sandbox chặn ghi ra ngoài nhưng agent vẫn có thể đọc file khác trên máy.

## Thay đổi chưa commit của bạn

- Trước mỗi việc, Hub ghi lại file nào đang khác với commit gần nhất. Report chỉ liệt kê phần thay đổi trong lúc làm việc.
- Hub không stage, stash, reset, đổi nhánh hay tạo commit ngầm.
- Agent có thể sửa tiếp chính file bạn đang sửa dở. Bản của bạn trước việc đó được chép vào `~/.vmax-hub/runs/<goal>-before`, trừ file nhạy cảm và phần vượt 64 MB. `clean` xóa các bản chép này.
- Khi bạn yêu cầu commit, Hub chỉ commit file của việc đó bằng Git của bạn (tên, hook, chữ ký). Phần bạn đã stage giữ nguyên. File vốn đã có thay đổi của bạn thì Hub hỏi trước, vì commit sẽ gồm cả hai phần.
- Hub dừng và nêu đúng lý do khi nhánh bị đổi giữa chừng, file của việc bị sửa trong lúc kiểm tra, hoặc một việc khác đang sửa cùng repo.
- Nếu bạn tự sửa file trong lúc agent đang chạy, Hub không phân biệt được ai đã sửa.
- Muốn làm trên bản tách riêng thì nói với ChatGPT. Khi đó Hub dùng worktree, commit nằm ở nhánh `vmax/...` và `goal accept` đưa vào nhánh của bạn.

## Xem trực tiếp trong VS Code

Codex dùng được ngay. Claude cần bật cầu nối một lần:

```powershell
node bin/vmax.mjs bridge paths
node bin/vmax.mjs bridge install
```

Lệnh thêm hai biến `CLAUDE_CODE_PLUGIN_DIRS` và `VMAX_BRIDGE_DIR` vào cài đặt VS Code, giữ nguyên mọi mục khác. Mở phiên Claude mới sau khi cài. `bridge remove` gỡ hai biến đó.

- Phiên đang mở giữ nguyên model, effort và chế độ quyền bạn đã chọn, kể cả Full Access. Hub không nâng cũng không hạ quyền. Full Access không cho phép Hub commit, push hay deploy.
- Panel Claude chỉ chặn thêm điều bạn đã đặt cho project: `write`, `protected` và `web: false`. Cửa sổ mở từ trước khi nâng cấp cần reload để áp dụng.
- Chọn phiên: `session list P`, `session bind P ID --provider claude`. Tạo mới: `session new P --provider codex`. Không mở cùng một phiên Claude ở hai cửa sổ.
- Hủy việc: trạng thái `STOPPING` nghĩa là lượt trong VS Code có thể chưa dừng. Claude thường dừng trong vài giây. Với Codex, bấm Stop trong panel.
- Phiên Codex với extension từ 26.1218 (codex-cli 0.180):
  - Cửa sổ VS Code đang mở phiên: việc của Hub chạy ngay trong panel đó. Bạn thấy từng bước, bấm Stop và nhắn tiếp được. Nếu bạn đang có lượt riêng, việc của Hub đợi trong hàng đợi của panel tối đa 5 phút.
  - Không cửa sổ nào mở phiên: Hub chạy lượt trong chính phiên đó rồi trả quyền và model về như cũ. Mở phiên ra là thấy lượt trong lịch sử.
  - Cửa sổ còn chạy Codex cũ (0.179): Hub chờ ở `WAITING_SESSION`. Reload cửa sổ để dùng bản mới.
- Quota: Hub không dừng ở mức phần trăm nào. Chỉ khi một cửa sổ quota đã dùng hết, việc mới chờ tới giờ reset. Hub không bao giờ dùng Usage credits.

## Nâng cấp và quay lại bản cũ

Chạy `node bin/vmax.mjs stop` và chờ việc đang chạy kết thúc. Lần mở đầu tiên sau nâng cấp, Hub sao lưu dữ liệu cũ thành `hub-<phiên bản>-<id>.db` rồi mới chuyển đổi. Bản 0.6, 0.5 và 0.4 dùng cùng định dạng dữ liệu với 0.3. Để quay lại, dừng Hub, giữ riêng toàn bộ thư mục home, rồi đặt bản sao lưu thành `hub.db` trong home trống với mã cũ. Dữ liệu sau thời điểm sao lưu chỉ có ở bản mới.

Sau khi VS Code cập nhật extension, chạy `doctor --refresh`. Phần panel dựa trên giao diện còn thử nghiệm của hai extension. Khi không xác nhận được, Hub chờ và nêu lý do, không gửi bừa.

## Dữ liệu

Mặc định ở `~/.vmax-hub`, một kho chung cho mọi project. `--home ABS` tách môi trường thử. Không đặt home trong repo, trong TEMP hay thư mục đồng bộ đám mây. `clean` dọn worktree và bản chép của việc đã xong. `poc/` là mã nghiên cứu cũ, không dùng cho công việc thật.
