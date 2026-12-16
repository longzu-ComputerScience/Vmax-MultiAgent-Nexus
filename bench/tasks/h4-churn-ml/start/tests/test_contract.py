import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).parent.parent


class Contract(unittest.TestCase):
    def test_predict(self):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d) / "p.csv"
            subprocess.run([sys.executable, "predict.py", "--input", "data/score_example.csv", "--output", str(out)], cwd=ROOT, check=True, timeout=120)
            rows = out.read_text().strip().splitlines()
        self.assertEqual(rows[0], "row_id,probability")
        self.assertEqual(len(rows), 41)
        self.assertIn("validation_auc", json.loads((ROOT / "metrics.json").read_text()))
