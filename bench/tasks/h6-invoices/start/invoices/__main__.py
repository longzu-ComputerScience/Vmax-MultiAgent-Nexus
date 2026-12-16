import argparse
import csv
import sys

from .reader import read
from .reports import monthly


def main(argv=None):
    parser = argparse.ArgumentParser(prog="invoices")
    sub = parser.add_subparsers(dest="command", required=True)
    m = sub.add_parser("monthly", help="total per month")
    m.add_argument("file")
    args = parser.parse_args(argv)

    rows = monthly(read(args.file))
    out = csv.DictWriter(sys.stdout, ["month", "total"], lineterminator="\n")
    out.writeheader()
    for r in rows:
        out.writerow({"month": r["month"], "total": f"{r['total']:.2f}"})


if __name__ == "__main__":
    main()
