import unittest

from ledger import settle, split


class Ledger(unittest.TestCase):
    def test_even(self):
        self.assertEqual(split(300, ["a", "b", "c"]), {"a": 100, "b": 100, "c": 100})

    def test_one_debtor(self):
        self.assertEqual(settle({"a": 200, "b": 0}), [("b", "a", 100)])
