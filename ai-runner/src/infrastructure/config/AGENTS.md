# Wire project tasks

Read the [infrastructure guidance](../AGENTS.md) and [operator guide](../../../../documentation/ai-runner.md). The [public entry](main.ts) separates offline model preview from local account admission for tasks.

## Task snapshots

For multi-step [plan review](project-role-evidence.ts), pair the latest root planner session with its own settled draft. Only the approach and tests may differ after refinement. If a detail generalizes a concrete retry test, the reviewer must see both versions. Never substitute a draft from a prior round. Check the actual reviewer and writer submissions in [project task cases](../../../tests/integration/cli/project-tasks.test.ts).

[Task storage](project-state.ts) loads only version 2 snapshots with a launcher pin, structured pending evidence requests and no replacement queue. Validate the existing record read-only before opening a writer lock. Read the checkpoint again under that lock before opening the writable database. Listing marks unreadable tasks unavailable, and the scoped helper omits them. Exercise the supported and archived formats with the [SQLite adapter tests](../../../tests/integration/project-state.test.ts). The [local launcher tests](../../../tests/integration/cli/project-tasks.test.ts) verify the operator-visible refusal and preserved store for a representative archive.

## Trusted project worktrees

[Project Git](project-git.ts) supports a linked source checkout and verifies the owned worktree, branch, expected parent and staged tree. [The workspace](project-workspace.ts) stages measured writes and deletions after [full projection checks](project-projection.ts). Compare each source with the frozen tree before changing it. For example, a correction restoring a deleted file takes its mode from the same step's parent. Verify both sides of a move with rename detection disabled.

[Direct execution](project-direct.ts) runs each approved command and independent assertion in separate disposable containers. Role and check copies omit unrelated tracked links. Keep their verified identities in the task worktree and refuse ignored or untracked content, including inside a gitlink directory. A change to the checked tree invalidates the attempt. Keep the reservation pending when the process group or effect cannot be verified. Test this boundary in `tests/integration/git/project-workspace.test.ts` with disposable Git fixtures.

[Project wiring](project.ts) reads the operator recipe and saves state before releasing the task writer. Read [governing sources](project-sources.ts) only at the pinned launcher and target revisions. Keep candidate evidence separate in the [role snapshot](project-roles.ts). Recheck the guidance digest before approval and on resume. For example, missing setup may prevent approval while a missing required tracked rule stops dispatch. Run `node_modules/.bin/vitest run tests/integration/cli/project-tasks.test.ts` from `ai-runner/`.

[Code role evidence](project-role-evidence.ts) delivers sanitized check excerpts, feedback and prior findings inline. Reviewers have no file or shell tools, and correctors have only the approved edit capability. Keep historical checks distinct from the current attempt. For predecessor evidence, match the checked attempt to the settled commit on the approved branch. A failed earlier attempt can remain in the history. Reserve room for current feedback, the latest verdict and the latest writer response. Count omitted older entries. Refuse dispatch if required context cannot fit. Subject drafting needs the diff and receives no check transcripts. For example, a checked correction includes the earlier review and response alongside the new results. Use the built project task cases to inspect the submitted prompt and permissions.

[Task preview](project-preview.ts) uses the [bounded input reader](guidance-input.ts). Preview and dispatch read [pinned sources](project-sources.ts) with the same [Markdown scanner](guidance-markdown.ts). Preserve original section offsets and literal Setext text. Run the [scanner cases](../../../tests/unit/guidance-markdown.test.ts) with the project guidance tests.

[Execution policy](project-direct.ts) fingerprints compiled modules, including the Git object reader, shared Markdown scanner and Codex argument builder. Even a refactor that preserves outputs can invalidate approved plans. Compare the policy with the previous build and exercise an approved checkpoint before shipping a cleanup. Preserve the actual policy check.
