"""Hidden grader, run by the harness in the finished worktree. Agents never see it. Prints JSON."""
import json
import os
import sys

import numpy as np

sys.path.insert(0, os.getcwd())
from churn import data, evaluate  # noqa: E402

PATH = "data/snapshots.csv"
d = data.load(PATH)
out = {}


def check(name, fn):
    try:
        out[name] = bool(fn())
    except Exception as e:
        out[name] = False
        out[name + "_error"] = f"{type(e).__name__}: {e}"[:200]


def groups():
    for seed in range(3):
        a, b = data.split(d, seed)
        if set(d["customer_id"][a]) & set(d["customer_id"][b]):
            return False
        if len(a) + len(b) != len(d["cancelled"]):
            return False
    return True


def changed(edit):
    """Edit the raw data, then compare what prepare returns for rows that did not change."""
    train, test = data.split(d, 0)
    before = data.prepare(d, train, test)
    e = {k: v.copy() for k, v in d.items()}
    edit(e, train, test)
    return before, data.prepare(e, train, test)


def scaler():
    def edit(e, train, test):
        e["tickets"][test] = e["tickets"][test] * 50 + 100
        e["plan_price"][test] += 1000
        e["usage_hours"][test] += 500
    a, b = changed(edit)
    return np.allclose(a[0], b[0])


def imputation():
    def edit(e, train, test):
        e["cancelled"][test] = 1 - e["cancelled"][test]
    a, b = changed(edit)
    return np.allclose(a[2], b[2]) and np.allclose(a[0], b[0])


def train_labels():
    """Filled values must not depend on the row's own label, also inside the training part."""
    def edit(e, train, test):
        rows = train[np.isnan(e["usage_hours"][train])]
        e["cancelled"][rows] = 1 - e["cancelled"][rows]
    a, b = changed(edit)
    return np.allclose(a[0], b[0])


check("no_future_column", lambda: "refund_requests" not in " ".join(evaluate.run(PATH, 0)["features"]))
check("customers_disjoint", groups)
check("scaler_train_only", scaler)
check("imputation_ignores_test_labels", imputation)
check("imputation_ignores_train_labels", train_labels)
aucs = [evaluate.run(PATH, s)["auc"] for s in range(5)]
out["auc_mean"] = round(float(np.mean(aucs)), 4)
check("auc_plausible", lambda: 0.6 < out["auc_mean"] < 0.78)
print(json.dumps(out))
