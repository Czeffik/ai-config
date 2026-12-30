# Local Git

Follow [infrastructure](../AGENTS.md) and the [adapter guide](README.md). Keep object decoding here and ownership checks in [the workspace](../config/project-workspace.ts). For example, reject a replaced worktree even when its branch name matches. Check the expected parent and candidate tree before changing the ref and preserve ambiguous results.

Use [real Git fixtures](../../../tests/integration/git) in disposable repositories. Check refs, index, file modes, ignored changes and preservation of foreign files. Do not mock Git or operate on a contributor checkout.
