# VMax Agent Hub 0.4: báo cáo nghiệm thu

**Phán quyết: PARTIAL.** Hub chạy được, an toàn với quota và billing, giữ được việc qua reboot, và đã bật cho profile VS Code chính. Chưa thể gọi là READY vì ba lý do: giao việc vào panel Codex hỏng với extension Codex hiện tại, giám khảo mù vẫn thích bài Claude làm trực tiếp trên hai đề trình bày, và chưa có lượt nghiệm thu bằng chính ChatGPT trong hội thoại mới trên bản 0.4.

Ngày 19/12/2026. Bàn giao 0.3 ở `git show 8cc0783:HANDOFF.md`.

## 1. Đã làm được gì

| Phần | Trạng thái | Bằng chứng |
| --- | --- | --- |
| Test tự động | 87/87 `npm test`, 6/6 `poc/native/bridge.test.mjs` trên commit cuối | chạy lại bằng hai lệnh đó |
| Panel Claude (Claude Code 2.1.352) | Giao việc, hiện hộp duyệt quyền trong panel, hủy khi đang chờ duyệt: STOPPING rồi CANCELLED, lệnh chưa chạy | [xong](evidence/panel/claude-2.1.352-done.png), [hủy](evidence/panel/claude-2.1.352-cancel.png) |
| Panel Codex (extension 26.1215, codex-cli 0.179) | **Hỏng do provider.** Panel hiện đúng thread nhưng không nhận lượt Hub xếp hàng. Hub phát hiện sau mỗi lần, gỡ khỏi hàng đợi, không tính lượt gọi, chờ ở `WAITING_SESSION`. Hủy từ trạng thái này về CANCELLED trong khoảng 4 giây | goal thử `73f19210490848f3` |
| Chạy nền (headless) Claude và Codex | Toàn bộ benchmark chạy qua đường này | [benchmark](evidence/benchmark-0.4.json) |
| Khôi phục sau reboot thật | Lượt 3 của h6 tiếp tục đúng phiên, không lặp, đạt 18/18 | `bench/README.md`, mục 16/12 20:18 |
| Quota gate, subscription-only | Dừng ở 80%, đọc lại khi không đọc được quota, không bao giờ gửi khi chưa xác minh. Chờ quota không còn tính vào trần thời gian | test `gate`, `integration` |
| Tách "đã làm xong" khỏi "lỗi kết nối" | `work` trong báo cáo goal, `goal skip-review` khi chỉ còn review chờ | test `integration` |
| Cầu nối Claude trong profile chính | Đã bật, chỉ thêm `claudeCode.environmentVariables`, 20 mục khác giữ nguyên. Không reload cửa sổ nào | mục 5 |
| ChatGPT gọi CLI | Desktop Commander chạy `vmax.mjs guide routing` trên máy này, trả bản 0.4.0 và quota mới | mục 5 |

## 2. Benchmark

Giao thức, nhánh, đề và mọi thay đổi sau khi khóa ở [bench/README.md](bench/README.md). Tất cả dùng Sonnet 5.5 hoặc GPT-6.2 Sol, effort medium, subscription, không phát sinh phí. Tái lập: `node bench/summarize.mjs evidence/benchmark-0.4.json` rồi `node bench/analyze.mjs`. Chi phí dưới đây là trọng số theo bảng giá công bố để so sánh, không phải tiền đã trả. Token Claude và Codex không bao giờ cộng với nhau.

### 2.1 Claude qua Hub so với Claude trực tiếp (9 cặp, h1 đến h6)

- Kiểm tra ẩn: Hub tốt hơn 2, bằng 6, kém 1.
- Input -29%, output -4%, chi phí -14%, thời gian +11%. Cặp h5 thứ hai có cả bản sửa ở `c86f5aa`, nên chi phí của Hub trên đề đó tăng lên ngang bài trực tiếp.
- Giám khảo mù, 2 provider, đổi thứ tự (4 phiếu mỗi đề): h2 Claude trực tiếp thắng 4/4, h3 chia 2/2, h5 Claude trực tiếp thắng 4/4.

Kết luận: Hub giữ được phần kiểm tra được bằng máy và rẻ hơn. Chất lượng trình bày theo giám khảo thì thấp hơn trên h2 và h5. Một nguyên nhân đã tìm ra: prompt của Hub cấm thư mục ngoài project, nên Claude không tự render và xem slide như khi chạy trực tiếp. Đã sửa ở `c86f5aa`, sandbox vẫn giữ nguyên. Lượt h5 sau khi sửa xem 12 ảnh và đạt 18/18 kiểm tra ẩn, nhưng vẫn thua 4/4 trước Claude trực tiếp lượt 1. Một lượt Claude trực tiếp mới (`claude.2`) chỉ đạt 16/18 kiểm tra ẩn (một slide bị cắt, chữ nhỏ) nhưng vẫn thắng 4/4 trước lượt Hub đã sửa. Trên h5, Claude trực tiếp thắng 12 trên 12 phiếu ở ba lần so. Các giám khảo nêu cùng một kiểu khác biệt: bài trực tiếp mở bằng khuyến nghị và con số lớn, có bảng cách tính, đối chiếu nhiều cách tính hoàn hàng và chốt việc cần duyệt. Giả thuyết chưa kiểm chứng: phần khung của Hub trong prompt (giới hạn phạm vi, yêu cầu báo cáo ngắn) làm agent làm gọn hơn mức người đọc cần. Cách kiểm tra: so prompt Hub đầy đủ với prompt chỉ có yêu cầu gốc trên một đề trình bày chưa dùng, mỗi bên ít nhất 2 lượt, chấm mù.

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
- Cho agent ghi nháp vào thư mục tạm và tự xem kết quả trực quan (`c86f5aa`): khôi phục một năng lực, chưa chứng minh được là tăng chất lượng.
- Dọn tiến trình và thư mục của `doctor --refresh` (`8cc0783`).
- Panel Codex chỉ nhận model trong danh sách subscription.

Bỏ hoặc không khuyến nghị:
- Review cùng model cho việc thường. Hướng dẫn v2 chỉ dùng review khi sai sót khó đảo ngược và check chưa phủ.
- Chia A rồi B mặc định. Chỉ chia khi người dùng yêu cầu hoặc kết quả phần đầu quyết định phần sau.
- QuickJS checker cũ đã bỏ từ trước.

## 4. Lỗi và giới hạn còn mở

1. Panel Codex 26.1215 không nhận lượt từ Hub. Tạm thời dùng Codex chạy nền (`panel:false`) hoặc panel Claude. Không có cách được hỗ trợ để ép panel nhận lượt, nên không vá.
2. Model mặc định mới của panel Codex là GPT-6.3 Astra. Trước đây Hub chấp nhận model của phiên Codex đang mở nếu brief không chỉ định, kể cả model ngoài danh sách subscription. Đã sửa để Hub chờ và nêu lý do, giống panel Claude. Chưa xác minh Astra nằm trong subscription, nên chưa thêm vào danh sách.
3. Khoảng cách chất lượng trình bày so với Claude trực tiếp (mục 2.1).
4. Bộ đếm `calls` vẫn ghi 1 khi lượt đã bị gỡ khỏi hàng đợi trước khi chạy. Chỉ là số hiển thị, quota không bị dùng.
5. `session new --provider claude` báo không tìm thấy panel mới khi cửa sổ đã có sẵn một tab Claude mới. `session bind` với ID từ `session list` vẫn dùng được.
6. Bộ chấm h3 yêu cầu ít nhất 5 test, chặt hơn đề. Giữ vì đã khóa.

## 5. Cấu hình đã bật trên máy

- `C:\Users\asus\AppData\Roaming\Code\User\settings.json` (profile mặc định, mọi cửa sổ đang dùng profile này) có thêm:
  - `CLAUDE_CODE_PLUGIN_DIRS` = `C:\Users\asus\Documents\GITHUB PROJECT\Vmax Agent Hub\bridge`
  - `VMAX_BRIDGE_DIR` = `C:\Users\asus\.vmax-hub\bridge`
- Bản sao trước khi sửa: `C:\Users\asus\.vmax-hub\vscode-settings-before-bridge-20261219.json`. Gỡ bằng `node bin/vmax.mjs bridge remove`, hoặc chép lại bản sao.
- Chỉ phiên Claude mở sau thời điểm này mới nạp cầu nối. Không cần reload cửa sổ đang chạy agent. Không đổi hay di chuyển thư mục Hub, vì cầu nối trỏ vào thư mục `bridge` của nó.

## 6. Việc người dùng cần làm để đóng phần còn thiếu

1. Mở hội thoại ChatGPT mới có Desktop Commander, nói: "Đọc `C:\Users\asus\Documents\GITHUB PROJECT\Vmax Agent Hub\README_FOR_CHATGPT.md` rồi cho tôi biết trạng thái Hub". Đạt nếu ChatGPT tự chạy `guide` và báo quota mà không cần thêm hướng dẫn.
2. Giao một việc nhỏ trên một repo thử. Đạt nếu goal tới COMPLETED và ChatGPT tóm tắt đúng `work` trong báo cáo.
3. Khi extension Codex cập nhật, chạy `doctor --refresh` và thử lại một goal panel Codex trên repo thử.

## 7. Sai sót của tôi trong đợt này

Ngày 19/12 khoảng 01:32, tôi chạy `session open alpha --provider codex` thiếu `--profile`, làm VS Code chính của bạn mở thêm một cửa sổ "alpha" của repo thử. Không có prompt nào được gửi. Tôi đã tạm dừng goal và đóng đúng cửa sổ đó qua UI Automation, không đọc tiêu đề cửa sổ khác. Ngoài ra, ảnh chụp cửa sổ thử có lúc hiện tên các cuộc chat Codex thật của bạn (do mọi profile dùng chung `~/.codex`), tôi đã xóa ngay, không lưu làm bằng chứng.

Bảng ghi giao thức từng sai về phiên bản hướng dẫn dùng cho các lượt `hub`. Đã đính chính trong `bench/README.md`.

## 8. Dọn dẹp

Đã xóa: bản VS Code thử (951 MB), các extension chép vào profile thử, thư mục `doctor-*` cũ ở cả ba home, thư mục probe. Giữ lại để tái lập: `C:\Users\asus\Documents\vmax04\bench` (sản phẩm từng lượt và ảnh chấm), `vmax04\routing`, `vmax04\frozen`, profile thử `vmax03-1797399316508` (repo `alpha`, `beta`, hub thử) và `vmax-pilot02-1797392315511` của Agent B (1,3 MB). Có thể xóa hai thư mục cuối khi không cần chạy lại thử nghiệm panel.
