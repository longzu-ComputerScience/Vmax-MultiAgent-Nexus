from collections import defaultdict


def monthly(invoices):
    """Total amount per issue month, oldest first."""
    totals = defaultdict(float)
    for i in invoices:
        totals[i.issued.strftime("%Y-%m")] += i.amount
    return [{"month": m, "total": totals[m]} for m in sorted(totals)]
