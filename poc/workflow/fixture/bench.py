import json, time
from primes import count_primes

best = float("inf")
for _ in range(3):
    t = time.perf_counter()
    assert count_primes(300000) == 25997
    best = min(best, time.perf_counter() - t)
print(json.dumps({"seconds": round(best, 4)}))
