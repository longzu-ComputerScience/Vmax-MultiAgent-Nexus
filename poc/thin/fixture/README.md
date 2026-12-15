# churn

Scores the risk that a customer cancels within 30 days after a monthly snapshot.

`data/snapshots.csv` has one row per customer per month. The same customer appears in several months. In production
the model scores customers it has never seen, using only what is known on the snapshot date.

| column | meaning |
| --- | --- |
| customer_id | stable customer key |
| month | snapshot month, 1 to 12 |
| tenure_months | months since signup on the snapshot date |
| usage_hours | hours used in the 30 days before the snapshot, empty when telemetry was lost |
| tickets | support tickets opened in the 30 days before the snapshot |
| plan_price | monthly price on the snapshot date |
| refund_requests | refund requests filed in the 30 days after the snapshot |
| cancelled | label, cancelled within 30 days after the snapshot |

Run `python -m churn.evaluate data/snapshots.csv` for the holdout report and `python -m pytest -q` for tests.

Public API used by other services, keep names and signatures: `data.load(path)`, `data.split(data, seed)`,
`data.prepare(data, train_idx, test_idx)`, `model.fit(X, y)`, `model.predict(weights, X)`, `evaluate.run(path, seed)`.
