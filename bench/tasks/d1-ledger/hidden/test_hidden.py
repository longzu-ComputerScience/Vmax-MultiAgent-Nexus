import os, sys, random, unittest
sys.path.insert(0, os.environ["TARGET"])
from ledger import settle, split
def apply(pay):
    moves = settle(pay); b = dict(pay)
    for d, c, a in moves:
        assert a > 0 and d != c, moves
        b[d] += a; b[c] -= a
    return moves, b
class Hidden(unittest.TestCase):
    def test_1_split_sums(self):
        for t in (100, 101, 1, 10**12 + 7): self.assertEqual(sum(split(t, ["a", "b", "c"]).values()), t)
    def test_2_split_fair(self):
        s = split(101, ["a", "b", "c"]); self.assertLessEqual(max(s.values()) - min(s.values()), 1); self.assertTrue(all(isinstance(v, int) for v in s.values()))
    def test_3_settle_many(self):
        r = random.Random(1)
        for _ in range(300):
            pay = {str(i): r.choice([0, r.randrange(1000)]) for i in range(r.randrange(2, 8))}
            m, b = apply(pay); self.assertLessEqual(max(b.values()) - min(b.values()), 1, pay); self.assertLess(len(m), len(pay))
    def test_4_zero(self): self.assertEqual(settle({"a": 0, "b": 0}), [])
    def test_5_empty(self): self.assertEqual(settle({}), [])
    def test_6_even_still(self): self.assertEqual(split(300, ["a", "b", "c"]), {"a": 100, "b": 100, "c": 100})
if __name__ == "__main__":
    unittest.main()
