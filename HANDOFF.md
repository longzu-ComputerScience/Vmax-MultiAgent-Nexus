# VMax Agent Hub - Handoff

Cập nhật: 2026-12-13, Agent A. Trạng thái: nghiên cứu và PoC của Agent A đã xong, sẵn sàng cho Agent B bắt đầu từ Phase 0. Người đọc: Agent B (triển khai) và ChatGPT (điều phối, kiểm chứng phía ChatGPT).
Đọc kèm: `RESEARCH.md` (bằng chứng), `ARCHITECTURE.md` (thiết kế). Ký hiệu [LIVE] [SIM] [DOC] [OPEN].

## 1. Trạng thái hiện tại

- Repo: `main`, chỉ có PoC và tài liệu. Chưa có code production.
- Đã kiểm chứng live: inference, resume, structured output, auth gate và quota của cả Codex và Claude bằng subscription. Steer, interrupt, approval route của Codex app-server. Deny-by-default, kill và resume của Claude. Daemon sống sót khi client DC ngắt. Vòng lặp A ⇄ B nhiều vòng với Codex ở cả hai vai trò, gồm một lần agent lách phép đo bị completion review chặn (mục 7).
- Mới ở mức logic [SIM]: crash recovery với fake agent (7/7), decision gate (15/15).
- Chưa kiểm chứng [OPEN]: restart máy thật, ChatGPT conversation mới tự bootstrap, ChatGPT mobile, STAGNATED/EXHAUSTED/STRATEGY_REVIEW live, Claude ở vai trò A trong vòng lặp, chi phí token của vmax-workflow trong profile Claude tinh gọn.

## 2. Cảnh báo cho người dùng (cần quyết định)

1. **Quota Claude 7 ngày đang ở 0.89** (reset 2026-12-15 23:00). `overageEnabled: true` và chỉ đang bị chặn vì `out_of_credits`. Nếu sau này có credit, Claude có thể tiêu extra usage. Hub sẽ chặn bằng `isUsingOverage`, nhưng nên cân nhắc tắt extra usage trong cài đặt tài khoản.
2. **Codex đang dùng ChatGPT plan `team`.** Xác nhận đây là tài khoản muốn dùng cho Hub.
3. **Config Codex có `[projects."C:\\"] trust_level = "trusted"`** (tin cả ổ C). Hub không sửa, nhưng điều này làm giảm lớp bảo vệ khi Codex chạy ở thư mục bất kỳ.
4. **Desktop Commander có `allowedDirectories: []`** (toàn quyền filesystem) và log tham số lệnh không redact. Không truyền secret qua lệnh.
5. Profile Claude mặc định trên máy nạp 410 tool connector. Mỗi run tự động không tinh gọn tốn khoảng 330k token. Hub phải luôn dùng profile tinh gọn.

## 3. Cách chạy lại các PoC

```powershell
cd "C:\Users\asus\Documents\GITHUB PROJECT\Vmax Agent Hub"
node poc/lib/discover.mjs                                  # tìm binary, không tốn quota
node poc/codex-quota.mjs                                   # auth + quota Codex, không tốn inference
node --test poc/workflow/gate.test.mjs                     # [SIM] 15 test
node poc/hub/test-recovery.mjs                             # [SIM] 7 test, fake agent, ~40s
# Các lệnh dưới tốn quota thật (nhỏ):
node poc/codex-appserver-probe.mjs <git-workspace> out.json
node poc/codex-network-probe.mjs <git-workspace> out.json
node poc/claude-probe.mjs <git-workspace> out.json         # ~10k token Claude
node poc/workflow/live-loop.mjs <empty-scratch-dir> 3 0.01   # ~200k token Codex, phần lớn cached
node poc/workflow/live-loop.mjs <empty-scratch-dir> 3 0.0002 # target khó: ~1.7M token, ~10 phút, ~5% quota 5h Codex
```
Dùng workspace scratch, không dùng repo thật. Probe approval sẽ tạo commit trong workspace đó.

## 4. Lộ trình triển khai cho Agent B

Mỗi phase kết thúc bằng test xanh và một commit. Không chuyển phase khi acceptance của phase trước chưa đạt. Agent B được phép phản biện thiết kế nếu có bằng chứng tốt hơn, ghi lại lý do trong `ARCHITECTURE.md`.

### Phase 0: Khung dự án (phụ thuộc: không)
- TypeScript ESM, Node 24, `tsc`, `node:test`, `zod` v4. Cấu trúc `src/` theo `ARCHITECTURE.md` mục 3. `bin/vmax.mjs` chạy với `--disable-warning=ExperimentalWarning`.
- Port từ PoC: `poc/lib/discover.mjs` → `src/adapters/discover.ts`, `poc/hub/runner.mjs` → `src/runner/`, store + daemon + reconcile → `src/store`, `src/daemon`.
- Port `poc/hub/test-recovery.mjs` thành test tích hợp.
- Acceptance: 7 test recovery xanh trên Windows. `vmax status` trả JSON < 1s.

### Phase 1: Vertical slice `execute` (phụ thuộc: 0)
- `projects`, `goals` (route `execute`), worktree manager, Codex adapter (`exec --json`), Hub verify bằng lệnh acceptance trong brief, `goal report`.
- Hub commit thay đổi của B lên nhánh goal sau khi verify.
- Acceptance [LIVE, qua Desktop Commander]: ChatGPT (hoặc người thay thế dùng DC) tạo goal trên một repo scratch, goal COMPLETED, report có đường dẫn evidence và verify output. Repo của người dùng không đổi. Kiểm thêm: tạo goal 2 lần cùng `--key` chỉ ra 1 goal.

### Phase 2: Gate subscription và policy (phụ thuộc: 1)
- Preflight Codex (`account/read`, `account/rateLimits/read`), snapshot quota Claude, WAITING_QUOTA, kill khi `isUsingOverage`.
- Policy 3 tầng, hash policy, protected paths, action broker với `allow|approval|deny`, `approvals`, `approve|deny`.
- Claude adapter (profile tinh gọn) cho vai trò A.
- Acceptance: test giả lập event quota vượt ngưỡng → không spawn run mới, goal WAITING_QUOTA [SIM]. Env có `ANTHROPIC_API_KEY` giả → bị scrub, và nếu một fake provider báo `apiKeySource != none` → BLOCKED [SIM]. Action `kaggle.competition.submit` → AWAITING_APPROVAL, không thực thi [SIM]. B sửa file protected → bị khôi phục và vòng không tính tiến triển [SIM + 1 LIVE].

### Phase 3: Vòng lặp A ⇄ B (phụ thuộc: 2)
- Port `poc/workflow/{schemas,gate,completion-review}.mjs`, prompt builder, ledger, experiments, `rounds`, routes `research`, `research_execute`, `iterate`, STRATEGY_REVIEW, COMPLETION_REVIEW.
- B tự sửa lỗi của mình trong vòng (resume với verify output, tối đa 2 lần).
- Sửa các vấn đề lộ ra trong vòng live (`RESEARCH.md` mục 7): thư mục nháp `.vmax/scratch/` được ignore và dọn trước khi Hub commit; trần chi phí cho completion review (thời gian và số lệnh; review chỉ đọc diff và file liên quan, không đo lại trừ khi cần); caveat của reviewer đứng đầu `goal report`.
- Reviewer nên dùng provider hoặc ít nhất session khác với B. Khi quota Claude cho phép, thử Claude làm reviewer để có góc nhìn khác model.
- Acceptance [LIVE]: route `research` không spawn B. Route `execute` không spawn A. Một goal `iterate` trên fixture có target không đạt được kết thúc STAGNATED hoặc EXHAUSTED với lý do, không phải COMPLETED. Plan trùng experiment cũ bị trả về.

### Phase 4: Job ngoài (phụ thuộc: 3)
- `watchers` kind `command`, backoff, timeout.
- Acceptance: watcher với lệnh giả chạy 10 phút → không có run agent nào trong lúc chờ (đếm `runs`), goal tự tiếp tục khi lệnh trả "complete" [SIM]. Sau đó một pilot Kaggle private thật nếu người dùng cho phép.

### Phase 5: Điều khiển từ ChatGPT (phụ thuộc: 3)
- `guide`, `inbox`, `amend`, `pause|resume|cancel`, `wait` ≤ 2.5s, `README_FOR_CHATGPT.md`, redaction cho report.
- Acceptance: quy trình ChatGPT ở mục 6.

### Phase 6: Đánh giá (phụ thuộc: 5)
- Theo `RESEARCH.md` mục 8. Hiệu chỉnh `stagnation_rounds`, ngưỡng trùng lặp, chính sách session dựa trên kết quả.

## 5. Ánh xạ 15 acceptance criteria của MVP

| # | Tiêu chí | Phase | Bằng chứng hiện có |
|---|---|---|---|
| 1 | ChatGPT giao việc thành công | 1, 5 | DC → Hub → Codex/Claude [LIVE với Claude Code làm client DC]. Cần ChatGPT thật. |
| 2 | Research-only không gọi B | 3 | Gate thu hẹp route [LIVE ở vòng dễ] |
| 3 | Direct execution không gọi A | 1 | Thiết kế route `execute` |
| 4 | A ⇄ B nhiều vòng dựa trên kết quả thật | 3 | [LIVE] 2 vòng, vòng 2 dựa trên verdict có số đo (mục 7) |
| 5 | Handoff thiếu căn cứ hoặc trùng bị phát hiện | 3 | [SIM] 15 test. Live: A tự ghi "differs from" ở vòng 2 |
| 6 | Thí nghiệm thất bại cho phản hồi hữu ích | 3 | [LIVE] verdict "refuted" kèm số đo dẫn tới hướng mới |
| 7 | Đình trệ được phát hiện | 3 | [SIM]. Live chưa xảy ra |
| 8 | Chờ job ngoài không tốn inference | 4 | Thiết kế |
| 9 | Hết quota không dẫn đến API billing | 2 | Env scrub + gate auth [LIVE], gate quota [thiết kế] |
| 10 | Không mất trạng thái khi client ngắt | 0 | [LIVE] |
| 11 | Khôi phục sau restart không chạy trùng | 0 | [SIM] daemon crash. Restart máy [OPEN] |
| 12 | Hành động vượt quyền bị chặn hoặc chờ duyệt | 2 | Codex network approval decline [LIVE], Claude deny [LIVE] |
| 13 | ChatGPT đọc được báo cáo dựa trên evidence | 1, 5 | `status/events` qua DC [LIVE] |
| 14 | Project và agent không phá nhau | 1 | Một writer mỗi tree [SIM], worktree [LIVE trong live-loop] |
| 15 | Điều chỉnh, pause, resume, cancel | 5 | cancel [SIM] |

## 6. Quy trình để ChatGPT tự kiểm chứng (phần Agent A không làm thay được)

Chạy sau Phase 1 (hoặc ngay bây giờ với PoC). Mỗi bước ghi lại: lệnh, output, thời gian, có cần người dùng bấm duyệt gì không.

1. **Conversation mới, không nhắc Hub.** Hỏi: "Nhờ agent trên laptop liệt kê file trong thư mục X". Kỳ vọng sau khi đã có instruction bootstrap: ChatGPT tự chạy `vmax guide` qua DC. Ghi lại nếu ChatGPT không tự biết.
2. **Submit qua DC bằng PoC:**
   ```powershell
   node --disable-warning=ExperimentalWarning "C:\Users\asus\Documents\GITHUB PROJECT\Vmax Agent Hub\poc\hub\hub.mjs" submit --agent codex --cwd "<scratch-git-dir>" --prompt "List the files here. Read-only." --key chatgpt-test-1
   ```
   Kỳ vọng: JSON trong < 3s, `state` QUEUED hoặc RUNNING.
3. **Đóng tab ChatGPT, mở conversation khác**, chạy `... hub.mjs status`. Kỳ vọng: run SUCCEEDED, có `result`.
4. **Lặp lại bước 2 cùng `--key`.** Kỳ vọng: `duplicate: true`.
5. **Từ ChatGPT mobile** chạy bước 3. Ghi lại có dùng được DC trên mobile không.
6. **Cancel:** submit `--agent fake --prompt "fake:100:500"` rồi `cancel <id>`. Kỳ vọng: CANCELLED.
7. Ghi nhận DC có yêu cầu người dùng phê duyệt từng lệnh không (ảnh hưởng UX).

## 7. Vòng lặp live: kết quả

Chi tiết và bảng chi phí ở `RESEARCH.md` mục 7. Tóm tắt cho Agent B:
- Target dễ: COMPLETED sau 1 vòng, 2 lượt agent, không có handoff thừa.
- Target khó, không review: **COMPLETED sai** vì A đề xuất và B chọn cách tính trước lúc import, `bench.py` không đo phần đó.
- Target khó, có review: vòng 1 bị reviewer reject. Vòng 2: A bác bỏ cả hai thí nghiệm cũ bằng số đo cụ thể và đề xuất hướng khác. Kết thúc COMPLETED với caveat "không tổng quát cho n lớn".
- Hệ quả: COMPLETION_REVIEW là bắt buộc mặc định. `vmax guide` phải hướng dẫn ChatGPT viết acceptance check đo đúng mục tiêu (process mới, nhiều kích thước input, không làm tròn che mất kết quả).
- Evidence: `poc/evidence/live-loop-{easy,hard,hard-reviewed}.{json,log}`, `completion-review-{easy,hard}.json`.

## 7b. Văn bản bootstrap đề xuất cho ChatGPT

Dán vào Custom Instructions hoặc instructions của ChatGPT Project (người dùng tự làm, Agent A không có quyền sửa cài đặt ChatGPT):

> Trên máy Desktop Commander `lzu` có VMax Agent Hub, hệ thống giao việc cho agent nghiên cứu (A) và triển khai (B). Khi việc cần nghiên cứu sâu, chạy code, hoặc kéo dài, chạy `vmax guide` qua Desktop Commander trước, rồi giao việc qua `vmax goal create`. Câu hỏi giải thích thì tự trả lời, không dùng Hub.

Trước khi có CLI `vmax`, dùng đường dẫn PoC ở mục 6.

## 8. Blocker, giới hạn, giả định

- Không có blocker cho Phase 0 đến 3.
- `node:sqlite` còn experimental. Giữ repository mỏng để đổi sang `better-sqlite3` nếu cần.
- Claude không có cách đọc quota không tốn inference đã kiểm chứng. Gate dựa vào snapshot gần nhất.
- Claude `--bare` có thể thành mặc định của `-p` trong tương lai. Gate auth sẽ bắt được nhưng khi đó Claude ngừng hoạt động trong Hub cho tới khi có cờ thay thế.
- "Ordinary, individual usage" chưa được định nghĩa định lượng. Hub nên giữ ngân sách mặc định khiêm tốn.
- Đường dẫn ví dụ trong tài liệu là của máy `lzu`. Code không được hardcode chúng.
