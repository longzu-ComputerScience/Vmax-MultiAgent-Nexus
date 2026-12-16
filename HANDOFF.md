# Bàn giao cho Agent B: phiên native, Hub 0.3

**Agent A, 16/12/2026.** Bắt đầu từ `0075a81`. `src/` chưa đổi. Đọc [RESEARCH.md mục 11](RESEARCH.md) để biết bằng chứng, [phần cuối ARCHITECTURE.md](ARCHITECTURE.md) để biết thiết kế, và [poc/native](poc/native) để lấy mã đã chạy. Bàn giao 0.2 cùng các việc nghiệm thu còn mở nằm ở `git show 0075a81:HANDOFF.md`.

**Kết quả cần có:** ChatGPT gửi Goal, việc chạy trong đúng phiên Codex hoặc Claude của VS Code, người dùng xem trực tiếp, Hub vẫn kiểm chứng và commit như 0.2. Headless vẫn dùng được khi không cần xem.

## Đã có trong PoC

| File | Nội dung |
| --- | --- |
| [codex-thread.mjs](poc/native/codex-thread.mjs) | Client app-server không gọi model: xếp hàng, xem, hủy, đọc, tạo, fork, xác định ai giữ phiên |
| [vmax-bridge](poc/native/vmax-bridge/hooks/register.js) | Mod Claude: nhận việc, kiểm tra quyền, ghi receipt |
| [claude-bridge.mjs](poc/native/claude-bridge.mjs) | Phía Hub của hộp thư |
| [bridge.test.mjs](poc/native/bridge.test.mjs) | 6 test offline với Claude Code giả lập. Không thay cho nghiệm thu live |

## Thứ tự làm

**1. Sửa cổng Claude của 0.2.** Claude 2.1.347 đôi khi phát thêm sự kiện `system/ui_invalidate` trước `init`. `preflightClaude` ném lỗi và báo BLOCKED dù billing hợp lệ. Đã gặp một lần, lần chạy sau không gặp. Bỏ qua sự kiện `system` có subtype lạ, giữ nguyên yêu cầu với `init`, usage và result. Thêm test có và không có sự kiện này.

**2. Đưa giao việc vào adapter.** Thêm một module, ví dụ `src/panel.ts`, có cùng chữ ký với `infer` và trả về `Turn`. Runner, verifier và publish giữ nguyên. Claude trả kết quả và usage trong receipt. Codex trả kết quả qua `thread/read`, nhưng app-server không trả usage theo lượt cho tiến trình không giữ phiên. PoC đọc `token_count` trong file rollout để đo, đây là định dạng nội bộ. Khi không đọc được thì ghi `null`, và nới điều kiện `incomplete result` của runner cho riêng lượt panel. Lượt trong panel có thể dừng để hỏi người dùng, nên không tính thời gian chờ đó là treo.

**3. Liên kết phiên.** `user_version=3`, bảng `bindings`, có backup như lần trước. CLI: `session list P`, `session bind P ID`, `session unbind P`. Brief thêm `surface: auto | panel | headless`. Trạng thái mới `WAITING_SESSION` khi cần người dùng mở hoặc chọn phiên. Daemon kiểm tra lại với khoảng cách tăng dần, không gọi model.

**4. Phiên mới và worktree.** Làm theo bảng "Nơi ghi". Chuyển Codex headless từ `exec` sang app-server để phiên hiện trong lịch sử. Giữ `claude -p` cho việc nền và review.

**5. Báo cáo cuối.** Prompt 0.2 bắt agent trả JSON, khó đọc trong panel. Với panel, cho phép văn bản thường và một dòng cuối `VMAX: done | blocked | needs_user`. Thiếu dòng này thì hỏi người dùng, không tự coi là xong. Nội dung người dùng gõ thêm giữa lượt là hợp lệ.

**6. Làm trong checkout của người dùng.** Làm sau cùng, mặc định tắt.

## Quy tắc không được bỏ

- Chạy cổng quota ngay trước khi giao. Việc chưa được nhận phải có hạn và bị xóa khi hết hạn, để không chạy lúc không ai chờ.
- Đếm số request thật khi kiểm tra "không inference". Không tin vào receipt.
- Codex: đóng server tạo thread trước khi xếp hàng. Nếu khóa không còn trong hàng đợi và cũng không có lượt tương ứng sau 15 giây thì coi là mất. Chỉ khi đó mới gửi lại.
- Codex: chỉ gọi `thread/start` quyền ghi khi repo đã được người dùng tin cậy. So hash `~/.codex/config.toml` trước và sau trong test.
- Claude: không `--resume` phiên đang mở. Kiểm tra `claude agents --json` ngay trước khi chạy headless.
- Claude: mod chỉ có hiệu lực với phiên mở sau khi bật. Phiên đang mở phải tải lại cửa sổ.
- Hủy lượt Claude có thể để lại lệnh shell chạy nền. Sau khi hủy, chờ cây file ổn định rồi mới kiểm tra hoặc xóa worktree.
- Hộp thư là đường đưa lệnh vào agent. Đặt trong Hub home của người dùng, từ chối thư mục liên kết, không để trong repo.
- Mở đúng cửa sổ trước khi gửi link. Claude cần cửa sổ của worktree, dùng `code <thư mục>` rồi mới mở link.

## Nghiệm thu

Chạy trên repo tạm và VS Code tách riêng như PoC, cho cả hai provider:

1. Tám kịch bản ở mục 11.2 qua `vmax goal submit`, có ảnh lúc lượt đang chạy.
2. Giết runner và daemon giữa lượt, khởi động lại: một lượt, một commit.
3. Gửi lại cùng key khi việc đang chờ, đang chạy và đã xong: không thêm request.
4. Phiên Full access, phiên `bypassPermissions`, model ngoài danh sách: 0 request, có lý do.
5. Checkout có thay đổi chưa commit và file untracked: hash không đổi sau Goal.
6. Bổ sung phần còn thiếu của PoC: hộp hỏi quyền Codex, dừng lượt Codex từ Hub, phiên có lịch sử dài.
7. `npm test` cũ và `node --test poc/native/bridge.test.mjs` đều đạt. Chuyển test này vào `test/` khi mã vào `src/`.

## Cần người dùng quyết định

- **Bật mod Claude.** Thêm hai biến `CLAUDE_CODE_PLUGIN_DIRS` và `VMAX_BRIDGE_DIR` vào setting `claudeCode.environmentVariables` của VS Code. PoC chỉ làm việc này trong profile tách riêng. Không bật thì Claude chạy headless như 0.2.
- Xác nhận mở link của hai extension ở lần đầu.
- Phiên nào gắn với từng project, và project nào được phép sửa trực tiếp trong checkout.

## Rủi ro còn lại

Hàng đợi Codex là API experimental, link mở thread của Codex không có tài liệu, và Mods còn mới. Mỗi lần extension cập nhật phải chạy lại kịch bản 1 và 2. Nếu kiểm tra phiên bản hoặc lệnh giao việc thất bại, Hub chuyển sang `WAITING_SESSION`, không tự chạy headless trong một phiên đang mở.
