# Verify local usage imports

Run `node_modules/.bin/vitest run tests/integration/usage-import`. Exercise the real [local import cases](local.test.ts) with a private synthetic file, an independently computed digest and operator binding. Keep a fresh append store and temporary directory per test. Remove the directory in finally.

For example, tamper with selected bytes or reuse a runner segment and verify refusal before any write. Retry a valid import and assert one external charge, a separate execution subtotal and unknown costs where evidence is missing. Check durable replay separately in the [SQLite cases](../sqlite/runs.test.ts).
