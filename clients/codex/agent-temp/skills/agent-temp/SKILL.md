---
name: agent-temp
description: Use when a local Codex agent needs disposable build or test space, a read-only check for repeated cache directories, or disk cleanup limited to its own released temporary directories.
---

# Agent temporary files

Use Python 3.12 on macOS or Linux. Set `helper` to the absolute path of [scripts/scratch.py](scripts/scratch.py) beside this skill. Keep the original `CODEX_THREAD_ID`. Never adopt an existing path or substitute another agent's ID.

Use the original agent to reclaim existing scratch. For a separate inspection or a new disposable operation, the optional Codex `cleanup` role can handle the whole assignment. Resolve `skills.agent-temp.roles.cleanup` through the ai-config checkout's `config/agent-tiers.md` before delegation. Pass the selected model and effort. A child needs its own confirmed runtime thread identity for writes. Otherwise limit it to inspection. Never synthesize hook input.

## Reclaim space

Use one command for the requested scope.

- Preview only — `python3.12 -I "$helper" cleanup`
- Clean released directories and report the result — `python3.12 -I "$helper" cleanup --apply`

Read the exit status and JSON. Report completed receipt removals, active entries, failed operations and free space before and after if available. The readings cover the whole filesystem. A cleared receipt can represent an already absent directory. On error, report the failure and any partial result. Do not retry with broader deletion.

## Find other sources of disk use

For a requested directory, run `python3.12 -I "$helper" inspect DIR` with its physical path. For system temp use `/private/tmp` on macOS or `/tmp` on Linux. If `truncated` or `errors` indicates an incomplete scan, narrow the scope to a relevant subdirectory.

Counts and sample paths are clues only. A `.git` marker can belong to a live checkout. Check registered worktrees with `git worktree list` in the relevant repository. If Docker is in scope, `docker system df` reports its build cache. Never infer ownership, inactivity or reclaimable bytes from names, age or counts. Leave unmanaged files, worktrees, shared caches and Docker data untouched.

## Prevent new leftovers

For one foreground command, use `python3.12 -I "$helper" run -- COMMAND [ARG...]`. It sets `TMPDIR`, `TMP`, `TEMP` and `AGENT_TMPDIR`. Direct large outputs there explicitly. Keep patches, review logs and handoffs elsewhere. A normal exit, including a failed check, makes scratch disposable. Avoid detached processes.

Across commands, run `python3.12 -I "$helper" create` and keep the printed directory. After all consumers finish and required outputs are safe, use its last path component as `TOKEN` in `python3.12 -I "$helper" release TOKEN`. A trusted stop hook can then sweep it. For immediate cleanup or without a hook, run `cleanup --apply`.

Finish when the requested report is available or the blocker is clear. For new scratch, verify the command status and that the path is gone or explicitly released for a trusted hook. Report retained paths and any remaining checks.
