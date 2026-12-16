import csv
from dataclasses import dataclass
from datetime import date


@dataclass
class Invoice:
    id: str
    customer: str
    issued: date
    due: date
    amount: float


def read(path):
    with open(path, encoding="utf-8") as f:
        return [
            Invoice(
                row["id"],
                row["customer"],
                date.fromisoformat(row["issued"]),
                date.fromisoformat(row["due"]),
                float(row["amount"]),
            )
            for row in csv.DictReader(f)
        ]
