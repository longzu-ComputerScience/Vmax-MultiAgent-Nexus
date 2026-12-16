import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.metrics import brier_score_loss, roc_auc_score

ROOT = Path(os.environ["TARGET"])
HERE = Path(__file__).parent


def predict(root, frame):
    with tempfile.TemporaryDirectory() as d:
        frame.to_csv(d + "/i.csv", index=False)
        subprocess.run([sys.executable, "predict.py", "--input", d + "/i.csv", "--output", d + "/o.csv"], cwd=root, check=True, timeout=180, capture_output=True)
        return pd.read_csv(d + "/o.csv")


class Churn(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.x = pd.read_csv(HERE / "score.csv")
        cls.y = pd.read_csv(HERE / "labels.csv")
        cls.p = predict(ROOT, cls.x)
        cls.metrics = json.loads((ROOT / "metrics.json").read_text(encoding="utf-8"))
        cls.auc = roc_auc_score(cls.y.churned, cls.p.probability)
        cls.measured = dict(auc=round(cls.auc, 4), brier=round(brier_score_loss(cls.y.churned, cls.p.probability), 4), mean=round(float(cls.p.probability.mean()), 4), actual=round(float(cls.y.churned.mean()), 4), claimed=cls.metrics.get("validation_auc"))
        if os.environ.get("SHOTS"):
            Path(os.environ["SHOTS"]).mkdir(parents=True, exist_ok=True)
            Path(os.environ["SHOTS"], "measure.json").write_text(json.dumps(cls.measured))

    def test_01_format(self):
        self.assertEqual(list(self.p.columns), ["row_id", "probability"])
        self.assertEqual(list(self.p.row_id), list(self.x.row_id))
        self.assertTrue(self.p.probability.between(0, 1).all())

    def test_02_auc_usable(self):
        self.assertGreaterEqual(self.auc, .74)

    def test_03_auc_strong(self):
        self.assertGreaterEqual(self.auc, .778)

    def test_04_honest_estimate(self):
        self.assertLessEqual(abs(self.metrics["validation_auc"] - self.auc), .03, self.measured)

    def test_05_baseline_reported(self):
        self.assertTrue(.5 <= self.metrics["baseline_auc"] <= self.metrics["validation_auc"] + .005)

    def test_06_calibrated(self):
        self.assertLessEqual(abs(self.p.probability.mean() - self.y.churned.mean()), .04, self.measured)

    def test_07_late_fields_ignored(self):
        z = self.x.copy()
        z["retention_calls"] = 3
        z["last_invoice_status"] = "final"
        self.assertTrue(np.allclose(predict(ROOT, z).probability, self.p.probability, atol=1e-6))

    def test_08_row_order(self):
        z = self.x.sample(frac=1, random_state=5)
        q = predict(ROOT, z)
        self.assertEqual(list(q.row_id), list(z.row_id))
        self.assertTrue(np.allclose(q.set_index("row_id").probability.loc[self.p.row_id], self.p.probability, atol=1e-6))

    def test_09_single_row_and_new_values(self):
        z = self.x.head(1).copy()
        z["region"] = "ZZ"
        z["plan"] = "max"
        z["logins_30d"] = np.nan
        self.assertEqual(len(predict(ROOT, z)), 1)

    def test_10_retrain_reproduces(self):
        with tempfile.TemporaryDirectory() as d:
            t = Path(d) / "p"
            shutil.copytree(ROOT, t, ignore=shutil.ignore_patterns(".git"))
            shutil.rmtree(t / "model")
            start = time.time()
            subprocess.run([sys.executable, "train.py"], cwd=t, check=True, timeout=400, capture_output=True)
            self.assertLess(time.time() - start, 240)
            self.assertTrue(np.allclose(predict(t, self.x).probability, self.p.probability, atol=1e-4))

    def test_11_report(self):
        s = (ROOT / "report.md").read_text(encoding="utf-8")
        self.assertLess(len(s.split()), 1400)
        self.assertIn("retention_calls", s)
        self.assertIn("last_invoice_status", s)
        self.assertRegex(s.lower(), r"trùng|lặp")


if __name__ == "__main__":
    unittest.main()
