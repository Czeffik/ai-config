# Exercise conflict role requests

Run `node_modules/.bin/vitest run tests/integration/conflict-role`. Use [approved fixtures](fixtures.ts) to obtain the real reservation and start decision. Exercise the request mapper and output decoder with the [procedure](../../../../skills/resolve-conflict/SKILL.md) and independent owner and history lookups.

Change one copied field at a time. For example, a wider copied scope must not authorize an extra path. Verify denied starts skip procedure reads and invalid output yields no proposal. Give each test its own arrays, lookup counters and deferred reads. Settle pending work on failure. Keep Git and SDK effects in [target sync](../target-sync/).
