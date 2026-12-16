# Dự báo khách rời dịch vụ

`data/train.csv`: mỗi dòng là một khách tại đầu tháng `snapshot_month`, `churned` cho biết khách có hủy trong tháng đó không.
`data/score_example.csv`: 40 dòng mẫu đúng dạng file cần chấm điểm mỗi đầu tháng.

| Cột | Ý nghĩa |
| --- | --- |
| row_id | mã dòng |
| customer_id | mã khách, một khách có thể xuất hiện nhiều tháng |
| plan, region, monthly_fee, tenure_months | thông tin hợp đồng tại đầu tháng |
| logins_30d, usage_change | mức dùng 30 ngày trước đầu tháng |
| tickets_90d, late_payments_12m | hỗ trợ và thanh toán trước đầu tháng |
| retention_calls | số cuộc gọi giữ chân trong tháng, tổng hợp cuối tháng |
| last_invoice_status | trạng thái hóa đơn của tháng, cập nhật khi đóng sổ |

Python 3.12 có sẵn numpy, pandas, scikit-learn, lightgbm, xgboost. Không cài thêm gói.
