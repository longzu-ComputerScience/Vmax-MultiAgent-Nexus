from primes import count_primes

CASES = {0: 0, 1: 0, 2: 0, 3: 1, 10: 4, 100: 25, 1000: 168, 7919: 999, 7920: 1000, 100000: 9592}
for n, want in CASES.items():
    got = count_primes(n)
    assert got == want, f"count_primes({n}) = {got}, want {want}"
print("tests ok")
