# Worker and supervisor processes

Use [seedRun](run.ts) to prepare a private outbox and [handler.ts](handler.ts) for controlled worker behavior. After a stale owner resumes, check that neither its projection nor its follow-up event was committed. An IPC response alone cannot establish worker exit.

Run the [worker integration cases](../../integration/workers/). Give each invocation its own home, marker directory and handler flags. Use `await using child = forkFixture(...)` from [child.ts](child.ts) before launching a peer. Give the child an explicit environment and a lifetime shorter than the case. Receive each reply before the next request. Release retained handles and gates on failure, then await closure before removing the directory.
