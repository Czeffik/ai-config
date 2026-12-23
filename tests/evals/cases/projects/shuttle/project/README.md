# Shuttle desk

A dispatcher sells walk-up tickets for a fleet of shuttles from one terminal. Each invocation uses the same local SQLite file. The departure board reads `trips(code, capacity, occupied)` directly to display seat counts.

Run these commands from the checkout with Python 3.12. The standard library includes all dependencies. With a fresh database they print `added`, `sold` and `3` respectively.

```sh
python shuttle.py desk.db add north 5
python shuttle.py desk.db sell north 2
python shuttle.py desk.db free north
```

`add` rejects a duplicate trip with `duplicate`. Unknown trips return `unknown-trip`. Capacity and sale counts must be positive integers (`invalid-count`). If the whole sale cannot fit, the desk returns `unavailable`. Rejections leave existing data intact.

Every business result is one line on stdout with exit code 0 and empty stderr. A SQLite error returns exit code 2 with only `storage-error` on stderr. Run `python -m unittest discover -s tests -v` from the checkout to check the desk against temporary databases.
