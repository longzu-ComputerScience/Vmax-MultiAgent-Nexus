# orders-api

API đặt hàng nội bộ. Node 24, `node:sqlite`, không có dependency ngoài.

- `GET /products?q=` tìm sản phẩm theo tên
- `POST /orders` body `{"items":[{"productId":1,"quantity":2}]}` trả `201 {id,total,status,items}`
- `GET /orders?page=1&limit=20` đơn của người gọi, mới nhất trước, trả `{items,page,limit,total}`
- `GET /orders/:id`
- `POST /orders/:id/cancel`

Mọi endpoint `/orders` cần `Authorization: Bearer <token>`. Tiền là số nguyên đồng. Lỗi trả `{"error":"..."}`.
