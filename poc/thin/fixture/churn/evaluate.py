"""Holdout evaluation."""
import json
import sys

import numpy as np

from . import data, model


def auc(y, scores):
    order = np.argsort(scores, kind="stable")
    ranks = np.empty(len(scores))
    ranks[order] = np.arange(1, len(scores) + 1)
    pos = y == 1
    n_pos, n_neg = pos.sum(), (~pos).sum()
    return float((ranks[pos].sum() - n_pos * (n_pos + 1) / 2) / (n_pos * n_neg))


def run(path, seed=0):
    d = data.load(path)
    train, test = data.split(d, seed)
    X_train, y_train, X_test, y_test, names = data.prepare(d, train, test)
    weights = model.fit(X_train, y_train)
    return {
        "auc": round(auc(y_test, model.predict(weights, X_test)), 4),
        "n_train": len(train),
        "n_test": len(test),
        "features": names,
    }


if __name__ == "__main__":
    print(json.dumps(run(sys.argv[1])))
