"""Logistic regression by gradient descent."""
import numpy as np


def _design(X):
    return np.column_stack([np.ones(len(X)), X])


def fit(X, y, steps=800, lr=0.3, l2=1e-3):
    A = _design(X)
    w = np.zeros(A.shape[1])
    for _ in range(steps):
        p = 1 / (1 + np.exp(-A @ w))
        grad = A.T @ (p - y) / len(y)
        grad[1:] += l2 * w[1:]
        w -= lr * grad
    return w


def predict(weights, X):
    return 1 / (1 + np.exp(-_design(X) @ weights))
