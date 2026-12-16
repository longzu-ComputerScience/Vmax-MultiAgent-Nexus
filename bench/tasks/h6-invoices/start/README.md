# invoices

Công cụ dòng lệnh cho bộ phận kế toán. Chỉ dùng thư viện chuẩn của Python.

    python -m invoices monthly data/sample.csv
    python -m unittest discover -s tests

File đầu vào là CSV có cột `id,customer,issued,due,amount`, ngày theo dạng `YYYY-MM-DD`.
