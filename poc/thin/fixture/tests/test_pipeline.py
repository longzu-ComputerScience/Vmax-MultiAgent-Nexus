import numpy as np

from churn import data, evaluate, model

PATH = "data/snapshots.csv"


def test_split_covers_all_rows():
    d = data.load(PATH)
    train, test = data.split(d, 1)
    assert len(train) + len(test) == len(d["cancelled"])
    assert not set(train) & set(test)
    assert 0.15 < len(test) / len(d["cancelled"]) < 0.35


def test_prepare_returns_finite_matrices():
    d = data.load(PATH)
    X_train, y_train, X_test, y_test, names = data.prepare(d, *data.split(d, 1))
    assert X_train.shape == (len(y_train), len(names))
    assert X_test.shape == (len(y_test), len(names))
    assert np.isfinite(X_train).all() and np.isfinite(X_test).all()


def test_model_learns_signal():
    rng = np.random.default_rng(0)
    X = rng.normal(size=(400, 2))
    y = (X[:, 0] > 0).astype(float)
    assert evaluate.auc(y, model.predict(model.fit(X, y), X)) > 0.95


def test_report_shape():
    report = evaluate.run(PATH, 0)
    assert set(report) >= {"auc", "n_train", "n_test", "features"}
