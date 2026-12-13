
# VMax Agent Hub, kiến trúc triển khai

Bản 0.1 cho Windows x64, Node 24.13, TypeScript ESM. Thiết kế ban đầu của A ở commit `250b1b3`. [Nghiên cứu và evidence PoC](RESEARCH.md) · [Handoff hiện tại](HANDOFF.md)

## 1. Luồng điều khiển

```text
ChatGPT -> Desktop Commander -> bin/vmax.mjs -> dist/cli.js
                                                 |
                                   SQLite WAL, goal + events
                                      |                   |
                        daemon (named pipe)        runner detached
                                      |                   |
                             leases, watchers     preflight, Codex exec
                                                          |
                                          gate, QuickJS, Git worktree
```

CLI ghi yêu cầu vào SQLite, đảm bảo daemon hoạt động và trả JSON. Named pipe theo đường dẫn home đã chuẩn hóa phân xử single-instance. Pipe chỉ trả PID để kiểm tra daemon. Hai slot chạy song song với một lease cho mỗi goal. Các giao dịch sửa state dùng `BEGIN IMMEDIATE`. Unique key cho lần gửi, cùng key với nội dung khác bị từ chối. [CLI](src/cli.ts) · [Store](src/store.ts) · [Daemon](src/daemon.ts)

`projects` lưu root và chính sách. `goals` lưu snapshot, revision, deadlines và lease. `events` là log tuần tự gồm các brief bất biến, preflight, quyết định và can thiệp. `runs` liên kết lượt inference, role, session, usage, evidence và SHA-256. `approvals` và `jobs` có vòng đời riêng. `meta` chứa snapshot quota gần nhất và trạng thái daemon. Vòng và ledger nằm trong snapshot có giới hạn cùng các file evidence từng lượt. Cách này tránh ghi lại toàn bộ transcript và môi trường tiến trình như PoC.

Runner giữ lease xuyên nhiều bước của một goal. Heartbeat 750 ms. Chỉ owner đúng revision được checkpoint. Daemon chết thì runner vẫn ghi kết quả, daemon kế tiếp nhận lại qua DB. Nếu mất runner trước dispatch, retry một lần. Nếu đã đánh dấu inference hoặc publish, trạng thái bất định chuyển BLOCKED. Người điều phối xem lịch sử trước khi resume inference hoặc kiểm tra nhánh và amend sau sự cố Git. Lỗi giữa các lần ghi có thể để lại worktree dở dang. Hub không tự lặp commit. PID cũ chỉ dùng để kiểm tra tồn tại. Khi pause/cancel/amend, runner nhận thay đổi qua heartbeat, ngắt child đang giữ và bỏ kết quả trễ. Khi runner bị kill cưỡng bức, tiến trình con có thể sống đến khi runtime tự thoát. [Runner](src/runner.ts)

`WAITING_EXTERNAL` sử dụng checkpoint theo (goal, revision, job id). Daemon kiểm tra với backoff 1 đến 60 giây và timeout. Trạng thái ngoài do một nguồn đáng tin báo `RUNNING`, `FAILED` hoặc `COMPLETE`. Hub chưa có adapter truy vấn trực tiếp Kaggle, chưa submit hoặc deploy. `WAITING_QUOTA` kiểm tra lại sau mốc reset, vẫn chịu deadline. Không gọi inference lúc chờ. Không cài startup task. Sau reboot cần một lệnh khởi động scheduler.

## 2. Quyền và billing

Quyền cứng của binary, giao của các giới hạn home, project và goal cùng phạm vi file cụ thể trong brief quyết định thao tác được phép. Các policy nhận schema strict, không nhận lệnh hay tùy chọn runtime. Mọi lượt gồm review, sửa lỗi, retry và resume đều đi qua cùng hàm `infer`. [Policy](src/policy.ts) · [Contracts](src/contracts.ts) · [Adapters](src/adapters.ts)

1. Chọn extension native theo phiên bản thư mục, xác nhận bằng `--version`. Không nhận executable tùy ý từ model, PATH hoặc biến override. Môi trường con được tạo từ allowlist hệ điều hành. Các biến API, endpoint tùy biến và cấu hình Node của shell cha bị loại.
2. App Server stdio trong thư mục riêng, chỉ gọi `initialize`, `account/read`, `account/rateLimits/read`. Kiểm tra ChatGPT và plan nhận diện được, bucket, ordinary usage, spend control, cả hai cửa sổ, giới hạn project, `hasCredits=false`, `unlimited=false`, balance rỗng theo schema hoặc đúng số 0. Dữ liệu thiếu, xung đột hoặc có credit đều chặn. Quota cao làm goal chờ. App Server không nhận request mua/nạp/tiêu reset credit từ Hub. [Auth](https://developers.openai.com/codex/auth) · [App Server](https://developers.openai.com/codex/app-server)
3. Sau preflight đạt, kiểm tra lại lease, quyền và thời gian. Chạy `codex exec --json` với `--ignore-user-config`, `--ephemeral`, forced ChatGPT login, provider OpenAI, sandbox Windows elevated read-only, web search tắt, không nâng quyền, tắt công cụ shell, app, plugin, hooks và điều khiển máy. Prompt qua stdin, JSON Schema sinh từ Zod, parse lại cục bộ. Chặn tool event ngoài dự kiến. Runtime không nhận worktree làm cwd. Preflight là snapshot, không có cơ chế khóa quota của các phiên khác hoặc giao dịch nguyên tử với hệ thống billing. Nếu provider báo giới hạn giữa lượt, Hub dừng và quay về gate. [Exec](https://developers.openai.com/codex/noninteractive) · [Config](https://developers.openai.com/codex/config-reference) · [Sandbox](https://developers.openai.com/codex/windows)
4. Claude chỉ có discovery, profile CLI tinh gọn và parser sự kiện phòng vệ. Preflight luôn chặn vì snapshot sau inference không xác nhận được billing trước lượt. Trên Windows quyền CLI cũng không đủ để cô lập mã. Khi policy cho phép Codex, có thể chuyển sang Codex trước khi truyền dữ liệu. Chưa chạy inference Claude trong MVP. Dùng runtime chính thức, không quản lý credential, không tích hợp Agent SDK hoặc ACP. [Điều khoản](https://code.claude.com/docs/en/legal-and-compliance) · [Xác thực](https://code.claude.com/docs/en/authentication) · [Headless](https://code.claude.com/docs/en/headless) · [Sandboxing](https://code.claude.com/docs/en/sandboxing) · [Quyền](https://code.claude.com/docs/en/permissions) · [SDK](https://code.claude.com/docs/en/agent-sdk/overview)

Tin cậy tài khoản Windows, Desktop Commander, runtime đã cài, Hub home, người cấp scope, Git metadata của repo đăng ký và publisher của checkpoint. Model, nội dung file, câu trả lời và nguồn nghiên cứu là dữ liệu chưa tin cậy. DC có quyền riêng ngoài Hub, có thể ghi log tham số. Hash giúp phát hiện thay đổi, không chống được người có toàn quyền ghi DB và sửa Hub. Chọn từng file nhỏ, không chứa credential. Bộ lọc secret theo mẫu có giới hạn. Chủ máy vẫn phải kiểm soát dữ liệu đưa vào. [Desktop Commander](https://github.com/wonderwhy-er/DesktopCommanderMCP)

## 3. Thay đổi và bằng chứng

PoC từng cho phép Git commit ngay trong sandbox mà không hiện approval. MVP dùng phiên read-only cho mọi role. B đề xuất nội dung thay thế qua schema. Hub giới hạn đường dẫn trước khi đưa phương án vào verifier. Agent không có thao tác ghi file trực tiếp, lệnh shell, Git hay HTTP tùy ý. Action hỗ trợ gồm yêu cầu làm rõ và phê duyệt commit nhánh goal. Approval chỉ dùng một lần, gắn revision. Các action bên ngoài khác bị từ chối.

`git worktree add --no-checkout` tạo nhánh độc lập từ HEAD lúc nộp. Hub đọc blob thường trong phạm vi qua Git, giữ các file ngoài phạm vi trong index và đánh dấu skip-worktree. Dữ liệu dirty, filter checkout và code khởi động của project không được nạp. Từ chối symlink, junction, hardlink, path escape, tệp bảo vệ. Trước khi công bố, kiểm tra HEAD, file snapshot, hash policy và evidence, tạo tree từ index riêng, cập nhật ref có so sánh SHA cũ. Thay đổi chỉ có mặt trên nhánh goal sau khi được chấp nhận. [Workspace](src/workspace.ts)

Nguồn web lấy từ URL HTTPS khớp chính xác policy và danh sách host công khai cố định. Chặn query, redirect và URL động do model gợi ý. Giới hạn 2 MB, 12.000 ký tự trích xuất mỗi nguồn, tối đa 4 nguồn. A nhận trích đoạn cùng file được cấp, phải dẫn đúng ref và trích nguyên văn. Hub kiểm tra quote và reviewer kiểm tra ý nghĩa. Sau 30 phút, nguồn hết hạn cho bước chạy tiếp. Research chỉ dùng dữ liệu đã cấp và chưa hỗ trợ tìm kiếm web mở.

`equals` và `contains` so văn bản. `function` chạy biểu thức JavaScript trong QuickJS/WASM, không có host function, import, file, network hoặc package của repo. Oracle nằm trong Hub, so sánh từng kết quả kiểu nguyên thủy. Mỗi input có context mới, đo cold gồm nạp biểu thức và lần gọi đầu, đo ba lần warm lấy giá trị lớn nhất. Giới hạn heap 16 MiB, stack 512 KiB và deadline 1,5 giây cho một check. Đây là số đo của QuickJS trên máy chạy, chịu nhiễu và không tương đương runtime triển khai. Chưa đo RSS hoặc hỗ trợ mã native, Python, suite test tùy biến. [Verifier](src/verify.ts) · [QuickJS](https://github.com/justjake/quickjs-emscripten)

## 4. Điều phối và tiêu chí dừng

`research` chỉ gọi A và reviewer. `execute` bắt đầu bằng B. `research_execute` và `iterate` bắt đầu bằng A, có thể kết thúc sớm khi baseline đạt và reviewer chấp nhận. Nếu cần tiếp tục, research_execute chuyển sang iterate. Mọi bước dùng phiên mới và digest ledger. Mỗi lần amend tạo revision với worktree riêng, bỏ phiên và dữ liệu suy luận cũ. Resume kiểm tra source, policy, evidence và worktree trước khi xử lý tiếp. [Workflow](src/workflow.ts) · [Gate](src/gate.ts)

- Một batch tối đa bốn phương án độc lập, mỗi phương án có metric chính và decision rule. Lỗi nghiêm trọng chặn cả batch. Gợi ý gom việc rẻ là warning. So sánh Jaccard chỉ phát hiện trùng từ vựng. Mức từ 0,4 cần giải thích khác biệt, từ 0,75 cần chỉ rõ lần tái lập, trích dẫn và lý do. So cùng batch và ledger. A đưa verdict cho kết quả batch trước.
- Hub xác minh từng ứng viên. Giữ phương án đạt hoặc cải thiện mà không làm xấu điều kiện khác. Phân biệt maximize, minimize và boolean. Số tự báo cáo không được tính. Phản chứng mới có số đo liên quan vẫn là thông tin. Với timing, hạn chế tính dao động nhỏ là tiến bộ. Hash nội dung, phiên bản brief, nguồn, policy và SHA gốc gắn với kết quả. Khi đổi phương án nền, gắn nhãn stale cho thử nghiệm cũ.
- Sau hai vòng không tiến triển, A xem lại chiến lược một lần. Tiếp tục đình trệ, hai plan không hợp lệ hoặc hai review từ chối sẽ STAGNATED. Execute có tối đa hai lần tự sửa theo brief. Trần mặc định 12 inference và 6 vòng, chừa lượt cho review. Lần cuối đã được cấp có thể đạt. Khi không còn ngân sách cho bước bắt buộc tiếp theo, kết thúc EXHAUSTED.
- Review độc lập cho research, thí nghiệm, thay đổi nhiều file, kiểm tra hàm, contains và mọi goal phức tạp. Có thể bỏ review với execute routine một file kiểm tra bằng equals. Reviewer thấy bản gốc, phương án, brief và kết quả đo. Trần 90 giây, 65.000 ký tự prompt và hai lần dispatch. Verdict, intent, concerns, evidence và verificationId phải nhất quán. Chỉ accept hoặc accept_with_caveats kèm intent đúng mới qua. Cơ chế này vẫn có thể bỏ sót sai lệch ngoài bộ case.
- Evidence lưu ở `runs/<attempt>/evidence.json`. Digest tính từ JSON đã parse và serialize lại. `goal verify` đối chiếu registry, kiểm tra snapshot đã publish và đo lại. Với research, lệnh xác nhận bản nguồn lưu trữ. Kết quả đo lại không ghi đè lịch sử.
