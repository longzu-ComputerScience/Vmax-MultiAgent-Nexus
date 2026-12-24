# VMax Agent Hub 0.7: báo cáo nghiệm thu

**Phán quyết: PARTIAL.** Ba cách làm đã chạy thật, và việc của Hub giờ hiện trực tiếp trong panel Codex đang mở. Chưa gọi là READY vì:

- Chưa đo lại chất lượng h5 sau bản sửa quyền xem ảnh. Lúc đó quota tuần của Claude ở 91%, trên ngưỡng 80% cũ của Hub. Từ 0.6.1 ngưỡng này đã bỏ, có thể chạy bất cứ lúc nào.
- Cách 3 nhiều vòng đã chạy thật với planner là Codex, chưa chạy với planner là Claude, cùng lý do quota.
- Bản 0.6 và 0.7 chưa được ChatGPT nghiệm thu. Hai goal `name.md` ngày 23/12 là trên bản 0.5.

Ngày 24/12/2026. Bàn giao 0.3 ở `git show 8cc0783:HANDOFF.md`.

## 0D. Bản 0.7: tách workspace của phiên khỏi Git repo (24/12, sau `48d5320`)

Bằng chứng: `evidence/workspace-0.7.json`. Test 129/129. Thiết kế: mục "Workspace và Git repo" trong [ARCHITECTURE.md](ARCHITECTURE.md).

**Nguyên nhân gốc:** Hub dùng một đường dẫn cho hai việc, vừa là Git root vừa là cwd của phiên. Phiên mở ở thư mục cha vì vậy bị coi là của project khác.

**Các lỗi khác chỉ lộ ra khi chạy thật, đã sửa:**
- Hook Claude chưa bao giờ chặn được sửa file ngoài phạm vi: đọc `tool_name` và trả `block`, trong khi Claude Code truyền `tool` và chờ `deny`. Test mô phỏng dùng cùng giả định sai. Kiểm tra sau lượt vẫn bắt được file trong repo.
- Hub và hook chỉ nhận model 5.5, nên phiên Opus 5.6 không nhận được việc.
- `session new` báo lỗi khi VS Code khởi động nguội lâu, `session open` không nhận phiên đã đóng mà project từng dùng.
- Claude chạy nền thấy skill `vmax-workflow` nhưng không dùng lần nào trong 115 phiên. Thêm một câu nhắc: việc lớn đã tự gọi skill (1/1), việc nhỏ thì không (1/1). Mẫu nhỏ.

**Giới hạn còn lại:**
- Cửa sổ VS Code mở trước bản này cần reload một lần. `session list` ghi `needsReload`.
- Lớp chặn chỉ thấy công cụ sửa file, không thấy Bash. File ngoài repo không được Hub theo dõi, agent tự báo.
- Multi-root: phiên chạy ở thư mục đầu tiên. Thư mục đó phải là repo, chứa repo hoặc nằm trong repo.
- Dự án bị di chuyển: Hub dừng và nêu lý do. Đăng ký lại bằng tên project mới, chưa có lệnh đổi đường dẫn.
- Phiên ở thư mục con của repo và phiên Codex đang có cửa sổ giữ ở workspace mới có test tự động, chưa chạy thật.

## 0C. Bản 0.6.1: bỏ ngưỡng dừng 80% quota (24/12)

Theo yêu cầu của người dùng, áp dụng cho cả Claude và Codex, headless và panel. Goal chỉ chờ khi một cửa sổ quota đã dùng hết (100%) hoặc chạm `maxUsage` do người dùng tự đặt. Kiểm tra subscription, chặn Usage credits và API key giữ nguyên. Goal tạo trước bản này giữ phiên cũ khi `amend`. Cửa sổ VS Code mở từ trước còn chạy hook Claude cũ, vẫn từ chối từ 80%: Hub nhận ra và nhắc reload. Các chỗ ghi 80% ở những mục dưới là trạng thái lịch sử.

## 0B. Đợt 0.6: làm tại repo gốc, không bắt commit, giữ quyền native (23/12, sau `164b6a6`)

Bằng chứng: `evidence/checkout-0.6.json`. Test 116/116.

**Nguyên nhân của hai goal lỗi:**
- `46c7e8c512324297`: repo có thay đổi nên Hub lặng lẽ chuyển sang worktree, và commit là cách duy nhất để goal hoàn tất.
- `3813b220cbf942fc`: `checkout()` từ chối mọi repo chưa sạch, rồi gộp ba nguyên nhân vào một thông báo. Một goal BLOCKED cũ cũng bị tính là đang chiếm repo mãi mãi.

**Kết quả theo bảng yêu cầu** (test tự động trong `test/checkout.test.mjs`, `test/panel.test.mjs`, `test/bridge.test.mjs`):

| Tình huống | Kết quả | Chạy thật |
| --- | --- | --- |
| Repo sạch | Làm tại chỗ, không worktree | |
| Có thay đổi chưa commit | Làm tiếp, chỉ báo phần của việc | Có, Codex |
| Staged, untracked | Giữ nguyên nội dung và index | Có, Codex |
| Hai việc liên tiếp | Cùng repo, cùng phiên | Có, Codex |
| Codex Full Access | Không bị từ chối, không ghi đè sandbox | Chưa |
| Không yêu cầu commit | COMPLETED, không commit | Có, Codex |
| Yêu cầu commit | Đúng file của việc, phần staged giữ nguyên | Có, `goal commit` |
| Hai agent nhiều vòng | Cùng repo gốc | Chưa ở bản này |
| Xung đột thật | Dừng, nêu đúng lý do, giữ dữ liệu | |

**Lỗi chỉ lộ ra khi chạy thật, đã sửa:** phiên Codex do Hub tạo mất quyền ghi khi tiến trình khác mở lại, nên Codex trả "blocked". Ngoài ra `gpt-6-luna` mức low đôi khi trả ngay "VMAX: blocked" mà không làm gì: 2 trên 3 lượt đủ quyền với câu kết cũ, 0 trên 5 với câu mới. Mẫu nhỏ, chưa coi là đã chứng minh.

**Giới hạn còn lại:**
- Chưa chạy lượt thật nào trong phiên Full Access, và chưa thử panel Claude với hook mới (quota Claude 91%).
- Không phân biệt được file người dùng tự sửa trong lúc agent đang chạy.
- Phiên Codex không cửa sổ nào mở: hộp hỏi quyền không trả lời được nên lượt đó dùng `never`, sandbox vẫn là của phiên.
- Lượt chạy nền trong phiên mới do Hub tạo vẫn dùng sandbox của Hub, không tự nhận Full Access.
- Cửa sổ VS Code mở từ trước cần reload để nhận hook Claude mới.
- Hub chỉ gửi tới các model trong danh sách ở `src/contracts.ts`.

## 0A. Đợt 0.5: Hub là hạ tầng giao tiếp (20/12 đến 23/12, sau `6235c88`)

Commit: `6134f94`, `c1c1931`, `c8b994b`, `0a562aa`, `d447061` và commit bàn giao. Test 101/101. Vòng 10 lần chạy cả bộ ngày 20/12 sạch cả 10. Audit giữ, tinh giản, bỏ nằm trong [ARCHITECTURE.md](ARCHITECTURE.md).

**Ba cách làm** (`evidence/workflows-0.5.json`, repo thử):

| Cách | Kết quả | Lượt gọi |
| --- | --- | --- |
| 1. Codex | COMPLETED | 1 |
| 2. Claude | COMPLETED | 1 |
| 3. Claude plan, Codex làm, một vòng | COMPLETED | 2 |
| 3. Claude plan, Codex làm, việc theo số đo | BLOCKED, lộ ba lỗi, đã sửa | 2 |
| 3. Nhiều vòng, planner là Codex | COMPLETED, mỗi agent dùng lại phiên của mình | 4 |

Không lượt nào phát sinh review hay bàn giao thừa. Ba lỗi lộ ra khi chạy thật:
- Plan của Claude tới Codex dưới nhãn "(data)", nên Codex không coi là việc phải làm. Giờ nhãn nói rõ đó là plan của Claude và cần thực hiện.
- Câu hỏi nằm cùng dòng `VMAX: needs_user` bị bỏ mất. Giờ được đọc và chuyển cho ChatGPT.
- Vòng chỉ đo, không sửa file bị chặn. Giờ quay lại planner. Goal thường không có thay đổi vẫn bị chặn như trước.

**Panel Codex đang mở** (`evidence/codex-panel-0.180.json`, [ảnh](evidence/panel/codex-open-window-live.png)). codex-cli 0.180 cho cửa sổ đang giữ phiên tự chạy việc do client khác xếp vào hàng đợi. Hub dùng đường này. Đã thử thật: chạy và thấy từng bước, Hub bị giết giữa lượt rồi nối lại không chạy lần hai, hủy giữa lượt. Owner mode giữ cho lúc không cửa sổ nào mở phiên. Chưa thử trên 0.180: hộp xin quyền trong panel, việc có ghi file, và lúc người dùng đang có lượt riêng.

**Quản lý phiên.** Nguyên nhân `session new` lỗi: Hub mở VS Code với `windowsHide`, nên khi VS Code đang đóng thì cửa sổ đầu tiên bị ẩn. Đã sửa. Thử thật: tạo mới khi VS Code đóng, tạo lại sau khi gỡ liên kết, tạo lần nữa, mở lại phiên đang mở.

**Lỗi vòng đời Windows.** Bài test dùng ngưỡng thời gian tuyệt đối, máy bận là trượt. Đã đổi sang so với thời gian nền đo cùng lúc. Hai lỗi BLOCKED khác xuất hiện một lần trong vòng chạy đầu, chưa bắt được lý do và không lặp lại trong 10 lần sau. Assert giờ in lý do.

**Giao trực tiếp so với qua Hub:**

| | Trực tiếp | Qua Hub |
| --- | --- | --- |
| Yêu cầu | nguyên văn | nguyên văn, thêm phạm vi ghi, check, sandbox và dòng trạng thái (h5: thêm 678 ký tự) |
| Claude chạy nền | mọi công cụ, settings và MCP của người dùng | công cụ file, Bash trong sandbox, skill dựng sẵn và skill người dùng, không MCP, web khi được phép |
| Codex chạy nền | theo cấu hình người dùng | model và sandbox của Hub, tắt apps, plugins, hooks, web khi được phép |
| Panel | như người dùng | giữ nguyên model, quyền, công cụ của phiên |

**Việc còn lại (cần quota Claude):**
1. `node bench/run.mjs h5-evidence-report hub-claude 3`, rồi `node bench/judge.mjs h5-evidence-report claude.1 hub-claude.3` và tương tự với `claude.2`.
2. Gửi lại `C:\Users\asus\Documents\vmax05\briefs\w3b.json` với key mới: `bash ~/Documents/vmax05/v.sh goal submit --project scratch --key w3b-2 --brief-file <đường dẫn>`.

## 0. Đợt P0, P1, P2 (19/12, sau `93e33f8`)

Phần panel Codex dưới đây đúng với 0.179. Từ 0.180 xem mục 0A.

Commit: `86374fb`, `65c0528`, `b58df3b`, `4e6ce84` và commit bàn giao. `npm test` 90/90 ở lần chạy cuối. Trong 10 lần chạy cả bộ, 2 lần có lỗi. Lần ghi được là bài vòng đời tiến trình Windows (`short lived CLI returns ... daemon crash adopts runner`). Chạy riêng bài đó đạt 3/3, 8 lần chạy cả bộ sau đều đạt. Chưa truy được nguyên nhân, nên ghi là lỗi mở.

**P0, panel Codex.** Nguyên nhân gốc đã kiểm chứng trên codex-cli 0.179 (`evidence/codex-panel-0.179.json`, `poc/native/codex-queue-probe.mjs`):
- Hàng đợi của phiên dùng chung giữa các tiến trình, nhưng server không tự chạy mục nào.
- Chỉ client đang giữ phiên mới gọi được `thread/queue/start`. Client khác nhận lỗi "resume the thread before starting a queued message".
- Webview của panel chỉ gọi `thread/queue/start` cho tin nhắn do chính người dùng gõ.
- Vì vậy lượt Hub xếp vào hàng đợi không bao giờ chạy. Lỗi nằm ở cách adapter dựa vào hàng đợi, không phải lỗi provider. Giả thuyết `thread/queue/start` đã được thử và bị loại vì lý do trên.

Đã chọn: owner mode.
- Không cửa sổ nào giữ phiên thì Hub resume chính phiên đó và chạy `turn/start` với `clientUserMessageId`.
- Hub không ghi đè model, quyền hay sandbox. Override trên `turn/start` sẽ lưu cho các lượt sau, nên Hub lưu cài đặt gốc của phiên vào delivery và trả lại sau lượt, kể cả khi phục hồi sau mất tiến trình.

Kết quả thật trên profile thử:
- Goal hoàn tất trong đúng phiên. Lượt nằm trong lịch sử panel. Người dùng nhắn tiếp với quyền `on-request` như cũ ([lịch sử](evidence/panel/codex-owner-history.png), [nhắn tiếp](evidence/panel/codex-owner-continue.png)).
- Phiên bị cửa sổ giữ: chờ ở `WAITING_SESSION`, `calls` 0.
- Hủy: CANCELLED trong khoảng 5 giây.
- Tiến trình Hub bị giết giữa lượt: BLOCKED, không chạy lại, quyền được trả lại.

Giới hạn:
- Cửa sổ đã mở phiên giữ nó cho tới khi đóng. Đã thăm dò 20 phút và qua 6 giờ máy ngủ.
- Trong lúc Hub chạy, panel chỉ thấy ảnh chụp với nút Retry. Bấm Retry sau khi xong thì thấy đủ.

Đã bỏ: ghi vào DB hoặc JSONL nội bộ, sửa extension, gửi qua URI `?prompt=` (chỉ điền sẵn chat mới, tối đa 160 ký tự), click theo tọa độ, tự chuyển sang chạy nền khi người dùng yêu cầu đúng panel.

**P1, chất lượng.** Hub chuyển nguyên văn yêu cầu (đoạn đầu trong hai transcript h5 trùng nhau), chỉ thêm các dòng phạm vi, kiểm tra và báo cáo. Khác biệt đo được nằm ở công cụ, không ở prompt (`evidence/quality-previews.json`):
- Hai lượt Claude trực tiếp tự render và xem 13 đến 16 ảnh.
- Hai lượt qua Hub không xem ảnh nào. Lượt 2 đã render 8 slide vào thư mục tạm như prompt cho phép, nhưng cả 4 lần Read ảnh đều bị từ chối vì quyền Read chỉ có trong thư mục làm việc.
- Lỗi giám khảo nêu đúng là loại phải nhìn mới thấy: nhãn biểu đồ chồng nhau, slide trống.

Sửa ở `65c0528`: mỗi cây làm việc có một thư mục xem trước trong thư mục tạm, được nêu tên trong prompt, chỉ thư mục đó được mở thêm Read (và Write, Edit khi bước có quyền ghi), xóa sau mỗi lượt. Đã thử thật bằng Haiku với đúng profile của Hub: ảnh đọc được, ghi được, đọc ngoài vẫn bị từ chối.

Chưa đo: lượt h5 mới qua Hub và chấm mù. Lệnh chạy khi quota tuần của Claude dưới 80% (reset 22/12 23:00): `node bench/run.mjs h5-evidence-report hub-claude 3`, rồi `node bench/judge.mjs h5-evidence-report claude.1 hub-claude.3`. Ablation prompt tối giản chỉ cần nếu bản đã sửa vẫn thua.

**P2.**
- Định tuyến trong `README_FOR_CHATGPT.md` và `guide`: tôn trọng agent người dùng chọn; Codex cho việc lập kế hoạch, viết mã, kiểm thử khi rẻ hơn về tổng thể; Claude làm trọn nghiên cứu, nội dung, thiết kế, slide, tài liệu; quota không xếp trên độ phù hợp.
- `calls` được trả lại khi lượt bị hủy trước khi chạy (`86374fb`).
- `session new --provider claude` dùng tab Claude trống đã mở sẵn nếu đó là phiên trống duy nhất chưa gắn trong thư mục (`b58df3b`, chưa thử thật).
- GPT-6.3 Astra được nhận (`4e6ce84`): trang [ChatGPT Business models and limits](https://help.openai.com/en/articles/12003714-chatgpt-business-models-and-limits) ghi gói Business có mức dùng kèm theo; `model/list` của tài khoản trả Astra làm mặc định; codex-cli 0.179 đạt mức tối thiểu 0.177.1; một lượt chỉ đọc chạy thật xong trong 7 giây, gate vẫn báo không dùng credits. GPT-6.2 Astra vẫn bị từ chối vì chưa kiểm tra.

## 1. Đã làm được gì

| Phần | Trạng thái | Bằng chứng |
| --- | --- | --- |
| Test tự động | 90/90 `npm test` trên commit cuối | chạy lại bằng `npm test` |
| Panel Claude (Claude Code 2.1.352) | Giao việc, hiện hộp duyệt quyền trong panel, hủy khi đang chờ duyệt: STOPPING rồi CANCELLED, lệnh chưa chạy | [xong](evidence/panel/claude-2.1.352-done.png), [hủy](evidence/panel/claude-2.1.352-cancel.png) |
| Panel Codex (extension 26.1215, codex-cli 0.179) | Owner mode: chạy trong đúng phiên khi không cửa sổ nào giữ, chờ khi có cửa sổ giữ (mục 0) | `evidence/codex-panel-0.179.json` |
| Chạy nền (headless) Claude và Codex | Toàn bộ benchmark chạy qua đường này | [benchmark](evidence/benchmark-0.4.json) |
| Khôi phục sau reboot thật | Lượt 3 của h6 tiếp tục đúng phiên, không lặp, đạt 18/18 | `bench/README.md`, mục 16/12 20:18 |
| Quota gate, subscription-only | Dừng khi cửa sổ quota đã hết, đọc lại khi không đọc được quota, không bao giờ gửi khi chưa xác minh. Chờ quota không còn tính vào trần thời gian | test `gate`, `integration` |
| Tách "đã làm xong" khỏi "lỗi kết nối" | `work` trong báo cáo goal, `goal skip-review` khi chỉ còn review chờ | test `integration` |
| Cầu nối Claude trong profile chính | Đã bật, chỉ thêm `claudeCode.environmentVariables`, 20 mục khác giữ nguyên. Không reload cửa sổ nào | mục 5 |
| ChatGPT gọi CLI | Desktop Commander chạy `vmax.mjs guide routing` trên máy này, trả bản 0.4.0 và quota mới | mục 5 |

## 2. Benchmark

Giao thức, nhánh, đề và mọi thay đổi sau khi khóa ở [bench/README.md](bench/README.md). Tất cả dùng Sonnet 5.5 hoặc GPT-6.2 Sol, effort medium, subscription, không phát sinh phí. Tái lập: `node bench/summarize.mjs evidence/benchmark-0.4.json` rồi `node bench/analyze.mjs`. Chi phí dưới đây là trọng số theo bảng giá công bố để so sánh, không phải tiền đã trả. Token Claude và Codex không bao giờ cộng với nhau.

### 2.1 Claude qua Hub so với Claude trực tiếp (9 cặp, h1 đến h6)

- Kiểm tra ẩn: Hub tốt hơn 2, bằng 6, kém 1.
- Input -29%, output -4%, chi phí -14%, thời gian +11%. Cặp h5 thứ hai có cả bản sửa ở `c86f5aa`, nên chi phí của Hub trên đề đó tăng lên ngang bài trực tiếp.
- Giám khảo mù, 2 provider, đổi thứ tự (4 phiếu mỗi đề): h2 Claude trực tiếp thắng 4/4, h3 chia 2/2, h5 Claude trực tiếp thắng 4/4.

Kết luận: Hub giữ được phần kiểm tra được bằng máy và rẻ hơn. Chất lượng trình bày theo giám khảo thì thấp hơn trên h2 và h5. Một nguyên nhân đã tìm ra: prompt của Hub cấm thư mục ngoài project, nên Claude không tự render và xem slide như khi chạy trực tiếp. Đã sửa ở `c86f5aa`, sandbox vẫn giữ nguyên. Đính chính 19/12: lượt h5 sau khi sửa (`hub-claude.2`) đạt 18/18 kiểm tra ẩn nhưng **không** xem được ảnh nào. Báo cáo trước ghi "xem 12 ảnh" là sai, vì mọi lần Read ảnh đều bị từ chối (mục 0). Lượt đó thua 4/4 trước Claude trực tiếp lượt 1. Một lượt Claude trực tiếp mới (`claude.2`) chỉ đạt 16/18 kiểm tra ẩn (một slide bị cắt, chữ nhỏ) nhưng vẫn thắng 4/4 trước lượt Hub đã sửa. Trên h5, Claude trực tiếp thắng 12 trên 12 phiếu ở ba lần so. Các giám khảo nêu cùng một kiểu khác biệt: bài trực tiếp mở bằng khuyến nghị và con số lớn, có bảng cách tính, đối chiếu nhiều cách tính hoàn hàng và chốt việc cần duyệt. Giả thuyết cũ về phần khung prompt đã được thay bằng nguyên nhân đo được ở mục 0.

### 2.2 Các thành phần chi phí

| Thành phần | Cặp | Chất lượng | Chi phí | Thời gian |
| --- | ---: | --- | ---: | ---: |
| Cầu nối Hub với Claude | 9 | như trên | -14% | +11% |
| Cầu nối Hub với Codex | 2 | bằng nhau | +16% | +15% |
| Thêm review cùng model | 4 | không lượt nào đổi điểm so với bản trước review; bỏ lọt một lỗi thật ở h3 | +35% | +35% |
| Hai agent có review (`duo`) | 2 | bằng nhau | +30% phía Claude, cộng thêm token Codex | +119% |

Codex làm trực tiếp chậm hơn Claude 2,6 đến 5 lần trên h2, h3, h4, chất lượng kiểm tra ẩn gần như bằng. Mẫu nhỏ, chỉ nên dùng làm hướng.

### 2.3 Điều phối (ChatGPT mô phỏng bằng GPT-6.2 Sol)

Quyết định điều phối, đo riêng không chạy agent. Mỗi lượt v1 dùng hướng dẫn `b7f6cfb`, v2 dùng `45d138a`:

| Điều phối viên | Tình huống đã khóa (14) | Tình huống mới (6) |
| --- | --- | --- |
| Claude | v1 11, v2 12 và 14 | v1 5, v2 6 |
| Codex | v1 11, v2 13 | v1 5, v2 6 |

Lượt `hub` đầy đủ: h2 20/20, h1 19/20, h3 19/20, h4 10/11, h5 18/18 (bộ chạy lỗi đăng nhập ở câu trả lời cuối, Hub đã xong), h6 18/18. Với v2, điều phối viên chọn Codex cho 4 trên 5 đề vì quota Codex dùng ít hơn. Các lượt đó chậm hơn Claude trực tiếp và 2 lượt mất 1 điểm. Đổi quy tắc chọn agent là một thí nghiệm riêng trên đề chưa dùng, chưa làm.

Token của ChatGPT thật chưa đo được. Số của điều phối viên mô phỏng ở `simulatedCoordinator` trong file benchmark chỉ là ước lượng thay thế.

## 3. Cải tiến giữ lại và bỏ đi

Giữ:
- Đọc lại quota khi lỗi tạm thời, trạng thái chờ không tiêu thời gian, `work` và `skip-review`, hướng dẫn điều phối v2 (một agent làm trọn việc là mặc định), đổi tên trường quota thành `used5h` và `usedWeek` sau khi điều phối viên đọc nhầm là phần còn lại.
- Cho agent ghi nháp vào thư mục tạm (`c86f5aa`), và từ `65c0528` cho Claude chạy nền mở được ảnh trong thư mục xem trước của mình. Chưa đo được tác động lên chất lượng.
- Codex owner mode và trả lại cài đặt của phiên (`86374fb`).
- Dọn tiến trình và thư mục của `doctor --refresh` (`8cc0783`).
- Panel Codex chỉ nhận model trong danh sách subscription.

Bỏ hoặc không khuyến nghị:
- Review cùng model cho việc thường. Hướng dẫn v2 chỉ dùng review khi sai sót khó đảo ngược và check chưa phủ.
- Chia A rồi B mặc định. Chỉ chia khi người dùng yêu cầu hoặc kết quả phần đầu quyết định phần sau.
- QuickJS checker cũ đã bỏ từ trước.

## 4. Lỗi và giới hạn còn mở

1. Panel Codex: phiên đang mở trong một cửa sổ VS Code thì Hub phải chờ người dùng đóng cửa sổ đó. Không có tiến độ trực tiếp trong panel lúc Hub chạy. Codex không có API được hỗ trợ để client ngoài chạy lượt vào phiên mà cửa sổ đang giữ.
2. Tác động của bản sửa xem trước lên chất lượng chưa được đo (mục 0, có lệnh chạy lại).
3. `session new --provider claude` với tab trống có sẵn mới sửa trong code, chưa thử thật.
4. Một lượt owner mode từng đứng 4 phút sau `task_started` rồi bị hủy. Không tái hiện được.
5. Khi `BENCH_CAP` lớn hơn 80, gate từ chối nhưng báo "không đọc được quota". Hành vi đúng, thông báo chưa rõ.
6. Bộ chấm h3 yêu cầu ít nhất 5 test, chặt hơn đề. Giữ vì đã khóa.

## 5. Cấu hình đã bật trên máy

- `C:\Users\asus\AppData\Roaming\Code\User\settings.json` (profile mặc định, mọi cửa sổ đang dùng profile này) có thêm:
  - `CLAUDE_CODE_PLUGIN_DIRS` = `C:\Users\asus\Documents\GITHUB PROJECT\Vmax Agent Hub\bridge`
  - `VMAX_BRIDGE_DIR` = `C:\Users\asus\.vmax-hub\bridge`
- Bản sao trước khi sửa: `C:\Users\asus\.vmax-hub\vscode-settings-before-bridge-20261219.json`. Gỡ bằng `node bin/vmax.mjs bridge remove`, hoặc chép lại bản sao.
- Chỉ phiên Claude mở sau thời điểm này mới nạp cầu nối. Không cần reload cửa sổ đang chạy agent. Không đổi hay di chuyển thư mục Hub, vì cầu nối trỏ vào thư mục `bridge` của nó.

## 6. Việc người dùng cần làm để đóng phần còn thiếu

Hướng dẫn nghiệm thu bằng ChatGPT trong hội thoại mới (chưa ai chạy, tôi không mô phỏng thay):

1. Mở hội thoại ChatGPT mới có Desktop Commander, nói: "Đọc `C:\Users\asus\Documents\GITHUB PROJECT\Vmax Agent Hub\README_FOR_CHATGPT.md` rồi cho tôi biết trạng thái Hub". Đạt nếu ChatGPT tự chạy `guide`, báo quota đúng nghĩa "đã dùng".
2. Hỏi một câu không cần máy, ví dụ giải thích một khái niệm. Đạt nếu ChatGPT tự trả lời, không giao việc.
3. Giao một việc sửa mã nhỏ trên repo thử, không chỉ định agent. Đạt nếu ChatGPT chọn Codex, goal tới COMPLETED, và ChatGPT tóm tắt `work` cùng bằng chứng mà không gọi review.
4. Giao một bộ slide ngắn, không chỉ định agent. Đạt nếu ChatGPT chọn Claude. Mở report xem agent có xem ảnh slide của mình không.
5. Nói "dùng Codex" cho một việc viết nội dung. Đạt nếu ChatGPT giữ đúng Codex.
6. Panel Codex: gắn một phiên Codex của repo thử bằng `session bind`, để cửa sổ mở phiên đó, giao việc với `panel: true`. Đạt nếu lượt chạy ngay trong panel và goal COMPLETED. Đóng cửa sổ rồi giao tiếp: đạt nếu goal COMPLETED và mở lại phiên thấy lượt trong lịch sử.
7. Khi extension Codex cập nhật, chạy `doctor --refresh` rồi lặp lại bước 6.
8. Nói "Claude lập plan, Codex làm" cho một việc cần số đo. Đạt nếu ChatGPT gửi hai `steps`, và Claude tự chọn kết quả về ChatGPT hay quay lại cho mình.

## 7. Sai sót của tôi trong đợt này

Ngày 19/12 khoảng 01:32, tôi chạy `session open alpha --provider codex` thiếu `--profile`, làm VS Code chính của bạn mở thêm một cửa sổ "alpha" của repo thử. Không có prompt nào được gửi. Tôi đã tạm dừng goal và đóng đúng cửa sổ đó qua UI Automation, không đọc tiêu đề cửa sổ khác. Ngoài ra, ảnh chụp cửa sổ thử có lúc hiện tên các cuộc chat Codex thật của bạn (do mọi profile dùng chung `~/.codex`), tôi đã xóa ngay, không lưu làm bằng chứng.

Bảng ghi giao thức từng sai về phiên bản hướng dẫn dùng cho các lượt `hub`. Đã đính chính trong `bench/README.md`.

## 8. Dọn dẹp

Đợt 0.6: đã xóa repo thử `vmax05\name`, các bản sao so sánh prompt và lưu trữ (archive) các phiên Codex thử. Không đụng repo hub-test, các nhánh `vmax/*` trong đó và Hub home chính.

Đợt 0.5: đã xóa 3.419 thư mục tạm do bộ test để lại. Test giờ tự dọn, chỉ còn phần của lần chạy gần nhất. Đã đóng VS Code thử và xóa extension chép vào profile thử. Giữ `vmax05` (repo thử và hub thử) để chạy lại cách 3. Không đụng tới `vmax-chatgpt-accept-b4b81d77a45d` và hai thư mục `vmax-hub-test-*` trong TEMP vì không phải do đợt này tạo.

Đợt 19/12 sau: đã đóng VS Code thử, xóa extension Codex chép vào profile thử, script thí nghiệm và ảnh tạm trong `vmax04`, thư mục lượt h5 không chạy được. Bằng chứng giữ trong `evidence/`.

Đã xóa trước đó: bản VS Code thử (951 MB), các extension chép vào profile thử, thư mục `doctor-*` cũ ở cả ba home, thư mục probe. Giữ lại để tái lập: `C:\Users\asus\Documents\vmax04\bench` (sản phẩm từng lượt và ảnh chấm), `vmax04\routing`, `vmax04\frozen`, profile thử `vmax03-1797399316508` (repo `alpha`, `beta`, hub thử) và `vmax-pilot02-1797392315511` của Agent B (1,3 MB). Có thể xóa hai thư mục cuối khi không cần chạy lại thử nghiệm panel.
