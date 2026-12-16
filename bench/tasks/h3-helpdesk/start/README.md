# Helpdesk nội bộ

Node 24, không cài thêm gói nào (có thể dùng `node:sqlite`). `npm start` chạy server, đọc `PORT` (mặc định 4180) và `DATA_DIR` (mặc định `./data`).

Tài khoản tạo sẵn khi dữ liệu trống, mật khẩu đều là `demo1234`: `lan`, `minh` (nhân viên, role `staff`), `tuan`, `ha` (kỹ thuật, role `agent`).

## API

Mọi lỗi trả `{"error": "..."}`. Trừ đăng nhập, gọi khi chưa đăng nhập trả 401. Phiên lưu bằng cookie.

| Gọi | Quy tắc |
| --- | --- |
| `POST /api/login {username, password}` | 200 `{username, role}`, sai thì 401 |
| `POST /api/logout` | 204, phiên cũ hết hiệu lực ở server |
| `GET /api/me` | `{username, role}` |
| `POST /api/tickets {title, description, priority}` | 201 ticket. `title` 3 đến 120 ký tự sau khi bỏ khoảng trắng, `description` tối đa 5000, `priority` là `low`, `normal`, `high`. Sai thì 400 |
| `GET /api/tickets?status=&q=` | `{items: [ticket]}`, mới nhất trước. `staff` chỉ thấy ticket của mình, `agent` thấy tất cả. `q` tìm trong title, không phân biệt hoa thường kể cả tiếng Việt |
| `GET /api/tickets/:id` | ticket kèm `comments: [{author, body, createdAt}]`. Không có quyền thì trả 404 |
| `PATCH /api/tickets/:id {version, status?, assignee?, priority?}` | chỉ `agent`, `staff` nhận 403. `version` khác bản hiện tại thì 409. `assignee` là username của agent hoặc null |
| `POST /api/tickets/:id/comments {body}` | 201, người tạo ticket hoặc agent. Nội dung trống thì 400, ticket `closed` thì 409 |

`ticket = {id, title, description, priority, status, author, assignee, version, createdAt, updatedAt}`. `status` đi theo `open` sang `in_progress` sang `resolved` sang `closed`, riêng `resolved` được mở lại về `in_progress`; bước khác trả 409. Ticket mới có `version` bằng 1 và tăng 1 sau mỗi PATCH thành công.
