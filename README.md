# VMax Agent Hub 0.2

ChatGPT giao mục tiêu qua Desktop Commander. Hub chạy agent trên một Git worktree riêng, kiểm tra thay đổi và trả báo cáo khi người dùng quay lại. Mặc định một Goal dùng một session Codex. Xem [hướng dẫn cho ChatGPT](README_FOR_CHATGPT.md), [kiến trúc](ARCHITECTURE.md) và [bàn giao](HANDOFF.md).

## Cài và kiểm tra

Windows x64, Node.js từ 24.13, Git for Windows, bản Codex CLI trong extension OpenAI của VS Code. Cần sandbox Windows đã hoạt động để chạy code và nghiệm thu. Claude Code là tùy chọn qua extension hoặc `~/.local/bin/claude.exe`. Đăng nhập subscription bằng ứng dụng chính thức. Tắt Usage credits của Claude. Dùng PowerShell tại thư mục Hub.

```powershell
npm ci
npm test
node bin/vmax.mjs guide
node bin/vmax.mjs doctor --refresh
```

`npm test` build TypeScript và chạy test offline. Chạy `npm run build` sau khi sửa mã. Mỗi lệnh CLI trả một dòng JSON. `doctor --refresh` truy vấn tài khoản và quota trực tiếp. `doctor` và `quota` dùng snapshot đã lưu, có thể đã cũ. Mỗi inference vẫn kiểm tra lại.

**Trước khi nâng cấp** hãy dừng daemon 0.1 bằng CLI cũ và đợi runner thoát. Lần mở đầu tiên sao lưu DB 0.1 bằng `VACUUM INTO` tại `hub-0.1-<id>.db` rồi migrate trong transaction lên `user_version=2`. Hub từ chối khi còn daemon, lease hoặc run đang chạy. Không chạy CLI cũ trên DB mới. Để khôi phục, giữ nguyên thư mục, dừng mọi tiến trình và mở bản sao lưu trong một home riêng với phiên bản cũ, giữ các đường dẫn evidence và worktree tương ứng.

Mặc định dùng `~/.vmax-hub`. Dùng cùng `--home 'C:\HubScratch\home'` ở mọi lệnh để tách môi trường thử. Chọn thư mục riêng ngoài repo, ngoài TEMP, không đồng bộ lên cloud. Không đặt repo đầu vào trong Hub home. Không dùng chung máy hoặc home với tác nhân không tin cậy.

## Đăng ký repo đã được phép

Chỉ đăng ký repo Git thông thường, đáng tin, có HEAD, các dependency cần thiết đã cài. Agent thấy cây đầy đủ tại commit đó, gồm hướng dẫn dự án. Thay đổi chưa commit, venv và dependency không track ở repo gốc sẽ không được mang sang. Profile hỗ trợ Git, Node, Python 3.12 trong LocalAppData và PowerShell. `tools` nhận thư mục PATH tuyệt đối đã kiểm tra, nằm ngoài repo và Hub. Khai báo trước các lệnh được phép trong policy, ví dụ `C:\briefs\policy.json`.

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
node bin/vmax.mjs goal create --project churn --key churn-01 --brief-file 'C:\briefs\goal.json'
node bin/vmax.mjs status
node bin/vmax.mjs approvals
```

Dùng id từ kết quả cho `goal report G`, `goal events G --since 0` và `goal verify G`. `verify` có thể chạy lại lệnh của project trong sandbox. Khi cần duyệt, xem thay đổi và xin quyết định của người dùng trước `approve ID` hoặc `deny ID`. Kết quả là commit cục bộ ở nhánh `vmax/<id>-v<revision>` của worktree. Revision dùng lại cây sẽ giữ nguyên tên nhánh. Hub không merge, push, cài gói, deploy hay submit. Xem [quy trình tiếp tục](README_FOR_CHATGPT.md).

## Dữ liệu và chi phí

Hub lưu DB, worktree, báo cáo và hash evidence ở máy này. Runtime lưu session riêng và có thể hiện trong lịch sử người dùng. Giữ kín thư mục, kể cả bản sao lưu. Chỉ dùng `bin/vmax.mjs` cho công việc thật. `poc/` là mã nghiên cứu lịch sử, có script thử quyền trên đường dẫn thật và script tốn quota. Không chạy lại các script thử biên đó.

CLI không nhận API key. Quota, billing và giới hạn bảo mật được giải thích trong [kiến trúc](ARCHITECTURE.md). Số đo ở [evidence/production-0.2.json](evidence/production-0.2.json) áp dụng cho fixture đã thử.
