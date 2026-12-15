# VMax Agent Hub, kiến trúc điều phối mỏng

**Automate handoffs, save tokens, preserve agent capabilities.**

Thiết kế đích 0.2 của Agent A, 2026-12-16. Mã trong `src/` vẫn là MVP 0.1, mô tả chi tiết của bản đó nằm ở commit `5ca99e9`. Số liệu và nguồn ở [RESEARCH.md](RESEARCH.md) mục 10, việc cần làm ở [HANDOFF.md](HANDOFF.md).

Mọi thay đổi phải trả lời được câu hỏi: **thay đổi này có thực sự giúp tự động hóa bàn giao hoặc giảm token mà vẫn duy trì năng lực và chất lượng làm việc của agent không?**

## 1. Các quyết định chính

| # | Quyết định | Căn cứ |
| --- | --- | --- |
| 1 | Một goal mặc định là **một session native** vừa nghiên cứu vừa triển khai. Chỉ tách A/B khi có lý do ở mục 4 | Cùng đạt 6/6 tiêu chí ẩn, một session dùng ít hơn 56% token quy đổi so với quy trình A, B, A thủ công (n=3) |
| 2 | Agent đọc, sửa, chạy lệnh trực tiếp trong worktree với sandbox `workspace-write`. Hub thôi nhúng và thôi nhận lại nội dung file | MVP hết 180 giây với file 36 nghìn ký tự (2/2 lần), bản native xong trong 25 đến 27 giây |
| 3 | Giữ bộ công cụ mặc định của Codex, chỉ tắt connector và hook | Đổi công cụ ở đầu prompt làm mất cache dùng chung. Bản cắt gọn có ít token hơn nhưng lượt nguội tốn gấp 5 lần |
| 4 | Sửa lỗi và yêu cầu bổ sung thì resume session, chỉ gửi phần chênh lệch | Yêu cầu bổ sung: giảm 33% so với phiên mới (n=3). Sửa theo lỗi kiểm tra: prompt 220 ký tự |
| 5 | Nghiệm thu bằng lệnh của project, Hub tự chạy trong `codex sandbox`, không tốn token | pytest và pipeline ML chạy được, mạng, home và metadata Git bị chặn |
| 6 | Mở khóa Claude với cổng kiểm tra trước inference | `/usage` trả `extra_usage.is_enabled=false` từ server, 0 token, khoảng 2 giây |
| 7 | Tối ưu token **quy đổi**, không tối ưu tổng input thô | 1,42 triệu input, 99,4% cached, chỉ làm cửa sổ 5 giờ tăng 1 điểm |

## 2. Ranh giới

```text
ChatGPT: hiểu yêu cầu, chọn cách chạy, trình bày kết quả, xin quyết định
   |  Desktop Commander, lệnh CLI ngắn
Hub: định tuyến | ngữ cảnh và bàn giao | session | vòng đời và ngân sách
   |  worktree riêng, brief ngắn, resume hoặc session mới
Codex, Claude Code: nghiên cứu, suy luận, viết code, chạy test, debug, tìm web, skill
```

Hub không có router bằng LLM, bộ nhớ hội thoại riêng, hệ công cụ riêng, vector DB, knowledge graph hay bước tóm tắt bằng LLM. Chưa có số liệu nào cho thấy chúng cần thiết: agent tự tìm đúng file trong worktree, và báo cáo cuối của chính nó đã là bản bàn giao.

Hub giữ bốn việc mà runtime không tự làm thay được: sống qua lúc ChatGPT ngắt kết nối, chặn chi phí ngoài gói, xác nhận kết quả độc lập với lời agent, và nối các lượt chạy thành một goal.

## 3. Đánh giá thành phần hiện có

| Thành phần MVP | Kết luận | Lý do |
| --- | --- | --- |
| Daemon, lease, heartbeat, khôi phục runner (`daemon.ts`, `runner.ts`) | **Giữ** | Là lý do tồn tại của Hub. 50/50 bài offline chạy lại đạt ngày 2026-12-16 |
| SQLite, idempotency, events, approvals, jobs (`store.ts`) | **Giữ**, sửa bảng `runs` | Bền và gọn. `session UNIQUE` chặn mọi lần resume |
| CLI qua Desktop Commander (`cli.ts`) | **Giữ** | Payload nhỏ: guide 1,7 KB, report 1,5 KB, status 0,2 KB |
| Cổng auth và quota Codex (`quota`, `preflight`) | **Giữ** | Không tốn inference, chặn đúng khi thiếu dữ liệu |
| `cleanEnv` | **Giữ**, thêm PATH | Chặn API key là cần thiết. PATH chỉ có System32 khiến agent không gọi được git, python, node |
| Worktree và nhánh riêng, Hub là bên commit (`workspace.ts`) | **Giữ** | Không đụng cây làm việc của người dùng. Hook Git vẫn tắt |
| skip-worktree, chỉ đưa file được liệt kê | **Bỏ** | Agent thiếu ngữ cảnh, test của project không chạy được. File chưa track, như `.env`, vốn không có trong worktree |
| Cờ `locked`, `project_doc_max_bytes=0`, tắt web, read-only | **Thay bằng sandbox native** | Mất AGENTS.md của project, shell, test, tìm kiếm và cả cache |
| `--ephemeral` | **Bỏ** với lượt của goal | Không resume được. Giữ cho lượt review một lần |
| Effort cố định `low` | **Thay** | Là tham số theo việc, mặc định theo runtime |
| Nội dung file trong prompt và trong output có cấu trúc | **Bỏ** | Chi phí tăng theo cỡ file nhân số lượt, output tính gấp 5 input |
| Schema A, B, citation nguyên văn, verdict bắt buộc | **Đơn giản hóa** | Văn bản thường trong trường `blockers` làm hỏng 3/3 goal ở route mặc định |
| Verifier QuickJS và `equals`, `contains` (`verify.ts`) | **Tùy chọn** | Rẻ và đủ cho hàm thuần hoặc text. Không còn là điều kiện bắt buộc |
| `fetchSources`, danh sách 8 tên miền | **Bỏ khỏi đường chính** | Cắt 12.000 ký tự làm goal nghiên cứu đạt 0/5, web search native đạt 5/5 |
| So trùng từ vựng, `assessRound`, `REVISE_PLAN` (`gate.ts`) | **Bỏ khỏi đường chính** | Chi phí vòng lặp tăng, chưa có bằng chứng live là có ích |
| Trạng thái kết thúc phân biệt, trần ngân sách, dừng khi không tiến triển | **Giữ** | Chống chạy vô hạn và chống báo thành công giả |
| Completion review | **Giữ theo rủi ro** | Từng bắt được lời giải lách benchmark (RESEARCH mục 7). Không chạy mặc định |
| Khóa Claude | **Bỏ**, thay bằng cổng mới | Mục 6 |
| Theo dõi job ngoài qua checkpoint | **Giữ** | 0 inference trong lúc chờ |
| PoC cũ trong `poc/` | **Lưu trữ** | Chỉ là evidence. `poc/thin/` là mã tham chiếu của thiết kế này |

Phần an toàn thật sự cần: cổng billing, sandbox, worktree riêng, Hub tự kiểm tra, trần ngân sách, idempotency, approval cho hành động ra ngoài. Phần tạm của MVP: cấm công cụ, truyền file qua JSON, verifier riêng làm đường duy nhất.

## 4. Định tuyến và session

ChatGPT chọn cách chạy khi viết brief, Hub chỉ kiểm tra và thực thi. Brief tối thiểu gồm mục tiêu và điều kiện nghiệm thu. Các trường `runtime`, `model`, `effort`, `session`, `steps`, `review` là tùy chọn.

**Mặc định: một bước.** Tách thành nhiều bước khi:

- cần phản biện độc lập, ví dụ tối ưu hiệu năng, ML, bảo mật, tức là chỗ số đo có thể bị lách. Bước review luôn dùng session mới và chỉ đọc.
- muốn runtime hoặc model khác cho từng bước.
- phần nghiên cứu rộng, phần lớn ngữ cảnh không còn cần khi viết code.
- có thể làm song song trên các worktree riêng.
- bước sau cần người dùng quyết định trước.

| Tình huống | Session |
| --- | --- |
| Kiểm tra của Hub thất bại, yêu cầu bổ sung cùng goal, chuyển từ nghiên cứu sang làm | Resume, chỉ gửi phần mới |
| Goal khác, đổi runtime, nền Git đã đổi nhiều | Mới, kèm brief và tham chiếu |
| Review | Mới, chỉ đọc |
| Người dùng cho phép dùng session có sẵn của project | `codex exec fork <id>` để không sửa session gốc |
| Hai lần resume liên tiếp vẫn hỏng cùng một kiểm tra | Mới, kèm danh sách đã thử và kết quả Hub đo |

Session dài không tự động rẻ hơn. Mỗi request gửi lại toàn bộ ngữ cảnh với giá 1/20 nếu cache còn ấm, còn phiên mới trả khoảng 10 nghìn token input chưa cache để đọc lại dự án nhỏ. Ước lượng điểm hòa vốn: resume có lợi khi `ngữ cảnh × số request × 0,05` nhỏ hơn chi phí đọc lại. Cache còn nguyên sau 8 đến 15 phút nghỉ, lâu hơn chưa đo. Khi cache nguội, resume một session 30 nghìn token đắt hơn phiên mới. Vì vậy nếu session nghỉ lâu hoặc đã vượt khoảng 60 nghìn token ngữ cảnh, Hub nên mở phiên mới. Hai ngưỡng này là giá trị khởi đầu suy ra từ phép tính, để trong cấu hình và chỉnh theo số đo thật. Compaction giao cho runtime.

**Vòng lặp tự động.** Chạy, Hub kiểm tra, nếu đạt thì commit nhánh goal. Nếu chưa đạt thì resume kèm kết quả kiểm tra. Hai lượt liên tiếp không cải thiện chỉ số nào thì mở một session mới để đổi hướng. Vẫn không cải thiện thì `STAGNATED`. Hết lượt, thời gian hoặc ngưỡng quota thì `EXHAUSTED`. Agent tự báo `needs_user` hoặc `blocked` bằng một trường trạng thái riêng, phần diễn giải là văn bản tự do và không bao giờ được dùng để ra quyết định.

## 5. Ngữ cảnh và bàn giao

Lưu đủ, truyền vừa đủ, truy xuất thêm khi cần. Không thêm hệ thống dữ liệu mới.

| Mức | Hub lưu bền | Chỉ tham chiếu | Agent tự đọc khi cần | Hết hiệu lực khi |
| --- | --- | --- | --- | --- |
| Project | repo, policy, lệnh kiểm tra, thư mục công cụ | AGENTS.md, CLAUDE.md, README, skill | mã nguồn, lịch sử Git | người dùng đổi đăng ký |
| Goal | brief, quyết định của người dùng, các lần thử kèm số Hub đo, danh sách session | commit nền, nhánh kết quả, đường dẫn artifact | diff, log kiểm tra | commit nền, hash dữ liệu hoặc brief đổi |
| Run | session id, kiểu (mới, resume, fork), usage của lượt, commit, báo cáo cuối, kết quả kiểm tra | rollout của runtime | không cần | đã là lịch sử, không sửa |

Tri thức bền về project thuộc về tài liệu của chính repo và đi qua commit bình thường, để cả phiên làm tay cũng dùng được. Mỗi số đo lưu kèm commit và hash dữ liệu. Nếu không khớp nền hiện tại thì ghi là cũ, không đưa vào prompt như sự thật.

**Nội dung bàn giao giữa hai session**, khi thật sự cần: từng phát hiện với `file:dòng` và bằng chứng, hành vi bắt buộc sau khi sửa, điều không được đổi, câu hỏi còn mở. Không chép mã nguồn, không chép transcript. Dưới khoảng 6.000 ký tự thì gửi nguyên văn, dài hơn thì ghi file trong thư mục run và gửi đường dẫn. Hub không cắt hay tóm tắt lại. Trong pilot, bản bàn giao ngắn chỉ bớt khoảng 300 token so với bản thủ công. Phần tiết kiệm lớn đến từ việc bỏ lượt đọc lại dự án và lượt A xác nhận.

**Điều kiện nghiệm thu phải đi kèm mọi brief**, đúng lệnh và đúng định dạng Hub sẽ chạy. Một lượt pilot native trượt chỉ vì brief không nói file được nạp dưới dạng `( <nội dung> )`.

## 6. Runtime và ranh giới tin cậy

### Codex

`codex exec --ignore-user-config --json -s workspace-write`, tắt `apps`, `plugins`, `remote_control`, `hooks`, `service_tier="default"`, `approval_policy="never"`, sandbox Windows `elevated`. Mã tham chiếu: profile `thin` trong [poc/thin/codex.mjs](poc/thin/codex.mjs).

- `--ignore-user-config` vẫn nạp AGENTS.md cá nhân, AGENTS.md của repo và skill. Pilot thấy agent tự dùng `vmax-workflow`.
- `service_tier` phải ghim `default`. Config cá nhân đang để `priority`, theo bảng giá tốn gấp đôi với model hiện tại.
- Không tắt `web_search`, `image_generation` hay `shell_tool` để tiết kiệm: các công cụ này nằm trong phần prompt dùng chung.
- `exec` là đủ. App-server chỉ cần khi muốn chen chỉ dẫn giữa lượt, để sau.

| Trong sandbox trên máy này | Quan sát |
| --- | --- |
| Ghi trong worktree | được |
| Ghi home, ghi metadata Git của worktree, mở kết nối mạng | bị chặn |
| Ghi `%TEMP%` | được, nên Hub home không được đặt trong TEMP |
| **Đọc file của người dùng, gồm file đăng nhập Codex và Claude** | **không bị chặn** |

Dòng cuối là rủi ro còn lại, giống khi dùng Codex bằng tay. Giảm thiểu bằng cách giữ mạng của shell luôn tắt, để web search ở chế độ mặc định có cache, và kiểm tra báo cáo, diff bằng bộ lọc secret hiện có trước khi lưu hoặc commit. **Không dùng luật `deny` trên Windows**: Codex ghi nó thành ACL lâu dài trên thư mục thật, và phiên Codex khác không có luật đó sẽ gỡ đi.

### Claude

Cổng trước mỗi lượt, dùng đúng profile sắp chạy: `apiKeySource` là `none`, `/usage` có `extra_usage.is_enabled` đúng bằng `false`, có đủ cửa sổ phiên và tuần, dưới ngưỡng. Thiếu trường nào thì chặn. Trong lúc chạy, dừng ngay nếu `isUsingOverage` là `true` hoặc nguồn xác thực đổi. Không dùng Fable, vì tài liệu nói `-p` có thể tính credit mà không hỏi. Mã và test: [poc/thin/claude.mjs](poc/thin/claude.mjs), [claude-gate.test.mjs](poc/thin/claude-gate.test.mjs).

Profile: `--strict-mcp-config` và tắt connector claude.ai. Giữ CLAUDE.md, skill, plugin. Profile cực gọn không đáng: khi cache ấm, mọi profile chỉ đọc lại 21 đến 31 nghìn token với giá cached. MCP mà task cần thì truyền qua `--mcp-config`.

Windows native không có OS sandbox cho Claude, và luật quyền không phải ranh giới bảo mật. Vì vậy Claude chạy **không có Bash**: đọc, tìm, sửa file, skill, web. Luật cho phép phải giới hạn theo thư mục, dạng `Read(./**)`, `Edit(./**)`: với `Read` không giới hạn, pilot đọc được file ngoài worktree. Với luật giới hạn thì bị từ chối. Ghi ra ngoài worktree và ghi vào `.git` cũng bị từ chối. Hub chạy kiểm tra trong `codex sandbox` rồi resume Claude với lỗi. Cách này hợp với nghiên cứu, review, sửa code vừa phải. Việc cần debug bằng cách chạy nhiều lệnh nên giao cho Codex.

### Kiểm tra của Hub

Lệnh lấy từ đăng ký project hoặc brief do ChatGPT viết, không lấy từ agent. Mã do agent viết luôn chạy trong `codex sandbox -P :workspace`. Nếu sandbox không khởi động được thì `BLOCKED`, không chạy ngoài sandbox. Cần truyền đường dẫn tuyệt đối tới executable. Trước khi chạy, so khớp file được bảo vệ, như test và dữ liệu, với commit nền. Sau khi đạt, Hub commit đúng diff đã kiểm tra.

## 7. Đo lường

Chỉ số chính: `input chưa cache + 0,05 × input cached + 5 × output`, theo bảng giá công bố của `gpt-6.2-sol`. Hệ số để trong cấu hình theo model. Luôn ghi kèm số thô, số lượt, thời gian, kết quả kiểm tra và quota trước, sau.

`codex exec resume` và `fork` báo usage **cộng dồn của cả session**. Hub phải trừ tổng trước đó, nếu không sẽ đếm trùng. Lượt hỏng giữa chừng hiện không có usage, cần ghi `unknown` thay vì 0.

Token phía ChatGPT không đo được. Hub chỉ kiểm soát được số lần gọi và cỡ payload, nên không được công bố mức tiết kiệm cho toàn bộ workflow.

## 8. Chưa có căn cứ để làm

Dashboard, chatbot, cloud, RAG, knowledge graph, tóm tắt bằng LLM, router bằng LLM, native goal của Codex, ACP. Chỉ xem lại khi có số đo cho thấy thiết kế trên thiếu chúng.
