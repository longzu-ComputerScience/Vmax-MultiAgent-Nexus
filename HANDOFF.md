# VMax Agent Hub 0.3

**Đã tích hợp và thử live trên profile tách riêng. Nghiệm thu còn một phần.** Khởi điểm `bfbaffc`. Xem [sổ đo 0.3](evidence/production-0.3.json), [cách giao việc](README_FOR_CHATGPT.md), [kiến trúc](ARCHITECTURE.md) và [nghiên cứu 11](RESEARCH.md). Bàn giao trước ở `git show bfbaffc:HANDOFF.md`.

## Kết quả ngày 16/12/2026

Windows x64, Node 24.13.0, extension Codex 26.1212.32238 với CLI 0.178.0-alpha.5 và Claude Code 2.1.347. Hai Git repo thử `alpha` và `beta`, một SQLite chung. Tất cả Goal qua `node bin/vmax.mjs --home ABS goal submit`. Dùng `--profile ABS` khi mở VS Code thử. Chỉ cấp quyền đối với repo thử. Không đổi extension đã cài, ACL, thông tin đăng nhập hay cấu hình tài khoản. Đã đóng hai cửa sổ thử, endpoint debug đã dừng. Còn thư mục thử, worktree, DB và lịch sử native. Hash SHA-256 của cấu hình Codex trước và sau khớp.

Build đạt. `npm test` đạt 75/75, `node --test poc/native/bridge.test.mjs` đạt 6/6. Đã dùng Store ở `bfbaffc` tạo dữ liệu schema 2, nâng lên 3 rồi mở lại bản sao backup bằng đúng Store cũ. Goal `3dbf8b5024524463` vẫn PAUSED, cùng key vẫn trả duplicate và `integrity_check` trả ok.

15 Goal gồm 11 hoàn tất và 4 đóng sau kiểm tra. Hai lượt hủy khi đang chạy, một lần bị chặn vì diễn đạt thông báo subscription khác dự kiến trước inference và một lần từ chối do sai model. Đã sửa mẫu câu, thử lại bằng phiên khác sau khi kiểm tra lượt đầu. Từng lượt dispatch có thể gồm nhiều request model. Chỉ đếm prompt của Hub bằng ID trong lịch sử gốc. Kiểm tra Claude đếm thêm request ID khác nhau của assistant. Không lưu transcript vào repo.

| Tiêu chí | Kết quả quan sát |
| --- | --- |
| 1. Dùng lại ngữ cảnh | Đạt với hai provider. [Codex](evidence/panel/codex-recovered.png) và [Claude](evidence/panel/claude-resume.png) nhớ `alpha-314`. Phiên thử ngắn. Chưa có cuộc hội thoại dài thực tế được phép thử |
| 2. Hiện hoạt động | Đạt với [Codex đang chạy lệnh](evidence/panel/codex-tools.png) và [Claude đọc và sửa](evidence/panel/claude-approval.png) |
| 3. Tạo, mở và tiếp tục | `session new beta` cho cả hai, có trong [lịch sử Codex](evidence/panel/cod-hist.png) và [lịch sử Claude](evidence/panel/cla-hist.png). Sau khi đóng và mở lại, cùng ID trả `beta-314` mà không gọi tool. Xem [Claude](evidence/panel/reopened.png) và [Codex](evidence/panel/claude-cancel.png) |
| 4. Hai repo, nhiều phiên | Đạt. Bind hai ID của alpha vào beta đều bị từ chối. Alpha có nhiều phiên Claude. Beta có cả thread Codex nền và panel. [Lượt beta](evidence/panel/codex-beta.png) đọc đúng cache ignored |
| 5. Bận, mất kết nối, hủy | Một phần. Cả hai chờ phiên khi cửa sổ đóng, không dispatch. Sau mở lại mỗi Goal nhận đúng một prompt. Codex từ chối ngắt chéo writer, [lệnh còn chạy](evidence/panel/codex-stop.png), dùng Stop trong panel rồi xác minh `interrupted`. [Claude](evidence/panel/claude-cancel.png) xác nhận `aborted` sau `goal cancel`, chỉ dùng Read. Chưa xác nhận kết thúc shell nền. Đã thử can thiệp qua hộp quyền Claude. Prompt người dùng tự do xen ngang và các nhánh busy chỉ có kiểm tra mô phỏng hoặc PoC trước |
| 6. Crash, retry, publish | Đạt cho hai lượt sửa. Giết runner và daemon của home thử khi lượt đang chạy. Gửi lại cùng key rồi xác nhận quyền từng file. Mỗi ID xuất hiện một lần, một commit, kiểm chứng lại đạt. Thử key khi chờ, đang chạy và đã xong. Không tự gửi lại khi mất dấu |
| 7a. Quyền | [Codex Allow once](evidence/panel/codex-approval.png), [Claude Yes](evidence/panel/claude-approval.png) và approval riêng của Hub đều hoạt động. Codex sai model có 0 dispatch, tổng token thread beta vẫn 46.373. Full access, bypassPermissions và model lạ được chặn trong mô phỏng. Không bật mode nguy hiểm trên máy thật nên số request live với hai mode này chưa được xác minh |
| 7b. Billing | CLI xác nhận subscription và credits tắt. Claude nguội gọi `/usage` ngay trong panel trước prompt đầu, so khớp lời xác nhận subscription và cả hai tỷ lệ. Lần bị từ chối có 0 request ID assistant và 0 prompt Hub. Không chứng minh riêng được hai tiến trình cùng tài khoản nếu tỷ lệ trùng. Không có số liệu hóa đơn độc lập |
| 8. Token | Xem bảng dưới. Trường không đo được ghi null. Không suy số token từ thay đổi quota |

### Git và recovery

| Goal | Kết quả |
| --- | --- |
| `9b24205d114546bc` | Codex checkout alpha. Sau crash, `201c0aec37ee433370b01c5356ba629bb94daee4` |
| `b8fbe8cc52c145ac` | Claude checkout beta. Sau crash, [ảnh](evidence/panel/claude-recovered.png), `57326591bdb213caf603b7682ddae9c04fb3b05d` |
| `13b2031c69ca45a5` | Codex headless trong worktree khi checkout còn một lượt chưa đối chiếu. Checkout gốc sạch sau lượt cách ly |
| `e9d2da8f8f99479a` và `b54355b32de74f06` | Research nền Codex và Claude. Các lượt research pilot dùng checkout thực, không thêm worktree |

Hai checkout giữ HEAD ban đầu, index sạch, chỉ có `value.txt` thay đổi trên đĩa sau hành động được duyệt. Kiểm tra dữ liệu staged, unstaged, untracked kết hợp và rollback DB 0.2 dùng fixture tự động. Trước khi duyệt file thật, đối chiếu toàn bộ thay đổi với base vì không thể phân biệt chỉnh sửa đồng thời trên cùng file.

### Số đo

| Provider và model | Chế độ | Lượt đo | Input gồm cache | Đã cache | Output |
| --- | --- | ---: | ---: | ---: | ---: |
| Codex GPT-6.2 Sol | Panel | 5 | 172.609 | 156.587 | 902 |
| Codex GPT-6.2 Sol | Headless | 2 | 99.625 | 94.882 | 734 |
| Claude Sonnet 5.5 | Panel | 5 | 578.096 | 509.011 | 1.234 |
| Claude Sonnet 5.5 | Headless | 1 | 12.209 | 9.367 | 160 |

Bao gồm lượt hủy có số đo. Lượt Claude bị từ chối trước khi gọi model có usage unknown. Hai lượt Codex được đọc lại từ rollout theo ID sau khi sửa tiền tố đường dẫn Windows. Trường `promptChars` của pilot chưa tính 44 ký tự nhãn giao việc, mã hiện tại đã cộng phần đó. Lượt nhớ lại không dùng tool sau mở lại có input chưa cache 374 ở Codex và 978 ở Claude. Đây là chi phí của toàn bộ request, không tách được chi phí riêng của Hub. Không dùng bảng để so tốc độ hai provider vì công việc khác nhau. Mức dùng cửa sổ 5 giờ và tuần của Codex từ 65% và 10% lên 76% và 12% qua các snapshot thử. Claude từ 44% và 11% lên 45% và 11%. Có hoạt động khác trên cùng subscription. Dừng gửi Goal Codex khi thấy 76%. Lần `doctor --refresh` cuối không gọi model, trả `WAITING_QUOTA` ở 86% và 14%. Claude vẫn READY ở 45% và 11%.

### Cấu hình và kiểm tra lại

- Mod chung ở `C:\Users\asus\Documents\GITHUB PROJECT\Vmax Agent Hub\bridge`. Hộp thư đã thử ở `C:\Users\asus\Documents\vmax03-1797399316508\hub\bridge`. Profile thử đã chạy `bridge remove` và `bridge install` thành công.
- Chưa bật profile chính vì chưa đạt toàn bộ điều kiện nghiệm thu. Khi đủ điều kiện, từ thư mục Hub chạy `node bin/vmax.mjs bridge paths` rồi `node bin/vmax.mjs bridge install`. Giá trị `CLAUDE_CODE_PLUGIN_DIRS` là thư mục mod ở trên, `VMAX_BRIDGE_DIR` mặc định `C:\Users\asus\.vmax-hub\bridge`. Giữ nguyên thư mục mã đã kiểm tra. Rollback bằng `node bin/vmax.mjs bridge remove` với cùng home. Mở phiên mới khi các cửa sổ đã rảnh. Không ép reload.
- Trước khi đổi phiên bản extension, chạy `npm test` và `node --test poc/native/bridge.test.mjs`. Tạo repo tin cậy riêng, đăng ký `native:true, panel:true` và profile tách biệt. Thử `session new`, `session list`, sau đó `goal submit` một brief research đọc một marker. Kiểm tra hình ảnh prompt, tool, kết quả, số lần xuất hiện key và quota. Đóng rồi mở lại bằng `session open`. Giao Goal thứ hai hỏi lại marker không dùng tool. Nếu metadata, API hay proof thay đổi, chờ kiểm tra, không tự chuyển sang inference khác.
- Sau pilot đã tăng kiểm tra với binding sai workspace, bảo vệ ignored files, xử lý trạng thái chờ và phân trang history. Đã thử API phân trang trên dữ liệu thật, kiểm tra lại bằng test offline. Chưa chạy lại toàn bộ chuỗi live trên đúng bản cuối.
