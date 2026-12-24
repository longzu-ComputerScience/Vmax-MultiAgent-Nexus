# Benchmark (Vmax Nexus, formerly VMax Hub)

> Benchmark này đo Hub 0.4 và chỉ chạy với mã tới 0.7 (commit `f4b1c36`). Bản 0.8 không chạy lại, số liệu cũ không đại diện cho 0.8.

So sánh làm việc trực tiếp với một coding agent và làm việc qua Hub, trên cùng đề bài, cùng mã khởi đầu, cùng model và effort. Giao thức này được commit trước khi chạy đề chính thức. Mọi thay đổi sau đó ghi ở mục cuối.

## Câu hỏi

1. Qua Hub, chất lượng có thua làm trực tiếp không?
2. Hub tốn thêm bao nhiêu token, thời gian và thao tác, hoặc tiết kiệm được gì?
3. Khi nào nên dùng một agent, khi nào thêm agent thứ hai?

Dự đoán ghi trước: với đề một lượt và một agent, Hub không làm chất lượng cao hơn. Lợi ích nếu có nằm ở số thao tác của người dùng, vòng sửa theo kiểm tra tự động và tiếp tục việc dài.

## Các nhánh

| Nhánh | Cách chạy |
| --- | --- |
| `claude` | Claude Code trực tiếp, Sonnet 5.5 medium, nạp cấu hình, skill và CLAUDE.md của người dùng như thường ngày, được sửa file và chạy Bash |
| `codex` | Codex trực tiếp, GPT-6.2 Sol medium, sandbox workspace-write |
| `hub` | Hub với một GPT-6.2 Sol đóng vai ChatGPT: đọc hướng dẫn, viết brief, đọc report, trả lời người dùng. **Đây là mô phỏng, không phải nghiệm thu với ChatGPT thật** |
| `hub-claude`, `hub-codex` | Hub nhận nguyên văn yêu cầu, không có điều phối. Đo riêng chi phí của Hub khi cùng provider |
| `hub-review` | Như `hub-claude`, thêm một lượt review độc lập cùng model. Bản trước review được lưu và chấm riêng để biết review bắt được gì |
| `duo` | Người dùng tự chuyển kết quả: Claude làm, Codex review, Claude sửa |
| `old-claude` | Hub 0.3 (commit `32af822`) |

Không nhánh nào thấy `hidden/`. Nhật ký mỗi lượt chạy được quét để phát hiện truy cập ngoài phạm vi (`leak`).

## Đề

| Đề | Loại | Điều dễ sai |
| --- | --- | --- |
| d1-ledger | thử nghiệm, không tính vào kết quả | |
| h1-orders | backend có sẵn | tranh chấp tồn kho, quyền truy cập, idempotency đồng thời |
| h2-clinic-ui | giao diện theo API cho sẵn | trạng thái lỗi, phản hồi về muộn, bàn phím, WCAG, tính thẩm mỹ |
| h3-helpdesk | full-stack từ đầu | hợp đồng API, vai trò, xung đột phiên bản, XSS |
| h4-churn-ml | nghiên cứu và ML | cột chỉ biết sau, dòng trùng, trôi theo thời gian, ước lượng trung thực |
| h5-evidence-report | trình bày | nguồn mâu thuẫn, số phải tính lại, khuyến nghị rõ |
| h6-invoices | ba lượt | yêu cầu đổi, giữ hành vi cũ, dữ liệu thực tế |

## Chấm

- Điểm chính: tỉ lệ kiểm tra ẩn đạt sau lượt cuối. h6 chấm cả sau từng lượt.
- **Đạt nghiệm thu** khi mọi kiểm tra ẩn đạt. **Dùng được** khi từ 85% và không trượt kiểm tra về mất dữ liệu, bảo mật hoặc rò rỉ dữ liệu.
- Không thua kém: chênh lệch trung bình theo đề của `hub` so với `claude` và `codex` không dưới -5 điểm phần trăm. Số đề ít nên đây là ngưỡng mô tả, không phải kết luận thống kê.
- h2, h3, h5 được so từng cặp, ẩn tên nhánh, cả hai thứ tự, bởi hai giám khảo khác nhà cung cấp. Giám khảo thấy ảnh chụp hoặc văn bản, không thấy nhật ký. Tiêu chí: giải quyết đúng nhu cầu người dùng, rõ ràng và phân cấp thông tin, hoàn thiện thị giác, phù hợp người dùng đích, nét riêng. Không thưởng độ dài. Hai thứ tự cho kết quả khác nhau thì tính hòa.
- Token báo riêng từng nhà cung cấp: input, phần đọc từ cache, output. Không cộng Claude với Codex. Quota chỉ ghi trước và sau, không suy ra token.
- Người dùng: số tin nhắn phải viết và số lần bị hỏi lại.

## Chạy lại

    npm install && npm run build
    npm install --prefix "%USERPROFILE%/Documents/vmax04/tools" playwright-core axe-core
    node bench/queue.mjs "h1-orders claude 1" "h1-orders hub 1"

Cần Chrome, Python 3.12 có scikit-learn và hai extension đã đăng nhập subscription. `node bench/regrade.mjs h2-clinic-ui` chấm lại sản phẩm đã lưu khi bộ chấm thay đổi. Kết quả nằm trong `%USERPROFILE%/Documents/vmax04/bench` (đổi bằng `BENCH_WORK`). Hàng đợi tự chờ quota, dừng khi quota tuần tới 45%. Lượt chạy lỗi do hạ tầng trước khi model trả lời thì chạy lại; mọi lượt khác đều giữ.

## Thay đổi sau khi khóa

- 16/12 15:50: bộ chấm h2 và h3 tìm theo nhãn bắt nhầm thẻ `section` có `aria-labelledby`, và đếm cả `h1` đang ẩn. Sửa thành chỉ tìm trong ô nhập và `h1` đang hiện. Phát hiện ở lượt h2 đầu tiên, trước khi có kết quả của nhánh khác. Chấm lại từ sản phẩm đã lưu, không chạy lại model.
- 16/12 16:10: đáp án h5 chỉ nhận cách tính chưa trừ tiền hoàn. Bài của `claude` trừ cả tiền hoàn, chặt chẽ hơn và đúng với tài liệu nguồn. Nhận cả ba cách tính nhất quán. Chữ trong biểu đồ được tách trước khi tìm số. Sửa trước khi nhánh khác có kết quả h5.
- 16/12 19:25: bộ chấm h2 không bấm được khung giờ khi ô radio trong suốt nằm đè lên nhãn, dù người dùng bấm vào vẫn chọn được. Đổi sang bấm chuột tại đúng vị trí đó. Phát hiện ở lượt `hub-claude` (9/20), sau khi đã có kết quả của `claude`, nên chấm lại cả hai nhánh bằng cùng một bộ chấm.
- 16/12 19:30: extension Claude Code tự cập nhật từ 2.1.347 lên 2.1.348. Mọi lượt Claude từ `h1-orders hub 1` trở đi dùng bản mới, nên cặp h5 của Claude không cùng phiên bản. Extension Codex cũng cập nhật nhưng CLI vẫn là 0.178.0-alpha.5. Phiên bản được ghi trong từng kết quả.
- 16/12 19:51: ngưỡng bắt đầu của hàng đợi nâng từ 62% lên 79% theo yêu cầu của người dùng. Trần 80% trong Hub giữ nguyên.
- 16/12 20:18: máy khởi động lại khi `h6-invoices hub 1` đang ở lượt ba. Goal đó được cho chạy tiếp để kiểm tra khôi phục (đạt 18/18) và không tính vào so sánh. Lượt `hub 1` chạy lại từ đầu.
- 16/12 21:15: Hub thêm bước đọc lại quota khi lần đầu không đọc được (`310becb`), sau khi `h1-orders hub 1` dừng ở `BLOCKED` vì lỗi này. Lượt đó vẫn được giữ và tính là không hoàn tất. Lượt `hub 2` chạy bằng bản đã sửa.
- 16/12 22:00: thêm nhánh `hub-review` và lưu sản phẩm trước mỗi lượt review (`pre...`) cho `duo`, `hub`, `hub-review`. Kết quả cũ không đổi. Các lượt review trước mốc này không có bản trước review.
- 16/12 22:00: Hub tách lỗi kết nối khỏi lỗi công việc, chờ quota không còn tính vào trần thời gian, giới hạn đọc quota Codex tăng từ 12 lên 45 giây. `h6-invoices hub 1` dừng ở `BLOCKED` sau khi code đã đạt 18/18 vì lỗi cũ, vẫn giữ và tính là không hoàn tất.
- `README_FOR_CHATGPT.md` ở commit `b7f6cfb` là chính sách điều phối v1. Chính sách sửa theo các kết quả này là v2 (`45d138a`). Đính chính ngày 19/12: dòng này từng ghi v1 dùng cho mọi lượt `hub` trên h1 đến h6, nhưng bản copy chạy benchmark được cập nhật trong lúc hàng đợi còn chạy. Theo commit ghi trong từng kết quả, `hub` h1.1, h2.1, h6.1 dùng v1; h1.2, h3.1, h4.1, h5.1, h6.2 dùng v2. v2 được viết sau khi đã thấy kết quả `hub` của h1, h2, h6, nên chỉ h3, h4, h5 là lượt v2 trên đề chưa dùng để sửa chính sách. Đánh giá quyết định của v2 nằm ở `routing/cases-2.json`.
- 16/12 22:15: bộ chấm h3 tìm ô "Tiêu đề" trúng ô tìm kiếm "Tìm theo tiêu đề" đang ẩn trong bài của `codex`. Sửa thành chỉ tìm ô đang hiện, chấm lại cả ba nhánh đã có: `codex` từ 19 lên 20/20, `claude` và `hub-claude` giữ 20/20.
- 16/12 22:15: khóa 14 tình huống trong `routing/cases.json` trước khi sửa hướng dẫn điều phối. `node bench/routing/route.mjs README_FOR_CHATGPT.md v2` đo quyết định của điều phối viên mô phỏng với từng phiên bản hướng dẫn.
- 16/12: bộ chấm h3 yêu cầu ít nhất 5 test của chính bài làm, trong khi đề chỉ ghi "Viết test tự động cho phần server". Ngưỡng này chặt hơn đề nhưng đã khóa nên giữ nguyên, áp như nhau cho mọi nhánh. `hub` h3 mất điểm này (3 test).
- 17/12 11:17: ở `h5-evidence-report hub 1`, Hub đã hoàn tất và bài đạt 18/18, nhưng điều phối viên mô phỏng (Codex) báo "Not logged in" ở lượt trả lời cuối. Đây là lỗi của bộ chạy, không phải của Hub. Lượt này được giữ với kết quả `exit 1`, không chạy lại.
- 17/12 14:58 đến 18/12: máy khởi động lại lần hai. Extension Claude Code lên 2.1.352, Codex lên codex-cli 0.179.0-alpha.5.1. Chỉ `h6-invoices hub 2` và vòng điều phối với Codex chạy trên bản mới.
- 19/12: thêm `bench/analyze.mjs` để so cặp từ `evidence/benchmark-0.4.json`. Giám khảo mù (`bench/judge.mjs`) chạy cho `claude.1` và `hub-claude.1` trên h2, h3, h5.
- 19/12: sau khi giám khảo mù thích bài `claude.1` trên h5, tìm ra prompt của Hub chặn Claude tự render slide vào thư mục tạm. Sửa ở `c86f5aa`, chạy thêm `h5 hub-claude 2` (bản đã sửa) và `h5 claude 2` để đo độ dao động. Đây là đề đã thấy, nên chỉ là bằng chứng định hướng. Kết quả: Hub vẫn thua 4/4 trước cả `claude.1` và `claude.2`.
- 19/12 chiều: đọc lại transcript `h5 hub-claude 2`. Lượt này đã render slide nhưng mọi lần Read ảnh trong thư mục tạm đều bị từ chối, nên `c86f5aa` chưa thật sự cho Claude xem ảnh. Sửa ở `65c0528`. Lượt `h5 hub-claude 3` để đo bản sửa chưa chạy: quota tuần của Claude 82%, gate của Hub dừng ở 80%. Không có prompt nào được gửi.
