import unittest
from pathlib import Path

from invoices.reader import read
from invoices.reports import monthly

DATA = Path(__file__).parent.parent / "data" / "sample.csv"


class Monthly(unittest.TestCase):
    def test_totals(self):
        self.assertEqual(
            monthly(read(DATA)),
            [{"month": "2026-01", "total": 3500000.0}, {"month": "2026-02", "total": 1200000.5}],
        )


if __name__ == "__main__":
    unittest.main()
