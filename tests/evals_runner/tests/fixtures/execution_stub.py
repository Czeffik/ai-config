"""Disposable subprocess fixture for the local execution adapter."""
import json
import sys

request = json.load(sys.stdin)
mode = sys.argv[1]
if mode == "crash":
    sys.exit(1)
if mode == "missing":
    sys.exit(0)
if mode == "hang":
    while True:
        pass
if mode in ("list", "object"):
    print(json.dumps({"outcome": [] if mode == "list" else {}, "result": "value"}))
    sys.exit(0)
if mode == "large":
    print("x" * 10000)
    sys.exit(0)
print(json.dumps({"outcome": "blocker" if mode == "blocker" else "diff",
                  "result": request, "model": "stub", "cost": 0}))
