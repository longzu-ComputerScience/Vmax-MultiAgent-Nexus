# VMax Agent Hub 0.2

**Automate handoffs, save tokens, preserve agent capabilities.**

ChatGPT chọn mục tiêu, runtime, ngân sách và khi nào tách vai trò. Hub quản lý quyền, phiên, trạng thái, kiểm tra và xuất bản cục bộ. Agent đọc tài liệu dự án, nghiên cứu, viết code và thử nghiệm bằng công cụ native. Căn cứ thiết kế ở [RESEARCH.md mục 10](RESEARCH.md) và [pilot 0.2](evidence/production-0.2.json). Bản thiết kế ban đầu ở `85b7462:ARCHITECTURE.md`.

## Luồng thực thi

```text
ChatGPT → Desktop Commander → bin/vmax.mjs → SQLite WAL
                                              ↕
                            daemon → runner giữ lease cho Goal
                                       ├─ preflight → native session → report
                                       ├─ Git worktree → codex sandbox → checks
                                       └─ review và approval nếu cần → nhánh Goal
```

1. [CLI](src/cli.ts) xử lý từng lệnh ngắn. [Store](src/store.ts) khóa idempotency theo key và hash brief chuẩn hóa. Project ghi repo, quyền và argv cố định. Goal ghi base, revision, ngân sách, session, checkpoint và hash nội dung. Run ghi provider, model, effort, mode, promptChars, quota, usage, báo cáo và đường dẫn evidence. Hub không lưu transcript hay bản sao mã trong prompt. Runtime có lịch sử riêng.
2. [Daemon](src/daemon.ts) dùng named pipe trên Windows, cấp tối đa hai lease trong transaction. [Runner](src/runner.ts) ghi heartbeat và đánh dấu trước inference, verification và publish. Mất runner trước dispatch được thử lại một lần. Mất runner giữa tác vụ có side effect chuyển sang `BLOCKED`, run đang chạy thành `LOST`. Hủy và pause ngắt tiến trình provider khi phát hiện mất lease. Không thể đảm bảo mọi tiến trình con của runtime chết theo khi hệ điều hành giết runner. Phải xem cây trước khi tiếp tục.
3. [Policy](src/policy.ts) lấy giao phạm vi ghi và provider, hợp file được bảo vệ, ngân sách thấp nhất, yêu cầu approval từ bất kỳ tầng nào. Quyền tra cứu công khai phải có ở project. Brief chỉ tham chiếu check đã đăng ký. Thay đổi policy làm mất hiệu lực revision. `WAITING_EXTERNAL` chỉ đọc checkpoint với backoff tối đa 60 giây. `WAITING_QUOTA` kiểm tra lại sau thời gian reset.
4. [Workspace](src/workspace.ts) duyệt manifest Git trước checkout. Chỉ hỗ trợ Git repo thường có `.git` tại gốc. Tắt hooks, fsmonitor và global config cho Git do Hub gọi. Chặn Git filter, include, đường dẫn nhạy cảm và liên kết. So sánh index với base và băm byte thực trên đĩa kể cả file ignored, untracked, skip-worktree. Từ chối mọi thay đổi đã stage. Kiểm tra HEAD, nhánh và con trỏ worktree. Cây lớn bị giới hạn bởi bộ đệm Git 8 MiB và 128 MiB mỗi file.
5. [Checks](src/checks.ts) giải quyết executable từ PATH đã chọn, chạy worker Node cố định trong `codex sandbox -P :workspace`. Worker chạy argv không qua shell. Kết quả có nonce giúp phân biệt check thất bại với sandbox hoặc chương trình không khởi động được. Timeout mặc định 300 giây mỗi check. Lỗi sandbox chặn Goal. Không có nhánh chạy lệnh trên host khi thất bại. Test cần tạo file tạm phải tự dọn trước khi trả về. Hub kiểm tra lại snapshot sau bộ check, sau review và trước commit.
6. Khi đủ bằng chứng, tạo cây Git từ base và đúng blob đã kiểm chứng bằng index riêng. `commit-tree` và `update-ref` chỉ cập nhật nhánh Goal nếu vẫn trỏ vào base. Cây đã duyệt bị sửa sẽ không được publish. Approval gắn với revision, mã kiểm tra và diff, tiêu thụ một lần. Kho gốc không bị đổi HEAD hay file làm việc. Git lưu thêm metadata worktree, object và ref.

## Phiên và điều kiện dừng

[Workflow](src/workflow.ts) mặc định một bước implement. Research chỉ đọc và trả nguồn, Hub không tự chứng nhận tính đúng của trích dẫn. A/B dùng hai phiên riêng để tách quyền đọc và ghi. Handoff chuyển báo cáo cuối, mục tiêu, ràng buộc và kết quả liên quan. Prompt yêu cầu báo cáo ngắn, parser giới hạn 24.000 ký tự, báo lỗi nếu vượt. Không cắt trang nguồn ở Hub. Tool của provider vẫn có thể giới hạn trang. Chỉ `status` trong JSON cuối quyết định `blocked` hoặc `needs_user`. Reviewer mới luôn chỉ đọc và có thể `reject` dù test đạt.

- Lỗi acceptance gửi lại chẩn đoán rút gọn, không gửi lại brief hoặc file. Mặc định một lần sửa, điều chỉnh bằng `maxFixes`. `amend` của revision rảnh, cùng base, phạm vi và kế hoạch có thể tái sử dụng cây và phiên đầu. Có thể yêu cầu `new` hoặc `fork`. Fork chỉ nhận phiên Codex do Hub đã ghi nhận trong chính Goal. Không nhận session ID bất kỳ. Không dùng đồng thời phiên đó bên ngoài Hub. Index unique một phần chặn hai lượt RUNNING cùng session trong DB.
- `iterate` dùng research và implement. Các check phải thoát với mã 0. Thêm `"metric":{"key":"accuracy","direction":"maximize","target":0.9}` cho check in một object JSON ở dòng stdout cuối. Hỗ trợ `minimize`. Đo tiến bộ trên candidate đã đổi, cải thiện ít nhất một chỉ số và không làm xấu chỉ số khác. Thiếu metric khi exit 0 chặn Goal. Mặc định hai lần không tiến bộ mở lại các phiên một lần để đổi hướng, lặp lại thì `STAGNATED`.
- Hai lần review từ chối hoặc hết lượt sửa cũng dừng. Giữ ngân sách cho các bước bắt buộc còn lại. Mỗi revision có trần 12 inference, 6 vòng đo, 60 phút và 80% mỗi cửa sổ quota. `maxCalls`, `maxRounds`, `minutes` và `maxUsage` có thể đặt thấp hơn. Hết thời gian, lượt hoặc vòng đo chuyển `EXHAUSTED`. Không dùng ngưỡng token hay thời gian cache để ép mở session. Runtime tự compact.

## Subscription và token

[Codex](src/adapters.ts) xác minh ChatGPT và quota qua app-server trước mỗi lượt. Cần bucket tương thích, ordinary usage, không có credits, cửa sổ 5 giờ và tuần hợp lệ. Dùng `exec --ignore-user-config --json`, tốc độ standard, ép đăng nhập ChatGPT, tắt apps, plugins, remote control và hooks. Research và review dùng read-only, implement dùng workspace-write. Giữ shell, patch, hướng dẫn và skill native. Web ở chế độ cached nếu project cho phép.

[Claude](src/claude.ts) chỉ chọn Sonnet 5.5. `auth status --json` phải xác nhận claude.ai firstParty và gói hỗ trợ. Cổng `/usage` và inference dùng cùng môi trường, cấu hình, model, effort và công cụ. Tắt hooks, bỏ settings do user hoặc repo cung cấp và MCP. Gate phải thoát thành công, đủ init, usage report và result, nguồn API key là none, credits tắt, API time và token bằng 0. Cửa sổ 0% chưa kích hoạt có thể chưa có reset. Schema lạ, timeout, dữ liệu không nhất quán hoặc overage trong stream đều chặn. Giới hạn công cụ theo worktree, không Bash, web chỉ khi được phép. Claude không có OS sandbox tương đương trên Windows. Xem [cảnh báo billing của Anthropic](https://code.claude.com/docs/en/model-config#fable-and-usage-credits).

Mỗi run ghi `quota_before` và khi có thể `quota_after`. Thay đổi ở provider giữa gate và inference vẫn có thể xảy ra. Không có bảo đảm tuyệt đối về hóa đơn. Bộ lọc môi trường không truyền API key từ tiến trình cha. Không mở tệp đăng nhập để kiểm tra. Các CLI chính thức dùng trạng thái đăng nhập của chúng.

- `usage` là riêng lượt, `session_usage` là cộng dồn. Codex trả cộng dồn cả phần kế thừa sau resume và fork. Hub trừ bộ đếm phiên cha. Claude trả theo lần gọi, Hub cộng dồn và chuẩn hóa input bằng input mới cộng cache read và cache write. Reasoning nằm trong output nếu provider cung cấp. Trường thiếu là unknown, `null` hoặc vắng mặt. Lưu số đo trước khi xử lý báo cáo, kể cả lượt lỗi có usage.
- Theo [bảng giá credits OpenAI](https://learn.chatgpt.com/docs/pricing) ngày 16/12/2026, giá input, cached, output trên một triệu token lần lượt là `50 / 2.5 / 250` cho GPT-6.2 Sol, `2.5 / 0.25 / 12.5` cho GPT-6 Luna. `weighted = round(input - cached + cached × giá_cached / giá_input + output × giá_output / giá_input)`. Đây là proxy theo đơn giá. Quota subscription được quan sát riêng. Không cộng các model dùng đơn vị khác nhau. Claude để `weighted: null`.

## Phạm vi tin cậy và tương thích

Chỉ dùng repo và dependency đã xem xét. Git config, skill, test, công cụ, hướng dẫn và dữ liệu có thể gây side effect hoặc ảnh hưởng kết quả. Việc tắt mạng shell không cô lập mọi kênh truyền. Canary ngoài worktree trong scratch đã đọc được, ghi bị chặn. Không thêm quy tắc filesystem deny hoặc sửa ACL. Lọc secret ở CLI và kiểm tra đường dẫn chỉ giảm rủi ro. Không coi phương pháp này là cách chạy mã thù địch.

Migration lưu toàn bộ run cũ. Goal 0.1 chưa xong chuyển BLOCKED, không tự dispatch. [QuickJS](src/verify.ts) chỉ phục vụ `goal verify` của hồ sơ cũ. Luật so khớp từ vựng, schema kế hoạch và thử nghiệm 0.1 chỉ còn trong PoC lịch sử. Brief kiểu `checks` cũ trả hướng dẫn chuyển sang `acceptance.commands`.

## Phiên native, thiết kế cho 0.3 (chưa có trong `src/`)

Căn cứ ở [RESEARCH.md mục 11](RESEARCH.md). VS Code giữ tiến trình agent, lịch sử và giao diện. Hub chỉ chọn phiên, giao việc, chờ kết quả và kiểm chứng.

```text
runner → cổng quota → chọn phiên ┬ Codex: thread/queue/add → app-server của cửa sổ chạy lượt
                                 ├ Claude: hộp thư → mod trong phiên → $.prompt.submit
                                 └ không có cửa sổ: chạy headless như 0.2
       ← khóa giao việc, trạng thái lượt ← inspect worktree → checks → commit như 0.2
```

**Liên kết phiên.** Một bảng mới `bindings(project, provider, session, cwd, place, confirmed, used)`, khóa chính là project và provider. `place` là `worktree` hoặc `checkout`. Không lưu transcript, tiêu đề hay model. Model, effort, quyền và trạng thái bận được đọc lại trước mỗi lượt vì người dùng có thể đổi.

**Chọn phiên**, theo thứ tự:

1. Phiên brief chỉ định, hoặc phiên đã liên kết với project. Phải cùng repo. Không lấy phiên mới nhất chỉ vì nó mới.
2. Chưa có liên kết: trả danh sách ngắn (ID, tiêu đề, thư mục, thời gian, trạng thái) để người dùng chọn một lần rồi lưu.
3. Không có phiên phù hợp, ngữ cảnh đã khác việc mới, hoặc người dùng muốn tách: tạo phiên mới trên worktree và mở nó. Goal mới không tự kéo theo phiên mới.

**Nơi ghi.** Mặc định luôn là worktree của Goal.

| Cách | Giữ ngữ cảnh | Checkout của người dùng | Khi nào |
| --- | --- | --- | --- |
| Claude vào worktree bằng `EnterWorktree` rồi thoát | Có, cùng phiên | Không đổi | Mặc định khi đã có phiên. Đặt worktree trong `.claude/worktrees/` nếu không muốn bị hỏi mỗi lần |
| Codex fork sang worktree | Có, phiên mới | Không đổi | Mặc định khi hội thoại ngắn |
| Phiên mới trên worktree với brief ngắn | Không | Không đổi | Hội thoại dài hoặc đã lạc đề |
| Làm ngay trong checkout | Có, cùng phiên, rẻ nhất với Codex | **Bị sửa** | Chỉ khi project được cấp quyền riêng `checkout: true`. Ghi lại hash của mọi thay đổi có sẵn. Sau lượt, thay đổi có sẵn phải còn nguyên, kiểm tra và commit vẫn làm ở worktree sạch |

**Một người ghi tại một thời điểm.** Codex có khóa gốc. Với Claude, Hub phải tự giữ luật: không bao giờ `--resume` một phiên có trong `claude agents --json`. Hub không cắt ngang lượt của người dùng. Khi người dùng bấm Stop, việc kế tiếp bị giữ và Goal chờ quyết định.

**Quyền.** Lượt trong panel dùng quyền, model và effort của phiên đó. Hub không đổi chúng. Nếu quyền rộng hơn mức project cho phép (Full access, `bypassPermissions`) hoặc model không nằm trong danh sách, Hub không giao việc và báo lý do.

**Mất kết nối.** Khóa giao việc là `goal-rev-attempt`. Runner chết không làm mất lượt trong panel. Khi khởi động lại, Hub tìm khóa này trong hàng đợi, receipt và thread rồi nối tiếp, không gửi lại.
