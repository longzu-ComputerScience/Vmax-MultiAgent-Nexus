# VMax Agent Hub 0.3

ChatGPT giao mục tiêu qua Desktop Commander. Hub điều phối phiên Codex hoặc Claude trong VS Code và cả lượt chạy nền. Mặc định Hub đọc repo hiện tại và chỉ sửa trực tiếp khi project đã cấp quyền. [Nghiệm thu 0.3](HANDOFF.md) còn giới hạn về ngắt lượt từ xa và quyền của panel. Mặc định một Goal dùng một session Codex. Xem [hướng dẫn cho ChatGPT](README_FOR_CHATGPT.md), [kiến trúc](ARCHITECTURE.md) và [bàn giao](HANDOFF.md).

## Cài và kiểm tra

Windows x64, Node.js từ 24.13, Git for Windows, bản Codex CLI trong extension OpenAI của VS Code. Cần sandbox Windows đã hoạt động để chạy code và nghiệm thu. Claude Code là tùy chọn qua extension hoặc `~/.local/bin/claude.exe`. Đăng nhập subscription bằng ứng dụng chính thức. Tắt Usage credits của Claude. Dùng PowerShell tại thư mục Hub.

```powershell
npm ci
npm test
node bin/vmax.mjs guide
node bin/vmax.mjs doctor --refresh
```

`npm test` build TypeScript và chạy test offline. Chạy `npm run build` sau khi sửa mã. Mỗi lệnh CLI trả một dòng JSON. `doctor --refresh` truy vấn tài khoản và quota trực tiếp. `doctor` và `quota` dùng snapshot đã lưu, có thể đã cũ. Mỗi inference vẫn kiểm tra lại.

**Trước khi nâng cấp** chạy `stop` từ bản cũ rồi chờ tất cả runner và lượt đang thực thi kết thúc. Lần mở đầu sẽ sao lưu DB 0.1 hoặc 0.2 bằng `VACUUM INTO` tại `hub-0.1-<id>.db` hoặc `hub-0.2-<id>.db`, sau đó migrate trong transaction lên `user_version=3`. Đường dẫn nằm trong `meta.migrationBackup`. Không dùng CLI cũ trên DB mới. Để rollback, dừng hết tiến trình, giữ riêng cả thư mục hiện tại kể cả WAL và SHM. Dùng bản sao backup đổi tên thành `hub.db` trong home trống với mã cũ. Khôi phục các đường dẫn evidence và worktree tương ứng trước khi tiếp tục. Không mang WAL, SHM của DB mới sang. Dữ liệu sau thời điểm backup chỉ có ở bản mới.

Mặc định dùng `~/.vmax-hub`. Dùng cùng `--home 'C:\HubScratch\home'` ở mọi lệnh để tách môi trường thử. Chọn thư mục riêng ngoài repo, ngoài TEMP, không đồng bộ lên cloud. Không đặt repo đầu vào trong Hub home. Không dùng chung máy hoặc home với tác nhân không tin cậy.

## Đăng ký repo đã được phép

Chỉ đăng ký repo Git thông thường, đáng tin, có HEAD, các dependency cần thiết đã cài. Khi dùng checkout, agent thấy cả tài nguyên local. Khi cách ly bằng worktree, chỉ các file thuộc commit gốc được mang sang. Profile hỗ trợ Git, Node, Python 3.12 trong LocalAppData và PowerShell. `tools` nhận thư mục PATH tuyệt đối đã kiểm tra, nằm ngoài repo và Hub. Khai báo trước các lệnh được phép trong policy, ví dụ `C:\briefs\policy.json`.

```json
{
  "native": true,
  "web": false,
  "providers": ["codex", "claude"],
  "write": ["churn/**"],
  "protected": ["tests", "data"],
  "checks": {
    "tests": {"argv": ["python", "-m", "pytest", "-q", "-p", "no:cacheprovider"]},
    "holdout": {"argv": ["python", "-m", "churn.evaluate", "data/snapshots.csv"], "timeoutSeconds": 180}
  },
  "approval": true,
  "maxCalls": 6,
  "minutes": 30,
  "maxUsage": 70
}
```

```powershell
node bin/vmax.mjs project add churn --repo 'C:\projects\churn' --policy-file 'C:\briefs\policy.json'
node bin/vmax.mjs projects
```

Mỗi mục `write` là một file, `dir/**` hoặc `**`. Các hạn chế ở `<home>/policy.json`, project và brief cùng có hiệu lực. Kiểm tra thay đổi trên đĩa là điều kiện để commit. Quyền ghi của sandbox trong lúc chạy rộng hơn danh sách này. Mặc định Hub bảo vệ tests, benchmark, file ẩn, cấu hình, hướng dẫn agent và một số script. Cây có đường dẫn nhạy cảm, tên không hỗ trợ, symlink, junction, submodule, hardlink, Git filter hay cấu hình runtime cục bộ không phù hợp sẽ bị chặn. Project 0.1 vẫn đọc được. Đăng ký lại ở home riêng nếu cần cấp quyền native cho repo đã đăng ký với quyền đọc hẹp.

Mỗi check dùng mảng argv cố định. Đầu tiên là tên chương trình trên PATH, ví dụ `node` hoặc `python`. Không nội suy shell. Dùng `node` với script cụ thể thay vì wrapper `npm.cmd`. Kiểm tra cả nội dung script, dependency, Git config và hướng dẫn, skill trong repo trước khi cấp quyền. Dùng `web: true` riêng cho project được phép tra cứu công khai. Giới hạn thư mục của Claude không tương đương sandbox hệ điều hành. Codex sandbox vẫn có thể đọc ngoài worktree. Không chạy với mã lạ hoặc dữ liệu bí mật.

## Phiên VS Code và quyền checkout

Hai quyền tùy chọn `"panel": true` và `"checkout": true` trong project độc lập, mặc định tắt. Với project native cũ đã hết việc, người dùng có thể cấp hoặc rút từng quyền qua `project access P --policy-file ABS.json`. File chỉ chứa các cờ đã xác nhận, chẳng hạn `{"panel":true}`. Thay đổi policy làm thay đổi digest dùng để kiểm chứng hồ sơ cũ.

- Research đọc tại chỗ nếu kiểm tra được repo. Sửa trực tiếp cần checkout sạch, không có Goal xung đột và không có tài nguyên ignored trùng phạm vi ghi. Để giữ cache, nên khai báo `files` cụ thể. Khi không an toàn, chế độ tự động chọn worktree. Ép `"place":"checkout"` sẽ dừng nếu không đáp ứng được. `"place":"worktree"` luôn cách ly.
- Khi sửa trực tiếp, dành riêng các file cho Goal đến lúc duyệt. Luôn xem `goal report G` và toàn bộ diff so với `base`. Hub yêu cầu duyệt trước khi tạo ref riêng. Git không cho biết ai đã viết từng byte trong lúc agent hoạt động. Không duyệt nếu có can thiệp đồng thời. Hub giữ nguyên HEAD và index. Nội dung đã sửa vẫn nằm trên đĩa, kể cả khi từ chối. Không tự stash, reset, checkout hay merge.
- Chỉ bật panel cho repo và cấu hình extension đáng tin. Claude dùng một mod chung trong `bridge` của bản Hub đã kiểm tra và hộp thư ở `<home>\bridge`. Không đặt Hub home trong repo. Dùng `bridge paths` để xem đường dẫn, `bridge install` khi được phép và `bridge remove` để gỡ hai biến của Hub. CLI chỉ thêm mục còn thiếu vào `claudeCode.environmentVariables`, từ chối giá trị xung đột và kiểm tra lại sau khi ghi. Chạy khi VS Code rảnh, mở phiên mới sau đó. Hub không reload cửa sổ. Gỡ biến không xóa lịch sử. Với profile thử, truyền `--profile ABS` có hai thư mục con `code` (user data) và `extensions`.
- Kiểm tra `session list P`. Nếu cần chọn, dùng `session bind P ID --provider claude` hoặc `codex` một lần. `session open P --provider codex` mở lại, `session new P --provider claude` tạo và gắn phiên. `session unbind P --provider claude` bỏ liên kết. Thêm `--goal G` cho workspace cụ thể. Xác nhận URI và thư mục trong VS Code khi được hỏi. Không mở một phiên Claude trong hai cửa sổ.
- Trong brief, `surface` mặc định `auto`. Có thể đặt `panel` để yêu cầu quan sát hoặc `headless` để chạy độc lập. `panelSession` ghim UUID cụ thể cho provider đầu. Review luôn dùng phiên độc lập. Khi yêu cầu panel mà chưa có ứng viên, Hub thử mở phiên một lần. Nếu có nhiều khả năng, Hub chờ quyết định ở `WAITING_SESSION`. Không gửi suy đoán vào phiên gần nhất. Khi đã gắn, mở đúng phiên để tiếp tục.
- Các extension dùng cơ chế thử nghiệm. Sau mỗi nâng cấp chạy smoke test trong [HANDOFF](HANDOFF.md). Đặc biệt, `goal cancel` có thể cần người dùng bấm Stop. Kiểm tra cả tiến trình con trước khi giải phóng lượt chưa rõ.

## Giao việc

Ví dụ `C:\briefs\goal.json` cho project trên.

```json
{
  "objective": "Sửa sai lệch trong báo cáo holdout, giữ API và CLI.",
  "effort": "medium",
  "acceptance": {
    "criteria": "Không dùng thông tin tương lai, tách khách hàng giữa train và test.",
    "commands": ["tests", "holdout"],
    "protected": ["README.md"]
  }
}
```

```powershell
node bin/vmax.mjs goal submit --project churn --key churn-01 --brief-file 'C:\briefs\goal.json'
node bin/vmax.mjs status
node bin/vmax.mjs approvals
```

Dùng id từ kết quả cho `goal report G`, `goal events G --since 0` và `goal verify G`. `verify` có thể chạy lại lệnh của project trong sandbox. Khi cần duyệt, xem thay đổi và xin quyết định của người dùng trước `approve ID` hoặc `deny ID`. Kết quả là commit cục bộ ở nhánh `vmax/<id>-v<revision>` trong repo. Revision dùng lại cây sẽ giữ nguyên tên nhánh. Hub không merge, push, cài gói, deploy hay submit. Xem [quy trình tiếp tục](README_FOR_CHATGPT.md).

## Dữ liệu và chi phí

Hub lưu DB, worktree, báo cáo và hash evidence ở máy này. Runtime lưu session riêng và có thể hiện trong lịch sử người dùng. Giữ kín thư mục, kể cả bản sao lưu. Chỉ dùng `bin/vmax.mjs` cho công việc thật. `poc/` là mã nghiên cứu lịch sử, có script thử quyền trên đường dẫn thật và script tốn quota. Không chạy lại các script thử biên đó.

CLI không nhận API key. Quota, billing và giới hạn bảo mật được giải thích trong [kiến trúc](ARCHITECTURE.md). Xem [kết quả 0.3](evidence/production-0.3.json) và [benchmark 0.2](evidence/production-0.2.json).
