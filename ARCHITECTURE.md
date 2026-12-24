# VMax Agent Hub 0.5

**Automate communication, minimize token usage, preserve agent capabilities.**

Hub là hạ tầng giao tiếp. ChatGPT chọn một trong ba cách làm (Codex làm trọn, Claude làm trọn, Claude lập plan rồi Codex thực thi) và xét kết quả cuối. Hub chuyển yêu cầu, bối cảnh và kết quả, giữ đúng phiên native, theo dõi trạng thái và bảo vệ repo, subscription, phục hồi. Agent tự nghiên cứu, lập kế hoạch, viết code, thiết kế và kiểm thử bằng công cụ native. Căn cứ thiết kế ở [RESEARCH.md](RESEARCH.md). Bản thiết kế ban đầu ở `85b7462:ARCHITECTURE.md`.

## Luồng thực thi

```text
ChatGPT → Desktop Commander → bin/vmax.mjs → SQLite WAL
                                              ↕
                            daemon → runner giữ lease cho Goal
                                       ├─ preflight → native session → report
                                       ├─ repo gốc (worktree khi được yêu cầu) → codex sandbox → checks
                                       └─ review, approval, commit chỉ khi được yêu cầu
```

1. [CLI](src/cli.ts) xử lý từng lệnh ngắn. [Store](src/store.ts) khóa idempotency theo key và hash brief chuẩn hóa. Project ghi repo, quyền và argv cố định. Goal ghi base, revision, ngân sách, session, checkpoint và hash nội dung. Run ghi provider, model, effort, mode, promptChars, quota, usage, báo cáo và đường dẫn evidence. Hub không lưu transcript hay bản sao mã trong prompt. Runtime có lịch sử riêng.
2. [Daemon](src/daemon.ts) dùng named pipe trên Windows, cấp tối đa hai lease trong transaction. [Runner](src/runner.ts) ghi heartbeat và đánh dấu trước inference, verification và publish. Mất runner trước dispatch được thử lại một lần. Mất runner khi panel đang chạy sẽ nối lại bằng mã giao việc đã lưu. Mất runner giữa tác vụ khác có side effect chuyển sang `BLOCKED`, run đang chạy thành `LOST`. Hủy và pause dừng cả cây tiến trình của provider. Nếu runner mất khi lượt headless đang chạy, daemon tìm tiến trình provider theo PID, tên và giờ khởi động, dừng nó rồi cho Goal chạy tiếp một lần từ file trên đĩa. Không chứng minh được tiến trình đã dừng thì Goal ở `BLOCKED`. Sau khi máy ngủ, daemon chờ 15 giây trước khi kết luận runner đã mất.
3. [Policy](src/policy.ts) lấy giao phạm vi ghi và provider, hợp file được bảo vệ, ngân sách thấp nhất, yêu cầu approval từ bất kỳ tầng nào. Quyền tra cứu công khai phải có ở project. Brief chỉ tham chiếu check đã đăng ký. Thay đổi policy làm mất hiệu lực revision. `WAITING_EXTERNAL` chỉ đọc checkpoint với backoff tối đa 60 giây. `WAITING_QUOTA` kiểm tra lại sau thời gian reset.
4. [Workspace](src/workspace.ts) duyệt manifest Git trước checkout. Chỉ hỗ trợ Git repo thường có `.git` tại gốc. Tắt hooks, fsmonitor và global config cho Git do Hub gọi. Chặn Git filter, include và liên kết. Tôn trọng `core.autocrlf` của máy khi so file với blob. Tên file thông thường, kể cả Unicode và `[id]`, được chấp nhận. File nhạy cảm được phép có trong repo nhưng không bao giờ được ghi. Test, cấu hình và `package.json` chỉ ghi được khi policy nêu tên. Trong worktree, so sánh index với base và băm byte thực trên đĩa kể cả file ignored, untracked, skip-worktree. Từ chối mọi thay đổi đã stage. Kiểm tra HEAD, nhánh và con trỏ worktree. Cây lớn bị giới hạn bởi bộ đệm Git 8 MiB và 128 MiB mỗi file.
5. [Checks](src/checks.ts) giải quyết executable từ PATH đã chọn, chạy worker Node cố định trong `codex sandbox -P :workspace`. Worker chạy argv không qua shell. Kết quả có nonce giúp phân biệt check thất bại với sandbox hoặc chương trình không khởi động được. Timeout mặc định 300 giây mỗi check. Lỗi sandbox chặn Goal. Không có nhánh chạy lệnh trên host khi thất bại. Test cần tạo file tạm phải tự dọn trước khi trả về. Hub kiểm tra lại snapshot sau bộ check, sau review và trước commit.
6. Khi đủ bằng chứng, tạo cây Git từ base và đúng blob đã kiểm chứng bằng index riêng. `commit-tree` và `update-ref` chỉ cập nhật nhánh Goal nếu vẫn trỏ vào base. Cây đã duyệt bị sửa sẽ không được publish. Approval gắn với revision, mã kiểm tra và diff, tiêu thụ một lần. Ở chế độ worktree, kho gốc giữ nguyên HEAD và file làm việc. Git lưu thêm metadata worktree, object và ref.

## Audit 0.5: giữ, tinh giản, bỏ

| Thành phần | Quyết định | Lý do |
| --- | --- | --- |
| Store, daemon, runner, lease, idempotency key, evidence | Giữ | Chống chạy trùng, phục hồi sau mất kết nối và reboot (đã chứng minh ở 0.4) |
| Quota gate, kiểm tra subscription, credits tắt | Giữ | Yêu cầu subscription-only |
| Phạm vi ghi, file nhạy cảm | Giữ | Bảo vệ repo |
| Worktree, commit bằng index riêng | Chỉ khi được yêu cầu (0.6) | Mặc định làm tại repo gốc, không commit |
| Hub tự xét chế độ quyền của phiên | Bỏ (0.6) | Trùng với provider, chặn cả lựa chọn Full Access của người dùng |
| Check đã đăng ký chạy trong sandbox, gửi lỗi lại cho agent | Giữ | Chuyển kết quả kiểm tra, bằng chứng cho ChatGPT |
| Owner mode, cầu nối panel Claude | Giữ | Kết nối đúng phiên native |
| Prompt bao ngoài | Tinh giản | Bỏ câu về project instructions, web, cách kiểm thử, render, văn phong báo cáo. Phần thêm cho h5 từ khoảng 1.100 còn 678 ký tự |
| Skill của người dùng khi Claude chạy nền | Khôi phục | Nạp `~/.claude/skills`, `~/.agents/skills` qua plugin chỉ chứa liên kết, không bật user settings |
| Review bắt buộc theo `risk: high` | Bỏ | Chỉ review khi được yêu cầu. `risk` còn trong schema để brief cũ vẫn đọc được, không còn tác dụng |
| Định tuyến | Không có mã | Chỉ là hướng dẫn cho ChatGPT trong `guide` và README_FOR_CHATGPT |
| Key trong văn bản gửi Codex | Bỏ | Key đi qua `clientUserMessageId`. Panel Claude vẫn giữ dòng `[VMax key]` vì hook dùng nó để chặn lượt giả |
| `route: iterate` (đổi chiến lược theo số đo) | Giữ, không khuyến nghị | Trùng một phần với cách 3 nhiều vòng. Brief cũ vẫn chạy. Cân nhắc bỏ ở bản sau |
| Hàng đợi native của Codex | Dùng lại từ 0.180 | Panel đang mở tự chạy việc của Hub, thấy tiến trình trực tiếp. Bản 0.179 thì chờ |

## Phiên và điều kiện dừng

[Workflow](src/workflow.ts) mặc định một bước implement. Prompt gồm nguyên văn yêu cầu, rồi chỉ những điều agent không tự biết: file được sửa, check Hub sẽ chạy, sandbox của Claude chạy nền và một dòng trạng thái cuối. Không có chỉ dẫn về cách nghiên cứu, render, kiểm thử hay văn phong.

Cách 3 (research của Claude rồi implement của Codex) chạy theo dòng cuối của Claude:

| Dòng cuối | Hub làm |
| --- | --- |
| `VMAX: execute` | Giao plan cho Codex. Kết quả đã qua check về thẳng ChatGPT |
| `VMAX: execute_and_return` | Giao plan cho Codex. Kết quả đã qua check quay lại phiên Claude, kể cả vòng chỉ đo và không sửa file |
| `VMAX: done` sau khi xem kết quả | Kết thúc vòng. Không có thay đổi mới thì Goal hoàn tất bằng câu trả lời, không commit |
| Codex: `VMAX: needs_research` | Câu hỏi sang phiên Claude, Claude trả lời rồi Codex làm tiếp trong phiên cũ. Goal không có bước research thì chờ ChatGPT ở `AWAITING_APPROVAL` |

Mỗi agent giữ phiên riêng qua các vòng và qua `goal amend`. `goal amend --research` gửi việc tiếp theo cho Claude. Không có review mặc định. Ngân sách lượt gọi và vòng của Goal chỉ là giới hạn an toàn.

Research chỉ đọc, Hub không tự chứng nhận tính đúng của trích dẫn. Parser giới hạn báo cáo 180.000 ký tự, báo lỗi nếu vượt. Không cắt trang nguồn ở Hub. Tool của provider vẫn có thể giới hạn trang. Headless dùng `status` trong JSON cuối để xác định `blocked` hoặc `needs_user`. Reviewer mới luôn chỉ đọc và có thể `reject` dù test đạt.

- Lỗi acceptance gửi lại chẩn đoán rút gọn, không gửi lại brief hoặc file. Mặc định hai lần sửa, điều chỉnh bằng `maxFixes`. `amend` dùng lại cây và phiên đầu nếu cùng base, phạm vi và kế hoạch, kể cả sau `COMPLETED`. `goal accept` chỉ fast-forward nhánh của người dùng và từ chối khi có thay đổi đè lên. Có thể yêu cầu `new` hoặc `fork`. Fork chỉ nhận phiên Codex do Hub đã ghi nhận trong chính Goal. Không nhận session ID bất kỳ. Không dùng đồng thời phiên đó bên ngoài Hub. Index unique một phần chặn hai lượt RUNNING cùng session trong DB.
- `iterate` dùng research và implement. Các check phải thoát với mã 0. Thêm `"metric":{"key":"accuracy","direction":"maximize","target":0.9}` cho check in một object JSON ở dòng stdout cuối. Hỗ trợ `minimize`. Đo tiến bộ trên candidate đã đổi, cải thiện ít nhất một chỉ số và không làm xấu chỉ số khác. Thiếu metric khi exit 0 chặn Goal. Mặc định hai lần không tiến bộ mở lại các phiên một lần để đổi hướng, lặp lại thì `STAGNATED`.
- Hai lần review từ chối hoặc hết lượt sửa cũng dừng. Giữ ngân sách cho các bước bắt buộc còn lại. Mỗi revision có trần 12 inference, 6 vòng đo và 60 phút. Từ 0.6.1 không còn ngưỡng 80% quota: Goal chỉ chờ khi một cửa sổ quota đã dùng hết hoặc chạm `maxUsage` do người dùng đặt. `maxCalls`, `maxRounds`, `minutes` và `maxUsage` có thể đặt thấp hơn. Hết thời gian, lượt hoặc vòng đo chuyển `EXHAUSTED`. Không dùng ngưỡng token hay thời gian cache để ép mở session. Runtime tự compact.

## Subscription và token

[Codex](src/adapters.ts) xác minh ChatGPT và quota qua app-server trước mỗi lượt. Cần bucket tương thích, ordinary usage, không có credits, cửa sổ 5 giờ và tuần hợp lệ. Headless dùng App Server, trừ review tạm thời dùng `exec --ignore-user-config --json`. Cả hai yêu cầu tốc độ standard, ép đăng nhập ChatGPT, tắt apps, plugins, remote control và hooks. App Server vẫn có thể đọc cấu hình native của máy. Research và review dùng read-only, implement dùng workspace-write. Giữ shell, patch, hướng dẫn và skill native. Web ở chế độ cached nếu project cho phép.

[Claude](src/claude.ts) nhận Sonnet 5.5 (mặc định), Opus 5.5, Haiku 5.5, Opus 5.6 và Sonnet 5.6. `auth status --json` phải xác nhận claude.ai firstParty và gói hỗ trợ. Với headless, cổng `/usage` và inference dùng cùng môi trường, cấu hình, model, effort và công cụ. Nạp CLAUDE.md và skill dựng sẵn như phiên trực tiếp. Skill của người dùng trong `~/.claude/skills` và `~/.agents/skills` được nạp qua hai plugin của Hub trong `~/.vmax-hub/plugins`, mỗi plugin chỉ có manifest và một liên kết tới thư mục skill; plugin có thêm bất kỳ thứ gì khác thì bị bỏ qua. CLAUDE.md toàn cục của người dùng không được nạp ở chế độ này, nên prompt có thêm một câu nhắc dùng skill `vmax-workflow` khi máy có skill đó. Không nạp settings của người dùng (có thể bật hook của plugin, biến môi trường hoặc đường thanh toán khác), không MCP. Công cụ Read và Write còn được mở cho thư mục xem trước riêng của lượt trong thư mục tạm. Repo có `.claude/settings*.json` thì bỏ cả nguồn project vì file đó có thể khai báo hook hoặc quyền shell. Gate phải thoát thành công, đủ init, usage report và result, nguồn API key là none, credits tắt, API time và token bằng 0. Cửa sổ 0% chưa kích hoạt có thể chưa có reset. Schema lạ, timeout, dữ liệu không nhất quán hoặc overage trong stream đều chặn. Công cụ file giới hạn trong thư mục làm việc. [Bash](src/claude-shell.ts) được một hook viết lại để chạy trong sandbox Windows của Codex. Bash không được duyệt sẵn, nên khi hook thiếu hoặc lỗi thì lệnh bị từ chối. Không có Codex thì không có Bash. Web chỉ khi được phép. Xem [cảnh báo billing của Anthropic](https://code.claude.com/docs/en/model-config#fable-and-usage-credits).

Mỗi run ghi `quota_before` và khi có thể `quota_after`. Thay đổi ở provider giữa gate và inference vẫn có thể xảy ra. Không có bảo đảm tuyệt đối về hóa đơn. Bộ lọc môi trường không truyền API key từ tiến trình cha. Không mở tệp đăng nhập để kiểm tra. Các CLI chính thức dùng trạng thái đăng nhập của chúng.

- `usage` là riêng lượt, `session_usage` là cộng dồn. Codex trả cộng dồn cả phần kế thừa sau resume và fork. Hub trừ bộ đếm phiên cha. Claude headless trả theo lần gọi, Hub cộng dồn và chuẩn hóa input bằng input mới cộng cache read và cache write. Reasoning nằm trong output nếu provider cung cấp. Trường thiếu là unknown, `null` hoặc vắng mặt. Lưu số đo trước khi xử lý báo cáo, kể cả lượt lỗi có usage.
- Theo [bảng giá credits OpenAI](https://learn.chatgpt.com/docs/pricing) ngày 16/12/2026, giá input, cached, output trên một triệu token lần lượt là `50 / 2.5 / 250` cho GPT-6.2 Sol, `2.5 / 0.25 / 12.5` cho GPT-6 Luna. `weighted = round(input - cached + cached × giá_cached / giá_input + output × giá_output / giá_input)`. Đây là proxy theo đơn giá. Quota subscription được quan sát riêng. Không cộng các model dùng đơn vị khác nhau. Claude để `weighted: null`.

## Phạm vi tin cậy và tương thích

Chỉ dùng repo và dependency đã xem xét. Git config, skill, test, công cụ, hướng dẫn và dữ liệu có thể gây side effect hoặc ảnh hưởng kết quả. Việc tắt mạng shell không cô lập mọi kênh truyền. Canary ngoài worktree trong scratch đã đọc được, ghi bị chặn. Không thêm quy tắc filesystem deny hoặc sửa ACL. Lọc secret ở CLI và kiểm tra đường dẫn chỉ giảm rủi ro. Không coi phương pháp này là cách chạy mã thù địch.

Migration lưu toàn bộ run cũ. Goal 0.1 chưa xong chuyển BLOCKED, không tự dispatch. `goal verify` với hồ sơ 0.1 kiểm tra hash evidence rồi trả kết quả đã lưu, không chạy lại. Brief kiểu `checks` cũ trả hướng dẫn chuyển sang `acceptance.commands`.

## Phiên native

[CLI](src/session.ts) lưu một binding cho từng cặp project và provider trong DB chung. Cùng một ID không thể gắn cho hai project của cùng provider. `native_sessions` chỉ ghi ID, provider, cwd và thời điểm tạo. Không lưu cuộc trò chuyện. Dữ liệu lịch sử, quyền và phản hồi do extension giữ. [Adapter](src/panel.ts) dùng cùng sổ run, ngân sách và kiểm chứng với headless.

| Trường hợp | Quyết định |
| --- | --- |
| Review, headless chỉ định hoặc không cấp panel | Chạy nền theo policy, review có phiên riêng |
| Đã có lượt đang theo dõi | Chỉ tìm đúng delivery. Không chạy preflight để tạo lượt khác |
| Có ID ghim hoặc binding đúng workspace | Xác minh phiên, nếu đóng hoặc bận thì chờ |
| Chưa có binding nhưng có ứng viên | `WAITING_SESSION` để chọn một lần. Không đoán từ thời gian cập nhật |
| Auto không có ứng viên | Chạy nền. Nếu đã chọn panel thì chờ khi capability lỗi |
| Yêu cầu panel và chưa có ứng viên, hoặc yêu cầu panel mới | Lưu ý định trước khi mở VS Code một lần. Nếu mất kết nối, kiểm tra `session list` trước khi gắn |

### Workspace và Git repo

[Places](src/places.ts) giữ hai khái niệm tách nhau:

| | Git repo (`repo`) | Thư mục của phiên (`cwd`) |
| --- | --- | --- |
| Dùng cho | status, diff, commit, check, chạy nền, so sánh thay đổi | tìm phiên, gắn, giao việc, receipt, phục hồi, hủy |
| Nguồn | `project add --repo` | repo, hoặc `workspace` trong policy |

- `workspace` nằm trong JSON policy, không cần cột mới. Project cũ giữ nguyên digest nên Goal cũ vẫn dùng lại phiên.
- Chỉ nhận thư mục chứa repo hoặc nằm trong repo, sau khi giải junction và chữ hoa thường. Từ chối gốc ổ đĩa, thư mục người dùng, thư mục chồng lên Hub home. Là thư mục cha chưa đủ: người dùng phải khai báo.
- Phiên hợp lệ khi cwd đúng bằng repo hoặc đúng bằng workspace. Các thư mục khác trong workspace không được tính. Mỗi phiên chỉ thuộc một project, kể cả khi brief ghim ID.
- cwd được ghi vào delivery. Receipt, phục hồi và hủy dùng giá trị đó, không dùng cấu hình hiện tại. Delivery trước 0.7 không có trường này và được hiểu là repo.
- `write` và `protected` tính theo repo. Khi gửi cho hook, Hub đổi sang đường dẫn theo cwd của phiên. Ngoài repo, trong workspace, chỉ `folders` được sửa bằng công cụ file.
- Phiên Codex do Hub tạo luôn ở repo, vì Hub cấp quyền ghi cho nó. Phiên Codex người dùng mở ở workspace giữ quyền của chính nó. Hub không nâng quyền: phiên chỉ đọc thì chờ.
- Goal `worktree` không dùng workspace.

### Giao việc và phục hồi

- SQLite ghi `runs.state=RUNNING` cùng khóa UUID, lease, phiên, deadline, nonce và ngân sách trong transaction trước khi gửi. Một chỉ mục riêng ngăn hai run cùng giữ một phiên. Việc đang chờ được kiểm tra lại sau 4 đến 60 giây. Hết thời gian toàn Goal thì dừng, kể cả khi đang chờ phê duyệt trong panel. Khi daemon đổi chủ, chỉ đối chiếu lượt đã lưu. Sau crash lúc viết evidence, tệp đã có chỉ được chấp nhận nếu digest trùng.
- [Codex](src/codex-server.ts) tạo thread read-only, cấu hình rồi đóng server tạo trước khi mở URI. Quyền ghi headless được yêu cầu trên `turn/start`. `session new` trong project có `checkout` đặt profile `:workspace` sau khi tạo (đặt `sandboxPolicy` thì mất khi tiến trình khác mở phiên), `config.toml` không đổi. Panel cần thread cục bộ, nguồn VS Code, OpenAI, cùng ID và cwd. Đọc metadata đã lọc trong `state_5.sqlite` với quyền read-only. Chỉ so model và effort, quyền của phiên giữ như người dùng đặt. Không xác nhận được schema thì chờ. Hàng đợi trống là điều kiện gửi. `thread/resume` quyết định cách gửi: báo active writer nghĩa là một cửa sổ đang giữ phiên, khi đó Hub gửi qua hàng đợi của phiên (codex-cli từ 0.180), bản cũ hơn thì chờ. Resume thành công nghĩa là không ai giữ, khi đó Hub tự chạy lượt trong phiên (owner mode). Không có API xác nhận cửa sổ đang focus. Nếu effort không được lưu, adapter coi giá trị mặc định là medium như trên profile thử. Cần kiểm tra panel khi cấu hình mặc định thay đổi.
- Owner mode: resume không ghi đè quyền, sandbox hay model, giữ apps, plugins và hooks của người dùng. Lượt chạy dùng sandbox của phiên, riêng phiên chỉ đọc do Hub tạo thì nhận quyền theo vai trò. `approvalPolicy` là `never` trong lượt đó vì không ai trả lời được hộp hỏi. Phiên chỉ đọc do người dùng đặt và phiên `untrusted` thì chờ, kèm lý do. Hub lưu `approvalPolicy`, `approvalsReviewer`, permission profile hoặc sandbox, model, effort và service tier của phiên vào delivery, chạy `turn/start` với `clientUserMessageId` là key của lượt, rồi trả các giá trị đó về bằng `thread/settings/update`, vì override trên `turn/start` lưu lại cho các lượt sau. Phục hồi sau khi tiến trình mất cũng trả lại giá trị này. Lượt có trạng thái `interrupted` mà `completedAt` rỗng được coi là đã kết thúc. Lượt mất giữa chừng chuyển sang BLOCKED, không chạy lại. Trong codex-cli 0.179 không có cơ chế phía server tự chạy mục trong hàng đợi: chỉ client giữ phiên được gọi `thread/queue/start`, và webview chỉ gọi cho tin nhắn của chính nó (bằng chứng ở `evidence/codex-panel-0.179.json`, thử bằng `poc/native/codex-queue-probe.mjs`).
- Hàng đợi native: dùng khi một cửa sổ đang giữ phiên và codex-cli từ 0.180. Tiến trình giữ phiên tự chạy mục do client khác xếp vào (đo được sau vài giây, `evidence/codex-panel-0.180.json`). Gửi qua `thread/queue/add` một lần, khớp `clientUserMessageId` với `clientId` trong user message. Đọc các lượt gần nhất qua `thread/turns/list`, quay về `thread/read` khi thiếu capability. Đọc từ ngoài, lượt đang chạy trong cửa sổ cũng hiện `interrupted` với `completedAt` rỗng. Hub chỉ coi là xong khi có `completedAt`, hoặc khi không còn cửa sổ nào giữ phiên. Lượt khác xen vào khiến Hub dừng đối chiếu để người dùng kiểm tra. Khi key biến mất quá 15 giây, dừng thay vì gửi lại. Runner xóa mục chờ hết hạn sau 5 phút. Hàng đợi native không có TTL độc lập nếu toàn bộ Hub ngừng chạy. `turn/interrupt` từ ngoài không được writer của VS Code chấp nhận trong pilot. Khi đó cần Stop trong panel. Rollout nội bộ chỉ dùng cho số đo, giới hạn 40 MiB, thiếu dữ liệu ghi unknown.
- [Claude](bridge/hooks/register.js) kết hợp heartbeat của mod với `claude agents --json`, cùng ID, cwd và đúng một tiến trình interactive. Headless kiểm tra lại danh sách trước khi resume. [Mailbox](src/bridge.ts) dùng các thư mục chung trong Hub home. Kiểm tra đường dẫn thực, file thường, UUID, nonce trả về, TTL, claim bằng đổi tên và dấu đã kết thúc để ngăn replay. Dữ liệu tạm cũ được dọn khi giao việc Claude. Chỉ dùng với tài khoản hệ điều hành và plugin tin cậy. Cùng người dùng có thể sửa file nên nonce không phải chữ ký.
- Trước khi gọi `$.prompt.submit`, mod gọi lệnh tích hợp `/usage` trong chính panel, yêu cầu thông báo subscription và hai tỷ lệ dưới ngưỡng. Hai tỷ lệ được phép lệch nhẹ so với CLI vì có thể có phiên khác đang dùng. Không dựa vào receipt hoặc trạng thái phiên trước. CLI riêng yêu cầu credits tắt. Khác tài khoản có cùng hai tỷ lệ vẫn có thể qua đối chiếu. Không có ID billing chung xác thực giữa hai tiến trình. Xem [API Mods](https://code.claude.com/docs/en/plugins/mods/api) và [tài khoản VS Code](https://code.claude.com/docs/en/vs-code#check-account-and-usage).
- Claude giữ chế độ quyền, model và effort người dùng đã chọn trừ khi brief chỉ định. `PreToolUse` chỉ chặn điều provider không biết: sửa file trong repo ngoài `write` hoặc thuộc `protected`, sửa file của workspace ngoài `folders`, bước nghiên cứu sửa file, và web khi project đặt `web: false`. Lớp này chỉ có tác dụng thật từ 0.7: trước đó hook đọc sai tên trường của sự kiện nên không chặn gì. Nó không thấy lệnh Bash. Mod thu kết quả ở `turn.complete`. Quyền panel và MCP phụ thuộc môi trường native, không thể cô lập mọi hành động của shell. Kiểm chứng trên đĩa là điều kiện publish. Hủy chỉ nhắm tới turn đã nhận. Goal ở `STOPPING` cho tới khi lượt thật sự kết thúc. Shell nền do lượt đó tạo ra được dừng khi lượt kết thúc. `goal reconcile` yêu cầu ghi chú kiểm tra của người vận hành và hai snapshot cách nhau 3 giây. Đây là kiểm tra ổn định tạm thời. Hub không tự dọn cây dở.
- Panel giữ báo cáo tự nhiên với một dòng cuối `VMAX: done`, `VMAX: blocked` hoặc `VMAX: needs_user`. Thiếu marker chuyển sang hỏi người dùng. Reviewer headless độc lập. Chỉ bằng chứng của run được lưu cùng mã kiểm tra. Usage Claude panel theo lượt, tổng phiên không rõ để null.

### Checkout trực tiếp

Mặc định từ 0.6. Quyền `checkout` thuộc từng project. Thiếu quyền thì `goal submit` báo lỗi ngay, Hub không tự chuyển sang worktree.

- **Mốc bắt đầu.** Hub lấy HEAD làm base và ghi danh sách file đang khác base (`before`), gồm staged, unstaged và untracked, không gồm ignored và submodule. Thay đổi của việc là phần khác với danh sách đó. Hub chỉ đọc Git, không ghi index, ref hay stash.
- **Giữa các lượt.** File đổi khi không có lượt nào chạy là của người dùng và nhập vào mốc. File đổi trong lượt thực thi được tính cho việc đó. Git không cho biết ai đã sửa, nên sửa tay trong lúc agent chạy cũng bị tính vào.
- **Độc quyền.** Mỗi repo có một goal được ghi tại một thời điểm, trong cùng Hub home. Goal khác chờ ở `WAITING_SESSION` và tự chạy tiếp. Goal đã dừng không giữ chỗ. Không có khóa với trình soạn thảo hay agent chạy ngoài Hub.
- **Hoàn tất.** Check đạt trên đúng nội dung hiện tại thì `COMPLETED`, không commit. File của việc bị đổi trong lúc check thì kiểm tra lại một lần, vẫn đổi thì dừng và nêu tên file.
- **Commit khi được yêu cầu.** `git commit --only` với đúng danh sách file, chạy bằng cấu hình Git của người dùng. Mục đã stage giữ nguyên. Hook từ chối hoặc lỗi khác thì index trở về như cũ và goal nêu lỗi của Git.
- **Ngoài phạm vi.** Hub không hoàn tác file trong repo gốc vì có thể là của người dùng. Goal hỏi giữ lại hay không.
- **Tốc độ.** Repo 8.000 file: lần quét đầu khoảng 3 đến 5 giây, các lần sau khoảng 0,2 giây nhờ nhớ hash theo stat của file.

Goal chạy worktree vẫn dùng index riêng từ base, so lại từng blob rồi tạo ref bằng compare-and-swap. Goal worktree tạo trước 0.6 khi `amend` vẫn tiếp tục ở worktree của nó.

### Rà soát bảo mật hộp thư Claude

Ranh giới tin cậy là tài khoản Windows của người dùng. Ai ghi được vào `<home>\bridge` thì cũng sửa được mã Hub và cấu hình VS Code, nên hộp thư không cố chống kẻ đó. Nó chống nhầm phiên, gửi lặp, việc cũ và đường dẫn bị tráo.

| Rủi ro | Cách chặn | Còn lại |
| --- | --- | --- |
| Việc tới nhầm phiên hoặc nhầm repo | Mod so UUID phiên và thư mục gốc của chính nó với tin. Hub đối chiếu thêm với `claude agents --json` | Không có |
| Kết quả của lượt khác bị nhận nhầm | Khóa và nonce sinh riêng cho mỗi lượt, phải khớp trong biên nhận | Tiến trình cùng tài khoản đọc được nonce |
| Hai cửa sổ cùng nhận một việc | Nhận việc bằng đổi tên file, chỉ một bên thành công, rồi đọc lại và so nội dung | Không có |
| Gửi lặp sau crash | Từ chối khóa đã có trong `claimed` hoặc `out`. Kết thúc thì giữ dấu 24 giờ, dài hơn nhiều so với hạn 60 giây của tin | Không có |
| Việc cũ chạy khi mở máy lại | Tin hết hạn sau 60 giây, kiểm tra cả trước và sau khi nhận | Đồng hồ máy bị chỉnh lùi |
| Symlink, junction, hardlink | Kiểm tra loại file, đường dẫn thực và số liên kết ở cả hai phía. Hộp thư không được nằm trong repo | Khe hở rất ngắn giữa lúc kiểm tra và lúc đọc |
| Nội dung riêng tư nằm lại | Tin và biên nhận chi tiết được xóa khi kết thúc, file quá 24 giờ bị dọn | Tối đa 24 giờ nếu Hub ngừng giữa chừng |
| Nâng quyền qua hộp thư | Tin không mang quyền. Chế độ quyền là của phiên, do người dùng chọn | Phiên Full Access chạy việc của Hub với đúng quyền đó |
