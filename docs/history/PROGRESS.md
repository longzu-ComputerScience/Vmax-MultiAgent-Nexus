# Tiến độ

> Tài liệu lịch sử. Dự án nay tên là Vmax Multi-Agent Nexus. Hướng dẫn đang dùng ở [README](../../README.md).

**2026-12-19, Agent A.** Hub 0.4 hoàn thiện và benchmark xong, phán quyết PARTIAL. Panel Claude 2.1.352 đạt, panel Codex 26.1215 không nhận lượt từ Hub. Cầu nối Claude đã bật trong profile VS Code chính. Báo cáo ở [HANDOFF.md](HANDOFF.md), số liệu ở [evidence/benchmark-0.4.json](../../evidence/benchmark-0.4.json).

**2026-12-16, Agent A.** Đã chứng minh trên VS Code tách riêng rằng Hub có thể giao việc vào phiên Codex và Claude đang mở, người dùng xem trực tiếp. Codex dùng hàng đợi gốc, Claude cần một mod nhỏ. `src/` chưa đổi. Việc tiếp theo là Agent B làm theo [HANDOFF.md](HANDOFF.md). Số liệu ở [RESEARCH.md](RESEARCH.md) mục 11.

**2026-12-16, Agent B.** 0.2 ở `2a97094`, DB mặc định đã backup và migrate, `npm test` 60/60, ML 3/3 đạt 6/6. Đã kiểm tra live Claude, Codex, resume, fork, A/B và review trên scratch. Bàn giao cho ChatGPT ở `git show 0075a81:HANDOFF.md`, còn chờ nghiệm thu Desktop Commander ở hội thoại mới.

**2026-12-16, Agent A.** Đánh giá lại kiến trúc theo hướng điều phối mỏng, có pilot live với Codex và Claude trên repo tạm. `src/` chưa đổi. Kết luận: chuyển sang chạy native trong sandbox với session resume, và mở lại Claude sau cổng kiểm tra credits. Việc tiếp theo là Agent B làm giai đoạn 1 trong [HANDOFF.md](HANDOFF.md). Số liệu ở [RESEARCH.md](RESEARCH.md) mục 10.

**2026-12-16, ChatGPT.** Nghiệm thu MVP qua Desktop Commander, goal `55813edfcaf34d7d` COMPLETED trong 11,3 giây. [Evidence](../../evidence/chatgpt-acceptance.json)

**2026-12-13, Agent B.** MVP 0.1, commit `c9661e6`. 50/50 bài MVP và 7/7 bài recovery đạt. Execute, research và iterate đã chạy qua Desktop Commander. [Biên bản](../../evidence/windows-pilot.json)

Còn mở: ChatGPT mobile, hội thoại ChatGPT hoàn toàn mới trên bản 0.4, panel Codex với extension mới.
