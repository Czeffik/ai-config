# Local workers

Follow [infrastructure](../AGENTS.md). Extend the supervisor for custody and checkpoints, the consumer for IPC and process termination. Keep business answers in the domain. A queued answer is inert until the foreground verifies the exact epoch and question generation. Recheck the lease and handler identity before dispatch. A result message cannot prove process exit or authorize replay.

Use [worker tests](../../../tests/integration/workers) with private SQLite stores and actual child processes. Verify competing supervisors, changed handlers, disconnects, stop escalation and restart after acknowledgement. Wait for observable readiness and confirm exit before removing owned resources.
