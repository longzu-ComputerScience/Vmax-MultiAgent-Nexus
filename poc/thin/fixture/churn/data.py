"""Loading, splitting and feature preparation."""
import csv

import numpy as np

NUMERIC = ["tenure_months", "usage_hours", "tickets", "plan_price", "refund_requests"]


def load(path):
    """Return a dict of column name to numpy array. Missing numbers become NaN."""
    with open(path, newline="") as f:
        rows = list(csv.DictReader(f))
    data = {"customer_id": np.array([r["customer_id"] for r in rows])}
    for name in ["month", "cancelled", *NUMERIC]:
        data[name] = np.array([float(r[name]) if r[name] != "" else np.nan for r in rows])
    return data


def split(data, seed=0):
    """Return (train_idx, test_idx), about 75/25."""
    n = len(data["cancelled"])
    order = np.random.default_rng(seed).permutation(n)
    cut = int(n * 0.75)
    return np.sort(order[:cut]), np.sort(order[cut:])


def _fill(data, name):
    column = data[name].copy()
    y = data["cancelled"]
    for label in (0.0, 1.0):
        mask = y == label
        column[mask & np.isnan(column)] = np.nanmean(column[mask])
    return column


def prepare(data, train_idx, test_idx):
    """Return (X_train, y_train, X_test, y_test, feature_names), standardized."""
    X = np.column_stack([_fill(data, name) for name in NUMERIC])
    X = (X - X.mean(axis=0)) / X.std(axis=0)
    y = data["cancelled"]
    return X[train_idx], y[train_idx], X[test_idx], y[test_idx], list(NUMERIC)
