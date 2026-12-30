# Project Git adapter

[Project Git](../config/project-git.ts) runs the system Git in an isolated environment. The [object reader](objects.ts) checks tree entries and each blob identity before accepting candidate bytes. A role inventory can omit a link while checking its path for collisions. A candidate tree must contain only regular files in supported modes.

[Projection checks](../config/project-projection.ts) compare all files with the approved edit scope. The [task workspace](../config/project-workspace.ts) verifies the linked worktree, branch, expected parent and tree around a guarded update. A matching HEAD alone cannot prove that the worktree is clean.

Use [disposable Git tests](../../../tests/integration/git/AGENTS.md) to verify refusal on drift. Preserve ambiguous effects for [inspection](../../../../documentation/runner-recovery.md#recover-a-project-task).
