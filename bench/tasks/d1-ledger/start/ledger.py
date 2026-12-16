"""Split a shared bill between people."""


def split(total, people):
    """Split total (integer dong) evenly, returns {person: amount}."""
    share = round(total / len(people))
    return {p: share for p in people}


def settle(payments):
    """payments: {person: amount already paid}. Returns [(debtor, creditor, amount)]."""
    shares = split(sum(payments.values()), list(payments))
    balance = {p: payments[p] - shares[p] for p in payments}
    moves = []
    for debtor in [p for p in balance if balance[p] < 0]:
        for creditor in [p for p in balance if balance[p] > 0]:
            amount = min(-balance[debtor], balance[creditor])
            moves.append((debtor, creditor, amount))
            balance[debtor] += amount
    return moves
