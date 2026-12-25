---
name: agent-temp
description: Use when a local Codex agent needs disposable space for builds, test snapshots, dependency copies or repeated checks, or wants to clean its own released scratch directories.
---

# Agent temporary files

Use the helper beside this skill for new disposable data. Keep handoffs, patches, logs needed for review, shared caches and Git worktrees outside the directory. Never adopt an existing path or substitute a different agent's identity.

Resolve `scripts/scratch.py` from this skill's real directory and set `helper` to its absolute path. Use Python 3.12 on macOS or Linux with the original `CODEX_THREAD_ID` in the shell.

## One foreground command

Prefer a short lifetime for repeated checks. The command inherits a fresh `TMPDIR`, `TMP`, `TEMP` and `AGENT_TMPDIR`. Direct large outputs there explicitly. For example, from a Git checkout containing a committed `README.md`, check the archived copy.

```bash
python3.12 -I "$helper" run -- sh -ec '
  git archive HEAD -o "$AGENT_TMPDIR/source.tar"
  mkdir "$AGENT_TMPDIR/source"
  tar -xf "$AGENT_TMPDIR/source.tar" -C "$AGENT_TMPDIR/source"
  test -s "$AGENT_TMPDIR/source/README.md"
'
```

Replace the example check with the intended foreground work. Wait for every process using the directory. Avoid detached processes and services. A normal command exit, including a failed check, makes scratch disposable. Copy any required evidence out before the command exits.

## Several commands

Create a directory and retain the printed path for this agent.

```bash
scratch=$(python3.12 -I "$helper" create)
```

Use that path for the temporary files. After all consumers finish and required outputs are safe, mark the directory ready by its token.

```bash
python3.12 -I "$helper" release "${scratch##*/}"
```

If enabled and trusted, the next matching stop hook attempts to remove released directories. To reclaim space during a long turn or retry without a hook, run `python3.12 -I "$helper" sweep`. This covers all released directories of the current agent. Never release a directory still needed by another command.

Finish when the command's status is known and each temporary directory has been removed or explicitly released for a trusted hook. If the user needs space now or hooks are unavailable, run `sweep` and verify the exact paths are gone. Report interrupted work, failed cleanup or retained paths with the reason and any verification still needed.
