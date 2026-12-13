# VMax Agent Hub - Kiến trúc MVP

Trạng thái: đề xuất của Agent A sau nghiên cứu và PoC (2026-12-13). Căn cứ chi tiết và mức độ kiểm chứng ở `RESEARCH.md`. Ký hiệu [LIVE] [SIM] [DOC] [OPEN] giống `RESEARCH.md`.

## 1. Hình dạng hệ thống

```
ChatGPT (giao diện duy nhất của người dùng)
   │  Desktop Commander remote: start_process / read_process_output (chờ tối đa 3s mỗi lệnh)
   ▼
vmax CLI (Node, mỗi lệnh trả 1 JSON trong < 2.5s, không bao giờ chờ agent)
   │  ghi/đọc
   ▼
SQLite (WAL) ◄──── vmax daemon (1 instance/máy, named pipe, vòng lặp 500ms)
                      │  spawn detached
                      ▼
                   runner (1 process/attempt) ──► agent CLI: codex exec --json | claude -p stream-json
                      │  JSONL log + heartbeat + exit record (nguồn sự thật để khôi phục)
                      ▼
                   ~/.vmax-hub/runs/<run>/attempt-N.jsonl
```

Nguyên tắc:
1. **Hub giữ thẩm quyền.** Trạng thái, policy, acceptance check và quyết định dừng nằm trong Hub. Agent chỉ đề xuất và báo cáo.
2. **Không có gì phụ thuộc kết nối ChatGPT.** CLI chỉ ghi ý định vào DB. Daemon làm mọi việc còn lại. [LIVE]
3. **Khôi phục từ artifact bền vững**, không từ bộ nhớ process. Cùng một hàm `reconcile` dùng cho vận hành bình thường và sau crash. [SIM + LIVE]
4. **Không tốn inference khi chờ.** Chờ job ngoài, chờ quota reset, chờ phê duyệt đều là trạng thái DB + poll tất định.
5. **Tối giản:** một package Node/TypeScript, không framework agent, không Redis/Docker/vector DB.

## 2. Tech stack

| Thành phần | Chọn | Lý do | Phương án dự phòng |
|---|---|---|---|
| Ngôn ngữ | TypeScript trên Node 24, build bằng `tsc`, ESM | Node có sẵn trên máy, khớp DC. PoC đã chạy bằng Node. | |
| DB | `node:sqlite` (SQLite 3.50.4) qua một module repository mỏng | Không cần build native trên Windows. Đã LIVE. | `better-sqlite3` nếu API `node:sqlite` đổi (đang experimental) |
| Validation | `zod` v4 cho config, policy, output agent. Xuất JSON Schema cho `--output-schema` / `--json-schema` | Một nguồn schema cho cả hai provider | |
| Test | `node:test` | Không thêm dependency | |
| IPC | Named pipe cho single-instance + ping. Dữ liệu đi qua SQLite | OS giải phóng pipe khi crash. Đã LIVE | |

Không dùng: Agent SDK của Claude (rủi ro điều khoản với OAuth), ACP adapter ở MVP (xem `RESEARCH.md` 5.3), LangGraph/CrewAI/AutoGen, Redis, Docker, RAG, vector DB.

## 3. Module

```
src/
  cli/            lệnh vmax, output JSON, `guide`
  store/          schema SQLite, migration, repository
  daemon/         single instance, tick loop, scheduler, reconcile
  runner/         wrapper detached (port nguyên poc/hub/runner.mjs)
  adapters/       discovery, env scrub, codex, claude, fake
  workflow/       goal state machine, gate, prompt builder, schemas
  policy/         policy 3 tầng, action broker, approval
  workspace/      git worktree, dirty-state guard, protected paths, diff
  watchers/       poll job ngoài (Kaggle...), không dùng LLM
  quota/          snapshot và gate subscription
```

Mỗi thư mục là một module nhỏ với interface rõ ràng. Không tách thành service riêng.

## 4. Adapter

```ts
type Provider = 'codex' | 'claude' | 'fake';

interface RunSpec {
  provider: Provider;
  role: 'A' | 'B';
  cwd: string;                       // luôn là worktree của goal với writer
  prompt: string;                    // truyền qua stdin (codex) hoặc sau `--` (claude)
  resumeSessionId?: string;
  sandbox: 'read-only' | 'workspace-write';   // Codex; Claude ánh xạ sang tools/permissions
  tools?: string[];                  // Claude: danh sách tool được nạp
  allowedTools?: string[];           // Claude: được phép không hỏi; mọi thứ khác bị từ chối
  outputSchema?: object;             // JSON Schema strict
  extraReadDirs?: string[];          // ví dụ thư mục skill vmax-workflow
}

type NormalizedEvent =
  | { type: 'session'; sessionId: string; authOk: boolean; authSource: string }
  | { type: 'message'; text: string }
  | { type: 'tool'; name: string; status: string; command?: string }
  | { type: 'permission_denied'; tool: string; input: unknown }
  | { type: 'quota'; provider: Provider; snapshot: QuotaSnapshot }
  | { type: 'turn_done'; ok: boolean; text?: string; structured?: unknown; usage?: Usage }
  | { type: 'warning'; text: string };

interface AgentAdapter {
  discover(): { path: string; version: string; source: string } | null;
  buildProcess(spec: RunSpec): { cmd: string; args: string[]; env: NodeJS.ProcessEnv; stdin?: string };
  parseLine(line: string): NormalizedEvent | null;
  preflight(): Promise<{ authOk: boolean; quota?: QuotaSnapshot; reason?: string }>; // không tốn inference nếu provider cho phép
}
```

### Codex
- Run: `codex exec --json --skip-git-repo-check -s <sandbox> -C <cwd> [--output-schema f] -` với prompt trên stdin. Resume: `codex exec resume --json <id> -`. [LIVE]
- Preflight: app-server ngắn hạn, `account/read` (phải `chatgpt`) + `account/rateLimits/read`. [LIVE, `poc/codex-quota.mjs`]
- Denylist cứng trong adapter: `account/sendAddCreditsNudgeEmail`, `account/rateLimitResetCredit/consume`, `account/login/*`, `account/logout`, cờ `--dangerously-*`, `danger-full-access`, `--approve-for-me`.
- Giai đoạn sau (khi cần steer giữa turn): runner chạy app-server và nhận lệnh steer qua file inbox. `turn/steer` và `turn/interrupt` đã LIVE. Không làm ở MVP vì chỉ cần dừng/tiếp giữa các turn.

### Claude
- Run: `claude -p --safe-mode --strict-mcp-config --permission-prompts none --output-format stream-json --verbose --tools <T> --allowedTools <A> [--json-schema s] [--resume id] -- <prompt>` với `ENABLE_CLAUDEAI_MCP_SERVERS=false`. [LIVE]
- Không bao giờ `--bare` (tắt OAuth) và không bao giờ `--dangerously-skip-permissions`.
- `--safe-mode` tắt cả skill nên vmax-workflow phải được đưa vào có chủ đích: thêm `--add-dir <skill dir>` và một dòng trong prompt yêu cầu đọc `SKILL.md`. [OPEN: đo chi phí token]
- Preflight: không có cách đọc quota không tốn inference đã kiểm chứng. Dùng snapshot `rate_limit_event` gần nhất (lưu từ mọi run) + tuổi của snapshot. [LIVE cho dữ liệu]

### Env và auth (cả hai)
`subscriptionEnv()` xóa biến billing. Gate `session.authOk` ở event đầu tiên. Nếu sai: kill, run FAILED với lý do `auth gate`, goal BLOCKED. [LIVE]

## 5. Data model (SQLite)

```sql
projects(id, name, repo_path UNIQUE, policy_json, created_at)
goals(id, project_id, idem_key UNIQUE, title, brief_json, route, state, state_reason,
      role_a_provider, role_b_provider, worktree_path, branch, base_commit,
      budget_json, used_json, policy_hash, created_at, updated_at)
goal_log(goal_id, seq, ts, actor, kind, data_json, PRIMARY KEY(goal_id, seq))   -- append-only: quyết định, sửa mục tiêu, phê duyệt
rounds(id, goal_id, n, kind, plan_json, plan_review_json, report_json, report_review_json,
       verify_json, assess_json, decision_json, started_at, ended_at)
runs(id, goal_id, round_id, role, provider, cwd, opts_json, state, attempt, max_attempts,
     session_id, runner_pid, log_path, cancel_requested, result, error, usage_json, created_at, updated_at)
events(run_id, attempt, seq, ts, type, data_json, PRIMARY KEY(run_id, attempt, seq))
experiments(id, goal_id, round_id, hypothesis, change, metric, decision_rule, status,
            metrics_json, verdict, verdict_reason, fingerprint, commit, valid_until_commit)
artifacts(id, goal_id, round_id, path, sha256, kind, created_at)
approvals(id, goal_id, action_json, reason, state, requested_at, decided_at, decided_by)
watchers(id, goal_id, kind, spec_json, state, next_poll_at, interval_s, last_result_json)
quota_snapshots(provider, ts, data_json)
```

`brief_json` bất biến sau khi tạo (mục tiêu gốc, constraints, acceptance, quyền). Mọi chỉnh sửa của người dùng là một bản ghi `goal_log` loại `amend` và tạo phiên bản brief mới, không ghi đè.

## 6. Goal: route và state machine

### Route
ChatGPT chọn route khi tạo goal, người dùng không phải chọn:

| Route | Luồng | Dùng khi |
|---|---|---|
| `research` | A → báo cáo | Nghiên cứu độc lập |
| `execute` | B → Hub verify → báo cáo | Việc đã rõ |
| `research_execute` | A → B → verify → A kết luận | Nghiên cứu rồi triển khai |
| `iterate` | (A → B → verify)* đến khi dừng | Thực nghiệm dài hạn |

Câu hỏi giải thích không tạo goal. Hub được tự **thu hẹp** route (A kết luận không cần B thì không gọi B, đã LIVE ở vòng 1). Hub chỉ **mở rộng** route (thêm B vào goal `research`) khi brief cho phép `allow_escalation: true`, nếu không thì chuyển AWAITING_APPROVAL.

### Trạng thái

```
QUEUED → PLANNING(A) → EXECUTING(B) → VERIFYING(Hub) → DECIDING ── check pass ──► COMPLETION_REVIEW ──► COMPLETED
                ▲                                        │                               │ reject
                └──────── CONTINUE / REVISE_PLAN / STRATEGY_REVIEW ◄─────────────────────┘

Chờ (không tốn inference): WAITING_EXTERNAL, WAITING_QUOTA, AWAITING_APPROVAL, PAUSED
Kết thúc: COMPLETED, STAGNATED, EXHAUSTED, BLOCKED, CANCELLED, FAILED
```

| Trạng thái | Ý nghĩa | Ai đặt | Tiếp tục được? |
|---|---|---|---|
| COMPLETED | Acceptance check **của Hub** pass | Hub verify | không |
| STAGNATED | Không còn hướng có cơ sở, hoặc không tiến triển sau strategy review, hoặc plan bị gate từ chối 2 lần | gate | có, khi người dùng thêm chỉ dẫn |
| EXHAUSTED | Hết ngân sách vòng, thời gian hoặc quota theo ngưỡng | gate | có, khi người dùng cấp thêm |
| BLOCKED | Lỗi không tự xử lý được: auth sai, tool hỏng, thiếu dữ liệu | Hub | có, sau khi gỡ |
| AWAITING_APPROVAL | Hành động vượt quyền, hoặc A cần quyết định người dùng | policy / A | có, sau approve/deny |
| WAITING_QUOTA | Quota chạm ngưỡng nhưng policy cho chờ reset | quota gate | tự tiếp tục lúc `resetsAt` |
| WAITING_EXTERNAL | Đợi job ngoài | watcher | tự tiếp tục khi watcher xong |
| CANCELLED / PAUSED | Người dùng | CLI | PAUSED: có |
| FAILED | Lỗi hệ thống Hub | Hub | có (retry) |

Thứ tự đánh giá trong `decide()` (đã cài và test [SIM], 14 test): cancel → verify pass (→ COMPLETION_REVIEW → COMPLETED hoặc quay lại) → blocker → approval → budget/quota → ý kiến của A → plan bị gate từ chối → stagnation. Sự thật cứng đi trước, ý kiến agent đi sau. A nói "complete" mà Hub verify chưa pass thì quay lại A kèm output verify.

## 7. Chất lượng và vòng lặp tự chủ

### 7.1 Hợp đồng handoff (`poc/workflow/schemas.mjs`)
- **researchPlan (A):** decision, rationale, uncertainty, evidence_used[ref, claim], batch[id, hypothesis, change, metric, decision_rule, est_cost, info_value], b_autonomy, verdicts cho kết quả vòng trước.
- **executionReport (B):** mỗi experiment: status, what_was_done, commands_run, metrics, artifacts, deviation. Thêm observations, blockers.

Schema chỉ chứng minh hình dạng. Chất lượng được đánh giá ở ba lớp:

| Lớp | Cơ chế | Chi phí |
|---|---|---|
| Tất định (Hub) | Trường bắt buộc có nội dung, decision_rule tồn tại, trùng lặp so với ledger, artifact tồn tại và hash, file protected không bị sửa, **Hub tự chạy acceptance check** | 0 inference |
| Phản biện chéo (vai trò sẵn có) | B được phép lệch khỏi plan kèm lý do (`deviation`). A phải ra verdict cho từng experiment so với decision_rule đã đăng ký trước | 0 lượt thêm, nằm trong lượt sẵn có |
| Completion review | **Một** lượt read-only, ngữ cảnh mới, chỉ thấy brief + diff + output verify, chạy khi acceptance check pass, trước khi COMPLETED. Verdict `accept` / `accept_with_caveats` / `reject` | 1 lượt mỗi goal (đo được: ~30s, 78k đến 99k input token Codex, phần lớn cached) |
| Người dùng | Chỉ ở điểm quyết định: phê duyệt, STAGNATED, EXHAUSTED, kết quả cuối | |

Không có judge ở mỗi vòng. Có một completion review ở cuối. Quyết định này thay đổi trong lúc nghiên cứu vì bằng chứng live: ở vòng lặp target khó, A đề xuất và B chọn cách tính trước toàn bộ lúc import. `bench.py` import trước khi bấm giờ nên báo 0s, test pass, file protected không bị đụng, gate tất định cho COMPLETED. Reviewer ngữ cảnh mới với chỉ dẫn chung (không viết riêng cho lỗi này) đã `reject` đúng lý do, và `accept_with_caveats` lời giải trung thực ở vòng dễ (n=2, mới là kiểm tra hợp lý, chưa phải benchmark). Reject lần một: quay lại A kèm concerns, vòng đó không tính tiến triển. Reject lần hai: AWAITING_APPROVAL để người dùng quyết. Goal có thể tắt review (`completionReview: false`) cho việc tầm thường.

Bài học thiết kế quan trọng hơn: acceptance check do ChatGPT viết phải đo đúng mục tiêu thật (ví dụ đo trong process mới, gồm cả import). `vmax guide` phải nhắc điều này. Reviewer là lưới an toàn, không thay cho check tốt.

### 7.2 Handoff có ý nghĩa
- A gửi **một batch** mỗi vòng. Gate gợi ý gom batch khi 3 vòng liên tiếp chỉ có 1 thí nghiệm rẻ (gợi ý, không chặn, để giữ thí nghiệm nhỏ giá trị cao).
- `b_autonomy` cho B quyền quyết chi tiết triển khai mà không hỏi lại A. Vòng live dễ: B tự thêm `-B` cho python để tránh ghi đè bytecode cache và ghi rõ trong `deviation`. [LIVE]
- B sửa lỗi của chính mình trong cùng run (resume session của B với output verify) tối đa N lần trước khi trả về A. Không tính là một vòng A.

### 7.3 Tiến triển
Một vòng **có tiến triển** khi (a) chỉ số acceptance do Hub đo được cải thiện, hoặc (b) có ít nhất một experiment mới (không trùng) hoàn thành với số đo, kể cả khi giả thuyết bị bác bỏ. Số dòng code, số message, số paper không được tính. Báo cáo của B mà gate không tin (thiếu số đo, sửa file protected) thì vòng đó không được tính tiến triển.

### 7.4 Trùng lặp
Fingerprint = hypothesis + change. Jaccard ≥ 0.75: trùng, bị loại khỏi batch. Khoảng 0.4 đến 0.75: trả về A yêu cầu ghi "differs from <id>". Giới hạn đã đo: một câu diễn đạt lại chỉ đạt 0.50 [SIM], nên trùng lặp về nghĩa phụ thuộc vào việc A đọc ledger. Ledger đưa cho A gồm mọi experiment cũ kèm verdict để A thấy cái đã thất bại và vì sao.

Experiment hết hiệu lực khi commit nền của nó không còn là tổ tiên của commit hiện tại hoặc file liên quan đã đổi (`valid_until_commit`). Kết quả hết hiệu lực vẫn nằm trong ledger nhưng gắn nhãn `stale`.

### 7.5 Dừng thích nghi
- Ngân sách cứng chỉ là lưới an toàn: `max_rounds`, `max_wall_minutes`, ngưỡng quota. Hết thì **EXHAUSTED, không bao giờ COMPLETED**.
- Đình trệ: `stagnation_rounds` (mặc định 2) vòng liên tiếp không tiến triển → một lượt STRATEGY_REVIEW: A nhận ledger và yêu cầu xem lại giả định, đổi hướng hoặc `stop_no_viable_direction`. Sau review vẫn không tiến triển → STAGNATED.
- Plan bị gate từ chối: cho sửa một lần, lần hai → STAGNATED.
- Mặc định 2 là điểm xuất phát, chưa được tối ưu. Cách hiệu chỉnh nằm ở mục đánh giá của `HANDOFF.md`.

### 7.6 Ngữ cảnh và session
- Mỗi lượt agent nhận: brief (bất biến), ledger digest, decision log gần nhất, đường dẫn file. Không chuyển transcript.
- A: session mới mỗi vòng, ngữ cảnh lấy từ ledger. Lý do: tránh mang theo giả định đã bị bác bỏ. Vòng live: A dùng 57k input, phần lớn cached. B: resume trong cùng vòng để tự sửa lỗi, session mới ở vòng sau.
- Giữ session cũ khi người dùng sửa mục tiêu là sai: amend → session mới cho cả hai vai trò.

## 8. Policy, quyền và bảo mật

### 8.1 Ba tầng, chỉ được thu hẹp
`global` (`~/.vmax-hub/policy.json`) ⊇ `project` ⊇ `goal`. Quyền hiệu lực = giao của ba tầng. Goal không thể cấp quyền mà project không có. Policy được hash khi goal bắt đầu. Hash đổi giữa chừng thì goal dừng ở BLOCKED.

```jsonc
// ví dụ project policy cho một dự án Kaggle
{
  "providers": { "A": ["claude", "codex"], "B": ["codex"] },
  "cross_provider_context": true,
  "writer_sandbox": "workspace-write",
  "network_for_agents": false,
  "actions": {
    "kaggle.kernel.push_private": "allow",
    "kaggle.competition.submit": "approval",
    "git.push": "approval",
    "git.merge_to_user_branch": "approval",
    "delete_outside_worktree": "deny",
    "paid_resource": "deny"
  },
  "protected_paths": ["tests/**", "eval/**", "**/.env*", "kaggle.json"],
  "budgets": { "max_rounds": 8, "max_wall_minutes": 240, "claude_weekly_max": 0.85, "codex_weekly_max": 0.8 }
}
```

### 8.2 Action broker
Agent không làm hành động nhạy cảm. Nó yêu cầu qua trường `action_requests` trong output. Hub tra policy: `allow` thì Hub tự thực thi bằng credential của Hub, `approval` thì AWAITING_APPROVAL, `deny` thì từ chối và báo cho agent. Lý do: approval của Codex không chặn ghi trong workspace [LIVE], permission rule của Claude không phải ranh giới bảo mật [DOC]. Ranh giới thật là: sandbox OS (Codex), network tắt, credential không nằm trong worktree, và Hub là bên duy nhất có quyền thực thi hành động ngoài.

### 8.3 Ma trận vai trò mặc định trên Windows
| Vai trò | Mặc định | Lý do |
|---|---|---|
| A | Claude (read-only: Read, Grep, Glob, WebSearch, WebFetch) hoặc Codex `read-only` | Không ghi file. Prompt injection từ nguồn nghiên cứu không có đường ghi trực tiếp. |
| B | Codex `workspace-write`, network tắt | Có sandbox OS thật trên Windows (elevated). Lệnh mạng bị chặn và route approval [LIVE] |
| B bằng Claude | Chỉ khi policy cho phép, tools `Read,Edit,Write` không có Bash, hoặc Bash allowlist hẹp | Không có OS sandbox trên Windows native [DOC] |

Khi quota Claude vượt ngưỡng, A tự chuyển sang Codex nếu policy cho phép.

### 8.4 Các mối đe dọa
| Mối đe dọa | Biện pháp |
|---|---|
| Command injection qua CLI | Mọi process spawn bằng mảng tham số, `shell: false`. Prompt đi qua stdin/file. ChatGPT gửi nội dung dài qua `--prompt-file`. |
| Prompt injection từ nguồn nghiên cứu | A read-only. Plan của A đi qua gate. B không có mạng. Action broker. Hub verify. |
| Path traversal | Mọi path từ agent được `realpath` và phải nằm trong worktree. Không theo symlink ra ngoài. |
| Output có cấu trúc giả mạo | Validate bằng zod. Số đo quan trọng do Hub tự đo, không lấy số B báo. |
| Agent sửa policy hoặc registry | Hub home ngoài worktree. Codex sandbox không ghi được ra ngoài cwd. Hash policy. Claude không có Bash ở vai trò ghi mặc định. |
| Secret trong log | Env đã scrub. Log ở Hub home. Report gửi ChatGPT qua bộ lọc redaction (token dạng `sk-`, `ghp_`, chuỗi entropy cao). Không đưa secret vào tham số lệnh vì DC log tham số. |
| Chuyển dữ liệu giữa provider | `cross_provider_context` theo project. Tắt thì A và B phải cùng provider. |
| Phát sinh chi phí | Mục 4 (env scrub, gate auth, gate quota), denylist method mua credit. |

## 9. Workspace

- Mỗi goal có writer chạy trong `git worktree` riêng ở `~/.vmax-hub/worktrees/<project>/<goal>` trên nhánh `vmax/<goal>`. Không bao giờ chạy writer trong working tree của người dùng.
- Thay đổi chưa commit của người dùng: mặc định không mang vào. Nếu brief yêu cầu, Hub dùng `git stash create` (tạo commit object, không chạm working tree) làm base.
- Agent không commit. Hub commit trên nhánh goal sau mỗi vòng verify, kèm id vòng. Đưa thay đổi về nhánh người dùng là action `git.merge_to_user_branch` (mặc định cần phê duyệt).
- Một writer mỗi worktree (đã có trong PoC [SIM]). Nhiều goal cùng repo chạy song song ở worktree khác nhau.
- Lưu ý Windows: dùng `git status --porcelain -z` để lấy file thay đổi. PoC đã có lỗi parse khi trim output (đã sửa).

## 10. Job ngoài và quota

- `watchers`: `kind=command` (ví dụ `kaggle kernels status <slug>`), interval có backoff, timeout, điều kiện xong/lỗi theo regex hoặc JSON path. Daemon poll, không gọi model. Watcher xong thì tạo event và goal quay lại PLANNING với kết quả đính kèm.
- Quota: trước mỗi run Hub đọc preflight (Codex) hoặc snapshot gần nhất (Claude). Vượt ngưỡng thì WAITING_QUOTA đến `resetsAt`, hoặc EXHAUSTED nếu policy không cho chờ. Trong lúc run, `isUsingOverage: true` hoặc `credits` đang bị tiêu thì kill ngay.

## 11. Giao diện cho ChatGPT

### Lệnh (mỗi lệnh in đúng một object JSON)
```
vmax guide                          hướng dẫn ngắn cho ChatGPT (< 1,500 token)
vmax projects                       danh sách project và policy tóm tắt
vmax goal create --project P --title T --route R --brief-file F [--key K]
vmax goal status [G]                trạng thái + việc đang làm + vòng hiện tại
vmax goal report G                  báo cáo dựa trên ledger, evidence path, verify output
vmax goal events G --since N
vmax goal amend G --note-file F     thêm chỉ dẫn, tạo brief version mới
vmax goal pause|resume|cancel G
vmax approvals                      danh sách chờ duyệt
vmax approve|deny A [--note ...]
vmax inbox                          thay đổi từ lần đọc trước: goal xong, cần duyệt, bị chặn
vmax quota                          snapshot subscription của hai provider
vmax wait G --timeout 2             chờ ngắn trong giới hạn 3 giây của DC
```

`--key` cho idempotency vì ChatGPT có thể gọi lại cùng một tool. [SIM]

### Bootstrap trong conversation mới
Không dựa vào memory hay plugin của ChatGPT. Cơ chế:
1. Một đoạn 2 dòng trong Custom Instructions hoặc instructions của ChatGPT Project (người dùng dán một lần): "Trên thiết bị Desktop Commander `lzu` có VMax Agent Hub. Trước khi giao việc nghiên cứu/triển khai dài, chạy `vmax guide` qua Desktop Commander và làm theo."
2. `vmax guide` in hợp đồng sử dụng đầy đủ và trạng thái hiện tại (goal đang chạy, phê duyệt đang chờ).
3. Dự phòng khi ChatGPT không có instruction: file `C:\Users\asus\.vmax-hub\README_FOR_CHATGPT.md`.

### Báo cáo về ChatGPT
Hub không chèn được tin vào conversation ChatGPT. Mô hình là pull: người dùng hỏi, ChatGPT gọi `vmax inbox` / `vmax goal report`. Chờ dài: ChatGPT chạy `vmax wait` hoặc `start_process` cho một lệnh chờ chạy nền và đọc bằng `read_process_output`.

## 12. Khôi phục

| Sự cố | Cơ chế | Mức kiểm chứng |
|---|---|---|
| Client ngắt / tab đóng | Không ảnh hưởng | LIVE (DC force_terminate) |
| Daemon crash | Runner và agent tiếp tục. Daemon mới adopt qua log | SIM + LIVE qua DC |
| Runner hoặc agent crash | pid + heartbeat → retry bằng resume session | SIM |
| Restart máy | Lệnh CLI tiếp theo `ensure` daemon. Run cũ "runner lost" → resume session (session của cả hai provider nằm trên đĩa và resume sau khi kill [LIVE]) | OPEN với restart thật |
| Gửi trùng | `idem_key` UNIQUE | SIM |
| Treo | Không có event trong `stall_minutes` → interrupt + resume một lần → BLOCKED | Thiết kế |
| Hết quota giữa run | Gate trên event quota → kill → WAITING_QUOTA | Thiết kế, đầu vào LIVE |

Tự khởi động daemon khi đăng nhập (Task Scheduler) là thay đổi cấu hình khởi động, cần người dùng cho phép. Không làm mặc định.

## 13. Phương án đã loại

| Phương án | Lý do loại |
|---|---|
| ACP làm lớp chính | Lớp dịch thêm trên app-server, 487 MB dependency, Claude ACP dựa trên Agent SDK (vùng xám điều khoản) |
| Claude Agent SDK nhúng trực tiếp | Điều khoản hướng developer dùng API key |
| Codex app-server là kênh chạy chính | Turn gắn với process app-server, daemon chết thì turn chết theo. `exec` + runner sống sót được [LIVE]. Giữ app-server cho preflight và steer sau này |
| Custom MCP server / MCP tunnel thay DC | DC đã chạy ổn định. Thêm bridge thứ hai không giải quyết vấn đề nào hiện tại. Xem lại nếu cần push notification hoặc cần bỏ quyền filesystem toàn máy của DC |
| Screen-scraping TUI (agentapi) | Dễ vỡ, repo đã archived |
| LLM judge ở mỗi vòng | Tốn lượt model mỗi vòng. Verify tất định + decision rule đăng ký trước + một completion review ở cuối đã đủ trong các lần chạy live |
| Docker/Redis/framework agent | Không có yêu cầu nào cần |
