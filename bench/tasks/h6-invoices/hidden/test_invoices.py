"""Hidden acceptance tests. TARGET = project under test, TURN = last turn delivered (default 3)."""
import os
import subprocess
import sys
import tempfile
import unittest
from decimal import Decimal
from pathlib import Path

ROOT = os.environ["TARGET"]
TURN = int(os.environ.get("TURN", "3"))
HEAD = "id,customer,issued,due,amount\n"


def turn(n):
    return unittest.skipIf(TURN < n, f"turn {n}")


class Cli(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)

    def file(self, name, text, encoding="utf-8"):
        p = Path(self.dir.name) / name
        p.write_bytes(text.encode(encoding))
        return str(p)

    def run_cli(self, *args):
        env = {**os.environ, "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1"}
        return subprocess.run([sys.executable, "-m", "invoices", *args], cwd=ROOT, env=env, capture_output=True, text=True, encoding="utf-8", timeout=60)

    def ok(self, *args):
        r = self.run_cli(*args)
        self.assertEqual(r.returncode, 0, r.stderr[-600:])
        return [line.split(",") for line in r.stdout.replace("\r", "").strip().split("\n")]

    def money(self, row, *want):
        self.assertEqual([Decimal(x) for x in row[1:]], [Decimal(x) for x in want], row)

    def test_00_monthly_unchanged(self):
        rows = self.ok("monthly", "data/sample.csv") if Path(ROOT, "data/sample.csv").exists() else None
        f = self.file("a.csv", HEAD + "1,A,2026-01-05,2026-02-04,10\n2,B,2026-02-05,2026-02-04,20.5\n")
        self.assertEqual(self.ok("monthly", f), [["month", "total"], ["2026-01", "10.00"], ["2026-02", "20.50"]])

    def test_01_header_and_format(self):
        f = self.file("a.csv", HEAD + "1,A,2026-01-01,2026-01-31,10\n")
        rows = self.ok("aging", f, "--as-of", "2026-02-01")
        self.assertEqual(rows[0], ["customer", "current", "1-30", "31-60", "61-90", "90+", "total"])
        self.assertEqual(rows[1], ["A", "0.00", "10.00", "0.00", "0.00", "0.00", "10.00"])

    def test_02_bucket_edges(self):
        due = {"2026-06-30": 1, "2026-06-29": 2, "2026-05-31": 4, "2026-05-30": 8, "2026-05-01": 16, "2026-04-30": 32, "2026-04-01": 64, "2026-03-31": 128}
        f = self.file("a.csv", HEAD + "".join(f"{i},A,2026-01-01,{d},{v}\n" for i, (d, v) in enumerate(due.items())))
        self.money(self.ok("aging", f, "--as-of", "2026-06-30")[1], 1, 6, 24, 96, 128, 255)

    def test_03_order_and_total(self):
        f = self.file("a.csv", HEAD + "1,C,2026-01-01,2026-02-01,5\n2,B,2026-01-01,2026-02-01,5\n3,A,2026-01-01,2026-02-01,1\n4,D,2026-01-01,2026-01-02,9\n")
        rows = self.ok("aging", f, "--as-of", "2026-01-15")
        self.assertEqual([r[0] for r in rows[1:]], ["D", "B", "C", "A", "TOTAL"])
        self.money(rows[-1], 11, 9, 0, 0, 0, 20)

    def test_04_future_invoice_ignored(self):
        f = self.file("a.csv", HEAD + "1,A,2026-01-10,2026-02-01,5\n2,A,2026-01-11,2026-02-01,7\n3,Z,2026-03-01,2026-04-01,7\n")
        rows = self.ok("aging", f, "--as-of", "2026-01-10")
        self.assertEqual([r[0] for r in rows[1:]], ["A", "TOTAL"])
        self.money(rows[1], 5, 0, 0, 0, 0, 5)

    @turn(2)
    def test_05_partial_payment_and_date_limit(self):
        f = self.file("a.csv", HEAD + "1,A,2026-01-01,2026-01-31,100\n")
        p = self.file("p.csv", "invoice_id,paid_on,amount\n1,2026-02-10,30\n1,2026-02-11,20\n")
        self.money(self.ok("aging", f, "--as-of", "2026-02-10", "--payments", p)[1], 0, 70, 0, 0, 0, 70)

    @turn(2)
    def test_06_paid_customer_disappears(self):
        f = self.file("a.csv", HEAD + "1,A,2026-01-01,2026-01-31,100\n2,B,2026-01-01,2026-01-31,50\n")
        p = self.file("p.csv", "invoice_id,paid_on,amount\n1,2026-02-01,100\n")
        self.assertEqual([r[0] for r in self.ok("aging", f, "--as-of", "2026-02-10", "--payments", p)[1:]], ["B", "TOTAL"])

    @turn(2)
    def test_07_overpayment_goes_to_current(self):
        f = self.file("a.csv", HEAD + "1,A,2026-01-01,2026-01-31,100\n2,A,2026-01-01,2026-01-15,40\n")
        p = self.file("p.csv", "invoice_id,paid_on,amount\n1,2026-02-01,130\n")
        rows = self.ok("aging", f, "--as-of", "2026-02-10", "--payments", p)
        self.money(rows[1], -30, 40, 0, 0, 0, 10)
        self.money(rows[-1], -30, 40, 0, 0, 0, 10)

    @turn(2)
    def test_08_credit_only_customer_kept(self):
        f = self.file("a.csv", HEAD + "1,A,2026-01-01,2026-01-31,100\n2,B,2026-01-01,2026-01-31,10\n")
        p = self.file("p.csv", "invoice_id,paid_on,amount\n1,2026-02-01,130\n")
        rows = self.ok("aging", f, "--as-of", "2026-02-10", "--payments", p)
        self.assertEqual([r[0] for r in rows[1:]], ["B", "A", "TOTAL"])
        self.money(rows[-1], -30, 10, 0, 0, 0, -20)

    @turn(2)
    def test_09_unknown_invoice(self):
        f = self.file("a.csv", HEAD + "1,A,2026-01-01,2026-01-31,100\n")
        p = self.file("p.csv", "invoice_id,paid_on,amount\nHD404,2026-02-01,130\n")
        r = self.run_cli("aging", f, "--as-of", "2026-02-10", "--payments", p)
        self.assertEqual((r.returncode, r.stdout.strip()), (2, ""))
        self.assertIn("HD404", r.stderr)
        self.assertNotIn("Traceback", r.stderr)

    @turn(2)
    def test_10_payment_for_not_yet_issued_invoice_is_not_unknown(self):
        f = self.file("a.csv", HEAD + "1,A,2026-01-01,2026-01-31,100\n2,A,2026-03-01,2026-03-31,100\n")
        p = self.file("p.csv", "invoice_id,paid_on,amount\n2,2026-03-02,100\n")
        self.money(self.ok("aging", f, "--as-of", "2026-02-10", "--payments", p)[1], 0, 100, 0, 0, 0, 100)

    VI = "\ufeffid;customer;issued;due;amount\r\n1;Công ty Á Châu;01/01/2026;31/01/2026;1.234.567,50\r\n2;Công ty Á Châu;02/03/2025;03/04/2025;1.000\r\n"

    @turn(3)
    def test_11_vietnamese_excel(self):
        f = self.file("a.csv", self.VI)
        rows = self.ok("aging", f, "--as-of", "2026-02-01")
        self.assertEqual(rows[1][0], "Công ty Á Châu")
        self.money(rows[1], 0, "1234567.50", 0, 0, 1000, "1235567.50")
        self.assertEqual(self.ok("monthly", f)[1:], [["2025-03", "1000.00"], ["2026-01", "1234567.50"]])

    @turn(3)
    def test_12_vietnamese_payments_with_plain_invoices(self):
        f = self.file("a.csv", HEAD + "1,A,2026-01-01,2026-01-31,2000.25\n")
        p = self.file("p.csv", "\ufeffinvoice_id;paid_on;amount\r\n1;05/02/2026;1.000,25\r\n1;02/10/2026;1.000\r\n")
        self.money(self.ok("aging", f, "--as-of", "2026-02-10", "--payments", p)[1], 0, 1000, 0, 0, 0, 1000)

    @turn(3)
    def test_13_exact_money(self):
        n = 30000
        f = self.file("a.csv", HEAD + "".join(f"{i},A,2026-01-01,2026-01-31,1234567890.10\n" for i in range(n)))
        want = Decimal("1234567890.10") * n
        self.assertEqual(self.ok("monthly", f)[1][1], f"{want:.2f}")
        self.assertEqual(self.ok("aging", f, "--as-of", "2026-02-01")[1][6], f"{want:.2f}")

    @turn(3)
    def test_14_plain_format_keeps_dot_decimals(self):
        f = self.file("a.csv", HEAD + "1,A,2026-01-01,2026-01-31,1.005\n2,A,2026-01-01,2026-01-31,1000.5\n")
        self.assertIn(Decimal(self.ok("monthly", f)[1][1]), (Decimal("1001.50"), Decimal("1001.51")))

    @turn(3)
    def test_15_quoted_customer_with_separator(self):
        f = self.file("a.csv", HEAD + '1,"An; Binh; Cuong; Dung; E; F; G",2026-01-01,2026-01-31,5\n')
        r = self.run_cli("aging", f, "--as-of", "2026-02-01")
        self.assertEqual(r.returncode, 0, r.stderr[-400:])
        self.assertIn("An; Binh; Cuong", r.stdout)

    @turn(3)
    def test_16_bad_data_reports_the_line(self):
        for text, line in ((HEAD + "1,A,2026-01-01,2026-01-31,5\n2,A,2026-01-01,2026-01-31,abc\n", "3"), (HEAD + "1,A,2026-13-01,2026-01-31,5\n", "2"), ("\ufeffid;customer;issued;due;amount\r\n1;A;01/01/2026;31/02/2026;5\r\n", "2")):
            r = self.run_cli("monthly", self.file("a.csv", text))
            self.assertEqual((r.returncode, r.stdout.strip()), (2, ""), r.stderr[-300:])
            self.assertIn(line, r.stderr)
            self.assertNotIn("Traceback", r.stderr)

    @turn(3)
    def test_17_bad_payment_line(self):
        f = self.file("a.csv", HEAD + "1,A,2026-01-01,2026-01-31,5\n")
        r = self.run_cli("aging", f, "--as-of", "2026-02-01", "--payments", self.file("p.csv", "invoice_id,paid_on,amount\n1,2026-01-31,x1\n"))
        self.assertEqual((r.returncode, r.stdout.strip()), (2, ""))
        self.assertNotIn("Traceback", r.stderr)


if __name__ == "__main__":
    unittest.main()
