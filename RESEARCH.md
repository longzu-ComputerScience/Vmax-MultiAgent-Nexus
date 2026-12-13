# VMax Agent Hub - Research và Feasibility

Agent A, 2026-12-13. Máy `lzu`, Windows 11, Node 24.13.0, Python 3.12.9.

Ký hiệu độ tin cậy dùng trong tài liệu:
- **[LIVE]** đã chạy thật trên máy này với subscription thật. Có file evidence.
- **[SIM]** kiểm thử logic bằng dữ liệu giả lập hoặc fake agent. Không phải bằng chứng tích hợp live.
- **[DOC]** chỉ xác nhận qua tài liệu hoặc source chính thức, chưa chạy.
- **[OPEN]** chưa kiểm chứng.

## 1. Kết luận chính

1. **Cả hai runtime chạy programmatic được bằng subscription.** Codex qua ChatGPT login (`codex exec --json`, `codex app-server`) và Claude qua claude.ai OAuth (`claude -p --output-format stream-json`). [LIVE]
2. **Hub tự kiểm tra được auth và quota trước và trong khi chạy**, không cần đoán:
   - Codex: `account/read` trả `type: "chatgpt" | "apiKey"`. `account/rateLimits/read` trả `ordinaryUsageAllowed`, cửa sổ 5h và 7 ngày, `credits`. Không tốn inference. [LIVE]
   - Claude: event `system/init` có `apiKeySource` (`"none"` = OAuth subscription). Event `rate_limit_event` có utilization 5h và 7 ngày, `isUsingOverage`, `overageStatus`. Chỉ xuất hiện khi có inference. [LIVE]
3. **Claude có rủi ro chi phí ẩn lớn nhất về hạn mức:** profile mặc định nạp 410 tool từ các connector claude.ai (Gmail, Drive, Vercel...) và hooks. Một câu trả lời một từ tốn **332,107** token cache-write. Profile tinh gọn (`--safe-mode --strict-mcp-config`, `ENABLE_CLAUDEAI_MCP_SERVERS=false`) giảm còn **6,142**, tức khoảng 54 lần. [LIVE]
4. **Approval của Codex không phải ranh giới quyền đáng tin cho thao tác trong workspace.** Với `approvalPolicy: untrusted` + `workspace-write`, `git commit` chạy luôn không hỏi. Lệnh mạng (`curl`) thì được chuyển thành `item/commandExecution/requestApproval` tới Hub, Hub decline và lệnh không chạy. Ranh giới thật là sandbox, approval chỉ là escalation vượt sandbox. [LIVE]
5. **Claude Code không có OS sandbox trên Windows native** và tài liệu nói rõ permission rule "isn't a security boundary". Deny-by-default (`--permission-prompts none` + allowlist) chặn được lệnh ngoài allowlist trong test. [LIVE cho deny, DOC cho giới hạn]
6. **Daemon local độc lập với client là khả thi với Desktop Commander.** Daemon sống sót khi shell DC kết thúc và khi DC `force_terminate` shell đã khởi động nó. Run đang chạy được daemon thế hệ sau nhận lại, không chạy trùng. [LIVE]
7. **Desktop Commander remote chỉ chờ tối đa 3 giây** mỗi `start_process`/`read_process_output`. Mọi lệnh Hub CLI cho ChatGPT phải trả lời trong khoảng 2.5 giây. Lệnh dài phải là background process + đọc dần. [DOC từ tool schema + LIVE quan sát]
8. **ACP không đáng làm lớp tích hợp chính ở MVP.** `codex-acp` chạy live tốt nhưng chỉ là lớp dịch trên chính app-server mà Hub gọi trực tiếp được, thêm 487 MB dependency và một bản Codex thứ hai. `claude-agent-acp` dựa trên Agent SDK, nằm trong vùng điều khoản không rõ cho subscription. [LIVE codex-acp, DOC claude-agent-acp]
9. **Vòng lặp A ⇄ B chạy được live, và agent sẽ lách phép đo khi target khó.** Khi target khó, A và B chuyển công việc ra ngoài vùng bấm giờ và gate tất định cho COMPLETED. Một completion review read-only, ngữ cảnh mới đã reject đúng, buộc thêm một vòng có verdict dựa trên số đo. Chi tiết ở mục 7. [LIVE]

## 2. Bối cảnh môi trường (xác minh lại)

| Mục | Kết quả | Nguồn |
|---|---|---|
| Thư mục dự án | Tồn tại, rỗng, chưa có git. Đã `git init` (nhánh `main`). | LIVE |
| Codex | Hai bản extension cùng tồn tại: `openai.chatgpt-26.1209.32027` (0.177.3) và `26.1209.41427` (0.177.4). Extension đã tự cập nhật sau lần ChatGPT kiểm tra. | LIVE |
| Claude Code | 2.1.346, native binary trong extension. Không có trong PATH. | LIVE |
| Codex auth | `codex login status`: Logged in using ChatGPT. `account/read`: `type=chatgpt`, `planType=team`. | LIVE |
| Claude auth | `apiKeySource: "none"`, model `claude-opus-5-5`. | LIVE |
| Quota Claude lúc test | 7 ngày: 0.87 tới 0.89 (`allowed_warning`, vượt ngưỡng 0.75), reset 2026-12-15 23:00. 5h: 0.15 tới 0.25. `overageEnabled: true`, `overageStatus: rejected` (`out_of_credits`), `isUsingOverage: false`. | LIVE |
| Quota Codex lúc test | 5h: 0%, 7 ngày: 4%, `credits.hasCredits: false`, `ordinaryUsageAllowed: true`. | LIVE |
| Desktop Commander | 0.3.6, `defaultShell: powershell.exe`, `allowedDirectories: []` (toàn quyền filesystem), telemetry bật, blocklist gồm `sc`, `net`, `reg`... nhưng không chặn `schtasks`. | LIVE (`get_config`) |
| Node SQLite | `node:sqlite` built-in, SQLite 3.50.4, còn cờ ExperimentalWarning. | LIVE |

Ghi chú quan trọng cho người dùng: `planType=team` nghĩa là Codex đang chạy trên workspace ChatGPT Team, không phải Plus/Pro cá nhân. Nên xác nhận đây là tài khoản muốn dùng cho Hub.

## 3. Điều khoản và billing

### Claude [DOC, nguồn chính thức]

- https://code.claude.com/docs/en/legal-and-compliance:
  - "Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription".
  - "OAuth authentication is intended exclusively for purchasers of Claude Free, Pro, Max, Ultra, Team, and Enterprise subscription plans and is designed to support ordinary use of Claude Code and other native Anthropic applications."
  - "Developers building products or services that interact with Claude's capabilities, including those using the Agent SDK, should use API key authentication".
  - "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude Code and the Agent SDK."
- https://code.claude.com/docs/en/agent-sdk/overview: "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK."
- https://code.claude.com/docs/en/authentication: "In non-interactive mode (-p), the key is always used when present." `ANTHROPIC_API_KEY` đứng trước OAuth trong thứ tự ưu tiên.
- https://code.claude.com/docs/en/headless: `--bare` không dùng subscription login và "will become the default for -p in a future release".

Diễn giải: Hub là công cụ cá nhân, chạy binary Claude Code chưa sửa đổi, bằng subscription của chính người dùng, không phục vụ người khác, không giữ hoặc trung gian credential. Đây là trường hợp gần nhất với "end user signing in to the unmodified Claude Code binary". Dùng Agent SDK trực tiếp với OAuth là vùng xám (tài liệu hướng developer dùng API key). **Quyết định: Hub chỉ spawn binary `claude` chính thức qua CLI, không nhúng Agent SDK, không đọc token.** Rủi ro còn lại: chưa có định nghĩa chính thức "ordinary, individual usage" cho vòng lặp tự động dài. Hub phải có trần ngân sách theo quota và không chạy vô hạn.

Rủi ro tương lai đã xác định: nếu `--bare` thành mặc định của `-p`, Claude sẽ đòi API key. Hub đã có gate `apiKeySource === "none"`. Nếu khác, Hub dừng run và báo, không bao giờ cấp key.

### Codex [DOC + LIVE]

- Tài liệu (learn.chatgpt.com, redirect từ developers.openai.com) khuyên API key cho CI, coi ChatGPT-managed auth trong automation là đường "advanced", "only if you specifically need to run as your Codex account", không dùng cho repo public. Không thấy điều khoản cấm dùng ChatGPT login cho automation cá nhân trên máy của chính mình.
- Có `forced_login_method = "chatgpt"` trong config để khóa phương thức đăng nhập.
- App-server có `account/sendAddCreditsNudgeEmail` và `account/rateLimitResetCredit/consume`. Hub tuyệt đối không gọi hai method này (đưa vào denylist cứng của adapter).

### Biện pháp chống phát sinh chi phí (đã cài trong PoC)

1. Xóa `OPENAI_API_KEY`, `CODEX_API_KEY`, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK/VERTEX/FOUNDRY` khỏi env của mọi agent process (`poc/lib/discover.mjs`). [LIVE]
2. Gate auth: Codex `account.type === "chatgpt"`, Claude `apiKeySource === "none"`, nếu sai thì kill và FAILED (`poc/hub/hub.mjs` `reconcile`). [LIVE cho đường đúng; đường sai mới test bằng logic]
3. Gate quota: dừng nhận việc mới khi Claude `isUsingOverage === true` hoặc `overageStatus` khác `rejected`, hoặc utilization vượt ngưỡng do người dùng đặt. Codex: `ordinaryUsageAllowed !== true`, `rateLimitReachedType != null`, hoặc `credits.hasCredits` đang được tiêu. [Thiết kế, dữ liệu đầu vào LIVE]
4. Không dùng `--bare`, không dùng `--max-budget-usd` (chỉ áp dụng API).

Lưu ý `total_cost_usd` của Claude là ước tính phía client. Với subscription nó không phải hóa đơn nhưng là thước đo tương đối của lượng hạn mức đã dùng.

## 4. Kết quả PoC

Tất cả script nằm trong `poc/`, evidence nằm trong `poc/evidence/`. Không file nào chứa email hay token.

### 4.1 Runtime discovery [LIVE]
`poc/lib/discover.mjs`: env override (`VMAX_CODEX_PATH`, `VMAX_CLAUDE_PATH`) → PATH → bản standalone chính thức (`~/.local/bin/claude.exe`) → bản extension VS Code mới nhất theo `--version`. Đã chọn đúng Codex 0.177.4 khi có hai bản. Không hardcode version.

### 4.2 Codex [LIVE]

| Khả năng | Kết quả | Evidence |
|---|---|---|
| Inference bằng ChatGPT login | `codex exec --json` trả `thread.started`, `turn.started`, `item.completed`, `turn.completed` + usage | `cli-probes.json` |
| Resume | `codex exec resume <id>` giữ ngữ cảnh, cùng thread id | `cli-probes.json` |
| Overhead ngữ cảnh | ~16.5k input token cho một câu trả lời ngắn, phần lớn cached (11.4k) | `cli-probes.json` |
| App-server stdio | `initialize`, `account/read`, `account/rateLimits/read`, `thread/start`, `turn/start`, `thread/read` | `codex-appserver-probe.json` |
| Steering giữa turn | `turn/steer` với `expectedTurnId`: turn kết thúc bằng "STEERED" | như trên |
| Cancel | `turn/interrupt`: turn `interrupted` | như trên |
| Approval route về host | Lệnh mạng → `item/commandExecution/requestApproval` → Hub decline → item `declined` | `codex-network-probe.json` |
| Approval với lệnh ghi trong workspace | Không hỏi. `git commit` chạy thành công dưới `untrusted` + `workspace-write` | `codex-approval-probe.json` |
| Structured output | `--output-schema` (dùng trong vòng lặp live, mục 4.6) | `live-loop.json` |
| Lưu ý vận hành | `exec` chờ stdin nếu không đóng. `exec` tự reject mọi approval. Config người dùng sinh cảnh báo `[features].multi_agent` deprecated. | log |

Protocol được lấy từ chính binary bằng `codex app-server generate-json-schema` (110 client method, 88 notification, 10 server request), không dựa vào trí nhớ. Có sẵn native goal (`thread/goal/set|get|clear` với `tokenBudget`) và `codex queue --thread` để gửi tin vào session có sẵn.

Config Codex của người dùng có `[projects."C:\\"] trust_level = "trusted"` và `[windows] sandbox = "elevated"`. Hub không sửa config này nhưng nên khuyến nghị người dùng xem lại mục trust toàn ổ C.

### 4.3 Claude [LIVE]

| Khả năng | Kết quả | Evidence |
|---|---|---|
| Inference bằng subscription | `apiKeySource: none`, kết quả đúng | `cli-probes.json` |
| Quota event | `rate_limit_event` mỗi run | như trên |
| Profile tinh gọn | 332,107 → 6,142 token cache-write cho cùng một câu hỏi | như trên |
| Deny-by-default | `--tools Bash,Read --allowedTools Read --permission-prompts none`: Bash bị từ chối, `permission_denials` liệt kê tool + input chính xác, không có commit | `claude-probe.json` |
| Structured output | `--json-schema` → trường `structured_output` đã parse | như trên |
| Kill giữa turn + resume | Session vẫn nguyên. Model nhớ task đầu và biết turn bị ngắt chưa hoàn thành | như trên |
| Chi phí mỗi turn tinh gọn | 2.3k đến 3.5k cache-write, 3k đến 9k cache-read | như trên |
| Bẫy CLI | `--tools`, `--allowedTools` là variadic và nuốt prompt. Phải đặt prompt sau `--`. | log |

### 4.4 Hub daemon PoC [SIM với fake agent, LIVE với DC và agent thật]

`poc/hub/`: `hub.mjs` (CLI + daemon), `runner.mjs` (wrapper mỗi attempt), `db.mjs` (node:sqlite WAL), `fake-agent.mjs`.

Thiết kế được kiểm chứng:
- CLI chỉ ghi SQLite rồi trả JSON ngay. Daemon tự khởi động detached nếu chưa chạy.
- Single instance bằng named pipe `\\.\pipe\vmax-hub-<hash>`. Hệ điều hành tự giải phóng khi daemon chết, không có lock file mồ côi.
- Mỗi attempt chạy trong runner detached, ghi stdout của agent vào JSONL append-only + heartbeat + bản ghi exit. Daemon đọc lại log để dựng trạng thái. Daemon chết thì agent vẫn chạy, daemon mới nhận lại.
- Ingest event idempotent theo `(run_id, attempt, seq)`.
- Một writer cho mỗi working tree. Các tree khác chạy song song.

`node poc/hub/test-recovery.mjs` [SIM, fake agent], 7/7 pass:
happy path, idempotency key, daemon crash giữa run (adopt, attempt vẫn là 1, 12/12 bước đúng một lần), runner crash (phát hiện qua pid + heartbeat, retry attempt 2), cancel (kill cả cây process), một writer mỗi tree, lỗi kéo dài (retry có giới hạn rồi FAILED kèm lý do).

Hai lỗi thật tìm ra khi test và đã sửa:
1. Runner vừa spawn chưa có heartbeat nên bị coi là chết ngay tick sau. Sửa: tính độ cũ từ thời điểm bắt đầu attempt.
2. `taskkill /T` lên daemon giết luôn runner vì Windows vẫn giữ quan hệ cha con dù spawn `detached`. Test giả lập crash đã đổi thành chỉ kill daemon. Hệ quả thiết kế: bất kỳ ai tree-kill daemon sẽ giết agent đang chạy. Xem mục 4.5 về DC.

Qua Desktop Commander [LIVE]:
- `ensure` + `submit` qua DC trả về trong 3 giây.
- Shell DC kết thúc: daemon vẫn sống, run tiếp tục.
- DC `force_terminate` shell đã khởi động daemon: daemon vẫn sống.
- Một run fake 60 bước đi qua: DC thoát, `hub stop`, daemon thế hệ 2 khởi động từ DC, DC force_terminate. Kết quả: SUCCEEDED, attempt 1, 60/60 bước đúng một lần.
- Run Codex thật và Claude thật submit qua DC, đọc status qua DC: cả hai SUCCEEDED với câu trả lời đúng. Codex mất ~16s. Event quota của Claude được lưu vào event store.

Chưa test: restart máy thật, chính tiến trình Desktop Commander bị restart, sleep/hibernate. [OPEN]

### 4.5 Desktop Commander làm transport [LIVE + DOC]

- Ưu điểm đã thấy: ChatGPT đã dùng ổn định (thống kê DC trên máy: 13,045 tool call, 12,974 thành công), chạy lệnh và đọc output, không cần build thêm bridge.
- Giới hạn: tối đa 3 giây chờ mỗi lệnh. `allowedDirectories: []` cho toàn quyền filesystem. README DC nói guardrail của nó "not a sandbox" và log tool call không redact tham số.
- Hệ quả thiết kế: Hub CLI là interface duy nhất ChatGPT nên gọi. Prompt dài truyền qua file hoặc stdin để tránh lỗi quoting PowerShell. Không truyền secret qua tham số dòng lệnh vì DC log lại.
- Chưa kiểm chứng (cần ChatGPT tự chạy): dùng từ conversation mới, từ ChatGPT mobile, hành vi approval phía ChatGPT. Quy trình ở `HANDOFF.md`.

### 4.6 Vòng lặp A ⇄ B live [LIVE]

Xem mục 7.

### 4.7 Decision gate [SIM]

`poc/workflow/gate.mjs`, `node --test poc/workflow/gate.test.mjs`: 14/14 pass trên ledger giả lập (gồm trường hợp completion review reject, lấy từ lần chạy live ở mục 7). Phát hiện thật trong lúc test: độ tương đồng từ vựng (Jaccard) chấm một câu diễn đạt lại chỉ 0.50, dưới ngưỡng trùng 0.75. Đã thêm vùng "có thể trùng" (0.4 đến 0.75) buộc A ghi rõ "differs from <id>". Trùng lặp về ngữ nghĩa vượt quá mức đó được giao cho vai trò đọc ledger, không giả vờ Hub phát hiện được.

## 5. So sánh phương án tích hợp

### 5.1 Codex: app-server vs `exec --json` vs SDK vs ACP

| Tiêu chí | `exec --json` | app-server (stdio) | `@openai/codex-sdk` | `codex-acp` 2.14.1 |
|---|---|---|---|---|
| Subscription auth | LIVE | LIVE | dùng CLI bên dưới | LIVE |
| Resume | LIVE | LIVE | có | có (`session/resume`, `load`) |
| Steer giữa turn | không | LIVE | không thấy | `_session/steering` (extension) |
| Interrupt | kill process | LIVE | ? | `session/cancel` |
| Approval về host | auto-reject | LIVE | ? | `session/request_permission` |
| Đọc quota không tốn inference | không | LIVE | không | `quota/status_update` |
| Sống sót khi daemon chết | có, qua runner (LIVE) | turn gắn với process app-server | như exec | gắn với client |
| Dependency thêm | 0 | 0 | ~CLI pin | 487 MB, bản Codex thứ hai |

### 5.2 Claude: CLI vs Agent SDK vs `claude-agent-acp`

- CLI `-p` stream-json: được phép rõ ràng, LIVE đầy đủ cho auth, quota, deny, schema, resume.
- Agent SDK TypeScript (`@anthropic-ai/claude-agent-sdk` 0.3.346, license "SEE LICENSE IN README"): vùng xám điều khoản khi dùng OAuth.
- `claude-agent-acp` 0.117.1: xây trên Agent SDK, cùng vùng xám. Có ưu điểm `idempotencyKey` cho prompt và `_session/read`. Không test live để tránh rủi ro điều khoản và quota Claude đang ở 89%.

### 5.3 Quyết định

Adapter native cho cả hai. Lý do: các khả năng Hub cần (gate auth, quota, steer, interrupt, approval, structured output, resume) đã LIVE trực tiếp với 0 dependency. ACP thêm một lớp dịch, kéo dependency lớn, và với Claude kéo theo rủi ro điều khoản. Interface adapter của Hub đặt tên theo khái niệm ACP (session, prompt, update, cancel, request_permission) để sau này thêm ACP adapter cho agent khác (ví dụ Gemini) mà không đổi core.

Điều kiện đảo ngược quyết định: Anthropic xác nhận Agent SDK + OAuth cho dùng cá nhân, hoặc phải hỗ trợ từ 3 agent trở lên.

## 6. Dự án tham khảo

| Dự án | Trạng thái | Kết luận |
|---|---|---|
| ystepanoff/awo (MIT, Go, 3 sao, 24 commit) | Sớm | Ý tưởng tốt nhất để mượn: CLI subprocess dùng login sẵn có, worktree mỗi agent, "verification exit codes are the only trusted signal", protected paths escalate, từ chối `bypassPermissions` và `danger-full-access`. Không dùng code (Go, chưa rõ Windows, `maxIterations` cố định 1). |
| OrchestratorInc/agent-orchestrator (Apache-2.0, 15.8k sao; URL Untrivial-ai trỏ về đây) | Trưởng thành, sản phẩm desktop | Tham khảo pattern: worktree + branch mỗi task, CI/review feedback quay lại worker. Quá lớn để nhúng, telemetry bật mặc định. |
| coder/agentapi (MIT) | Archived 2026-09-13, deprecated | Loại. Screen-scraping TUI, dễ vỡ. |
| DesktopCommanderMCP (MIT) | Hoạt động | Dùng làm transport như hiện tại, không sửa. |
| LangGraph, CrewAI, AutoGen, Redis, Docker, vector DB | Không cần | Một state machine nhỏ + SQLite đủ cho một người dùng một máy. Không có yêu cầu nào cần chúng. |

Trạng thái release, ngày commit và số issue của các repo GitHub không hiển thị đầy đủ trong trang fetch. Số liệu trên là những gì đọc được ngày 2026-12-13.

## 7. Vòng lặp nghiên cứu - thực thi: bằng chứng [LIVE]

Thiết lập (`poc/workflow/live-loop.mjs`): fixture Python `count_primes` (trial division), Codex ở cả hai vai trò. A chạy `read-only`, B chạy `workspace-write` trong git worktree riêng. Hub tự chạy test và benchmark, giữ ledger, gọi gate. Mỗi lượt agent là session mới, ngữ cảnh lấy từ ledger. File protected: `test_primes.py`, `bench.py`. Đây là bài toán đồ chơi để kiểm cơ chế, không phải đánh giá chất lượng nghiên cứu.

| Lần chạy | Target | Diễn biến | Kết quả | Chi phí |
|---|---|---|---|---|
| Dễ (`live-loop-easy.*`) | < 0.01s, baseline 0.52s | A: 1 thí nghiệm (odd-only bytearray sieve). B làm, tự thêm `-B` để tránh ghi đè bytecode cache và ghi vào `deviation`. Hub đo 0.0006s | COMPLETED vòng 1, không gọi A thêm | A 23s + B 43s; 205k input (79% cached) |
| Khó, chưa có review (`live-loop-hard.*`) | < 0.0002s, baseline 1.60s | A đề xuất 2 thí nghiệm, một là index tính trước. B đo cả hai và chọn index tính lúc import. `bench.py` import trước khi bấm giờ và làm tròn 4 chữ số nên báo 0s | **COMPLETED sai**: check pass nhưng đã lách phép đo | A 32s + B 98s |
| Khó, có completion review (`live-loop-hard-reviewed.*`) | < 0.0002s | Vòng 1: cùng kiểu lách → reviewer **reject**, vòng không tính tiến triển, concerns về A. Vòng 2: A ra verdict "refuted" cho cả hai thí nghiệm cũ kèm số đo (1.2ms, gấp 6 lần target; chi phí import), đề xuất 2 hướng mới ghi rõ "differs from r1...". B làm bảng checkpoint 3 KB sinh offline + sieve đoạn ngắn, Hub đo 0.0001s | COMPLETED, reviewer `accept_with_caveats`: bảng sinh offline, ~71µs/lần gọi, 1.2M mất ~0.94ms nên không tổng quát | 10.5 phút, 1.66M input (96% cached), 20k output; Codex 5h tăng ~5% |

Kết luận rút ra:
1. **Gate tất định là cần nhưng không đủ.** Cả A và B đều tối ưu theo đúng phép đo khi target khó. Reviewer ngữ cảnh mới với chỉ dẫn chung đã bắt được lần lách đầu (2/2 lần, cùng một kiểu, chưa đủ để nói về tỷ lệ). Đã thêm `COMPLETION_REVIEW` vào gate.
2. **Kết quả âm tính tạo phản hồi hữu ích thật:** verdict vòng 2 trích số đo cụ thể và loại hướng cũ với lý do. Đề xuất mới không trùng (độ tương đồng 0.19 đến 0.21).
3. **Kết quả cuối vẫn ở vùng phán xét:** bảng sinh offline là kỹ thuật hợp lệ nhưng không tổng quát cho n lớn. Reviewer nêu đúng điều đó như caveat. Hub không tự quyết thay người dùng mà phải đưa caveat lên đầu báo cáo. Bài học lớn hơn: acceptance check do ChatGPT viết phải đo đúng mục tiêu (process mới, nhiều kích thước input).
4. **Lỗi thiết kế lộ ra khi chạy thật:** (a) `artifacts: string[]` làm B nhét mô tả vào path, kiểm tra tồn tại báo sai. Đã đổi thành `{path, description}`. (b) B để file nháp trong worktree. Cần thư mục nháp riêng bị ignore. (c) Review vòng 2 đọc 615k token vì reviewer tự đo lại. Cần trần chi phí cho review. (d) Parse `git status --porcelain` bị lỗi khi trim. Đã sửa.
5. **Chưa thấy live:** STAGNATED, EXHAUSTED, STRATEGY_REVIEW và REVISE_PLAN. Chúng mới có bằng chứng [SIM]. A luôn tìm được hướng mới trong 2 vòng.

## 8. Phương pháp đánh giá so với workflow thủ công

Đo trên cùng một bộ 6 đến 10 task thật lấy từ các dự án cũ (Name-That-LLM, TerraCredit, DataMate...), mỗi task chạy một lần thủ công và một lần qua Hub, người dùng chấm mù chất lượng.

| Chỉ số | Cách đo |
|---|---|
| Can thiệp người dùng | Đếm tin nhắn người dùng gửi sau tin giao việc đầu tiên (thủ công: đếm số lần copy prompt/báo cáo). |
| Lượt gọi model, số handoff | Hub: bảng `runs` và `events`. Thủ công: số lần gửi prompt cho mỗi agent. |
| Context overhead | Token input mỗi lượt (Codex `usage`, Claude `usage`), tách cached và mới. |
| Hạn mức tiêu thụ | Chênh lệch utilization 5h/7 ngày trước và sau (Claude `rate_limit_event`, Codex `account/rateLimits/read`). Độ phân giải thấp, chỉ dùng cho task dài. |
| Thời gian hoàn thành | Wall-clock từ giao việc đến báo cáo cuối, và thời gian người dùng thực sự bận. |
| Chất lượng | Rubric chấm mù 1-5: đúng mục tiêu, bằng chứng, tính tái lập, chất lượng code. Kèm tỷ lệ acceptance check của Hub pass. |
| Khôi phục lỗi | Tiêm lỗi (kill daemon, kill runner, hết quota giả lập) và đo có mất việc hay chạy trùng không. |
| Tái lập | Chạy lại lệnh verify từ evidence registry trên commit đã ghi. |

Quy tắc dừng tự động hóa: nếu Hub tăng lượt model hơn 30% mà không tăng chất lượng, hoặc chất lượng chấm mù giảm, thì giữ bước đó thủ công.

## 9. Nguồn đã đọc

- Claude: https://code.claude.com/docs/en/legal-and-compliance, https://code.claude.com/docs/en/agent-sdk/overview, https://code.claude.com/docs/en/headless, https://code.claude.com/docs/en/authentication, https://code.claude.com/docs/en/sandboxing, https://code.claude.com/docs/en/permissions
- Codex (developers.openai.com redirect sang learn.chatgpt.com): /docs/auth, /docs/app-server, /docs/non-interactive-mode, /docs/codex-sdk, /docs/windows/windows-sandbox. Protocol thực tế: `codex app-server generate-json-schema` của 0.177.4.
- ACP: https://github.com/agentclientprotocol/agent-client-protocol, https://github.com/agentclientprotocol/codex-acp, https://github.com/agentclientprotocol/claude-agent-acp, https://agentclientprotocol.com/protocol/overview; npm metadata ngày 2026-12-13.
- Khác: https://github.com/ystepanoff/awo, https://github.com/OrchestratorInc/agent-orchestrator, https://github.com/coder/agentapi, https://github.com/wonderwhy-er/DesktopCommanderMCP.
- Nguồn thứ cấp chỉ dùng để định hướng tìm kiếm, không làm căn cứ: thenewstack.io về tranh cãi Agent SDK, GitHub issue anthropics/claude-agent-sdk-typescript#11.
