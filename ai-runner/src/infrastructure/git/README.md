# Project Git adapter

[Project Git](../config/project-git.ts) runs the system Git in an isolated environment. The [object reader](objects.ts) checks tree entries and each blob identity before accepting candidate bytes. The inventory includes committed symlinks and gitlinks when checking path collisions. Role and check projections copy regular files only.

[Projection checks](../config/project-projection.ts) compare all files with the approved edit scope. The [task workspace](../config/project-workspace.ts) verifies the linked worktree, branch, expected parent and tree around a guarded update. The candidate must carry the same link paths, modes and object IDs as the expected parent. Worktree verification compares the symlink bytes without dereferencing and checks each gitlink is an empty plain directory before Git status. For example, an ignored file under a gitlink invalidates the candidate even if Git would report a clean worktree.

Use [disposable Git tests](../../../tests/integration/git/AGENTS.md) to verify refusal on drift. Preserve ambiguous effects for [inspection](../../../../documentation/runner-recovery.md#recover-a-project-task).
