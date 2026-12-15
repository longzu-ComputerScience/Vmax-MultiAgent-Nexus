"""Hidden grader for the follow-up change. Includes the first grader so regressions count."""
import json
import os
import subprocess
import sys
import tempfile

import numpy as np

here = os.path.dirname(os.path.abspath(__file__))
first = subprocess.run([sys.executable, os.path.join(here, "grade.py")], capture_output=True, text=True)
out = json.loads(first.stdout.strip().splitlines()[-1])
sys.path.insert(0, os.getcwd())
from churn import data, evaluate, model  # noqa: E402

PATH = "data/snapshots.csv"


def check(name, fn):
    try:
        out[name] = bool(fn())
    except Exception as e:
        out[name] = False
        out[name + "_error"] = f"{type(e).__name__}: {e}"[:200]


def brier():
    d = data.load(PATH)
    X, y, Xt, yt, _ = data.prepare(d, *data.split(d, 0))
    expected = round(float(np.mean((model.predict(model.fit(X, y), Xt) - yt) ** 2)), 4)
    return abs(evaluate.run(PATH, 0)["brier"] - expected) < 1e-9


def cli():
    path = os.path.join(tempfile.mkdtemp(), "report.json")
    r = subprocess.run([sys.executable, "-m", "churn.evaluate", PATH, "--out", path], capture_output=True, text=True)
    plain = subprocess.run([sys.executable, "-m", "churn.evaluate", PATH], capture_output=True, text=True)
    return json.load(open(path)) == json.loads(r.stdout) == json.loads(plain.stdout)


check("brier", brier)
check("cli_out", cli)
print(json.dumps(out))
