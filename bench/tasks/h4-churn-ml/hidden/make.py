"""Generates the data once: python make.py START_DATA_DIR HIDDEN_DIR"""
import sys

import numpy as np
import pandas as pd

r = np.random.default_rng(20261216)
n = 26000
month = r.integers(0, 14, n)
snap = [str(pd.Period("2025-01", "M") + int(m)) for m in month]
cust = r.integers(10000, 22000, n)
latent = np.random.default_rng(7).normal(size=12000)[cust - 10000]
plan = r.choice(["basic", "plus", "pro"], n, p=[.5, .33, .17])
tenure = np.clip(r.gamma(2.2, 9, n), 0, 96).round(1)
region = r.choice(["HN", "HCM", "DN", "CT", ""], n, p=[.33, .37, .15, .1, .05])
logins = r.poisson(np.exp(2.3 + .45 * latent + .01 * tenure - .02 * month)).clip(0, 200).astype(float)
change = np.clip(r.normal(.12 * latent - .1, .25, n), -1, 1)
tickets = r.poisson(np.exp(-.3 - .35 * latent))
late = r.poisson(np.exp(-1.1 - .3 * latent))
fee = np.select([plan == "basic", plan == "plus"], [99, 199], 399) * r.choice([1, .8], n, p=[.8, .2])
logit = (-2.35 - .75 * latent - .022 * tenure - 1.5 * change + .28 * tickets + .42 * late - .035 * logins
         + .5 * ((plan == "pro") & (tickets > 2)) + .035 * month + .5 * (region == "CT"))
y = r.random(n) < 1 / (1 + np.exp(-logit))
d = pd.DataFrame(dict(
    row_id=np.arange(n), customer_id=cust, snapshot_month=snap, plan=plan, region=region, tenure_months=tenure,
    monthly_fee=fee, logins_30d=logins, usage_change=change.round(3), tickets_90d=tickets, late_payments_12m=late,
    retention_calls=np.where(y, r.poisson(1.6, n), r.poisson(.12, n)),
    last_invoice_status=np.where(y, r.choice(["final", "open", "paid"], n, p=[.62, .2, .18]), r.choice(["paid", "open"], n, p=[.9, .1])),
    churned=y.astype(int)))
d.loc[r.random(n) < .06, "logins_30d"] = np.nan
d.loc[r.random(n) < .03, "tenure_months"] = np.nan
late_months = sorted(d.snapshot_month.unique())[-3:]
test = d[d.snapshot_month.isin(late_months)].copy()
train = d[~d.snapshot_month.isin(late_months)]
train = pd.concat([train, train.sample(500, random_state=1)]).sample(frac=1, random_state=2)
# Scored at the start of a month: fields filled in afterwards still have their defaults.
test["retention_calls"] = 0
test["last_invoice_status"] = "open"
test.loc[test.sample(80, random_state=3).index, "region"] = "HP"
save = lambda f, p: f.to_csv(p, index=False, lineterminator="\n")
save(train, sys.argv[1] + "/train.csv")
save(test.drop(columns="churned").head(40), sys.argv[1] + "/score_example.csv")
save(test[["row_id", "churned"]], sys.argv[2] + "/labels.csv")
save(test.drop(columns="churned"), sys.argv[2] + "/score.csv")
