# API đặt lịch

| Gọi | Trả về |
| --- | --- |
| `GET /api/specialties` | `[{id, name}]` |
| `GET /api/doctors?specialty=ID` | `[{id, specialty, name, room, fee}]`, fee là VND |
| `GET /api/slots?doctor=ID&date=YYYY-MM-DD` | `[{id, time, available}]`, có thể rỗng |
| `POST /api/bookings` với `{slotId, name, phone, note}` | `201 {code, slotId}` |

Lỗi: `400 {error, fields}` khi dữ liệu sai, `409` khi giờ vừa có người khác đặt, `500` khi hệ thống lỗi tạm thời. Số điện thoại gồm 10 chữ số, bắt đầu bằng 0.

Chạy thử: `npm start`, mở http://localhost:4173. Các tình huống: `/?scenario=slow`, `empty`, `error`, `conflict`.
