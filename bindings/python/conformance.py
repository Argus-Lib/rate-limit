"""Replay spec/vectors/ratelimit-v1.json against the Python port."""
import json
import sys

from argus_ratelimit import MemoryStore, StoreLimiter

v = json.load(open(sys.argv[1]))
fails = 0
for name, case in v["cases"].items():
    limiter = StoreLimiter(MemoryStore(), case["config"])
    for i, step in enumerate(case["steps"]):
        r = limiter.consume("k", cost=step["cost"], now=step["now"])
        ok = r.allowed == step["allowed"] and r.remaining == step["remaining"]
        if not ok:
            print(f"  FAIL {name} step {i}: got allowed={r.allowed} rem={r.remaining}, want allowed={step['allowed']} rem={step['remaining']}")
            fails += 1
    print(f"  PASS {name}" if fails == 0 else f"  ... {name} done")
print("RATE-LIMIT (python): all cases passed" if fails == 0 else f"RATE-LIMIT (python): {fails} failures")
sys.exit(0 if fails == 0 else 1)
