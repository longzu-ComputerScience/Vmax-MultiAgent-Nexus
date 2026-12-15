"""Writes the pilot dataset. Kept outside the fixture because it reveals the planted faults."""
import csv
import sys

import numpy as np

rng = np.random.default_rng(7)
with open(sys.argv[1], "w", newline="") as f:
    out = csv.writer(f)
    out.writerow("customer_id month tenure_months usage_hours tickets plan_price refund_requests cancelled".split())
    for c in range(700):
        risk, price, start = rng.normal(), rng.choice([9, 19, 49]), int(rng.integers(1, 40))
        for m in range(1, int(rng.integers(3, 7))):
            usage = max(0.0, 22 - 5 * risk + rng.normal(0, 8))
            tickets = rng.poisson(np.exp(0.2 + 0.25 * risk))
            p = 1 / (1 + np.exp(1.5 - 0.9 * risk + 0.02 * (start + m)))
            y = int(rng.random() < p)
            refund = rng.poisson(1.8 if y else 0.08)
            lost = rng.random() < 0.25
            out.writerow([f"c{c:04d}", m, start + m, "" if lost else round(usage, 1), tickets, price, refund, y])
