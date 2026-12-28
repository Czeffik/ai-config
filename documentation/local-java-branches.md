# Local Java task branches

Use a task branch when you want to inspect a small Java change between assignments while keeping your checkout intact. The runner records each working increment with its dependent tests. A ready branch still requires a separate integration decision. The [local Java experiment](ai-runner.md#run-a-local-java-experiment) describes the supported layouts, image, model settings and limits.

## Start and inspect

Build the package and configure the local Java prerequisites first. From the ai-config root, replace the example repository and requirement. The first command is live and can spend ChatGPT credits.

```sh
bin/ai-runner local --repo /path/to/clean-java-repo --branch feature/add-order-lookup \
  --task 'Find an order by ID and test the absent case.' --accept-credit-risk
bin/ai-runner local-status
bin/ai-runner --json local-status "$id"
git -C "$repo" log --oneline main.."$ref"
git -C "$repo" show "$ref"
```

Set `id`, `repo` and `ref` to the task ID, primary repository and full branch ref printed during reservation. Use the same absolute `--home PATH` before each command if you selected a custom home. Inspection needs no credits or model login.

Start on a clean primary checkout of direct local main. Remove no files on the runner’s behalf. Inspect staged, ignored or untracked changes, in-progress Git operations and unsupported settings before retrying. Keep the target and private state separate. Use one trusted local account and host. Keep external writers away from runner-owned resources.

The branch option authorizes isolated Git work. Choose a shareable work type and description, each up to 100 lowercase ASCII letters, digits or single separating hyphens, beginning with a letter. Examples include `feature/add-order-lookup`, `bugfix/prevent-duplicate-refunds`, `security/redact-access-tokens`, `migration/upgrade-wallet-format` and `refactor/extract-order-validation`. The runner adds `ai-runner/` and uses the first available numbered suffix starting at `-2` when occupied. It stops on ambiguous ownership or conflicting prefixes. Always inspect the actual name printed before allocation.

## Review and retain

The runner creates a private linked worktree before analysis. Check the displayed plan, digest and editable paths before typing the one-time approval code. Declining retains the checkout without starting implementation. Each task must include production code and a runnable test. The first Wallet task must supply any missing SubmissionTests. The runner checks the candidate in offline Docker, obtains an independent review and records a direct child only after success. The final review covers the cumulative change. A scoped correction to committed work adds a child commit. Two corrections are available across the run. Wider scope needs a new reviewed plan and owner approval.

Inspect parent, commit, task, check, review and pending decisions in status. Inspect the worktree directly for unverified partial edits. The runner keeps the branch, worktree and journal indefinitely. With the default home it keeps task directories and a separate worktrees directory under `~/.ai-runner-v2-local`. A custom home uses the same `-local` suffix. The Git common directory retains private coordination files under `ai-runner-local`. Keep these files and the printed report private. Do not remove or edit custody records to retry a task. No local result grants authority over registered deliveries.

## Recover an interrupted task

Use the original account, host and private home. Stop the prior writer and check its linked checkout and task ID before reconciling.

```sh
bin/ai-runner local-status "$id"
bin/ai-runner local-recover "$id"
```

Recovery compares the private journal with Git. It records a proven allocation or an exact checked child once. It never creates a missing branch, removes a partial worktree, launches a model or grants execution. An absent allocation retains its reservation. An uncertain writer, interrupted role, unbound link, staged change, replaced path or unexpected commit requires manual inspection. Keep the saved work intact. A declined plan stays declined.

Only a resumable checkpoint can continue. Check the reported branch and remaining assignments first. The following command requires a terminal and a new authorization to spend credits. It uses the original settings and starts planning if the interruption preceded planning. Otherwise it continues the approved plan from the verified commits.

```sh
bin/ai-runner local-resume "$id" --authorize --accept-credit-risk
```

## Integrate a reviewed branch

Use the same owner, host and private home. Run this command to inspect the proposed local fast-forward. It uses no model or credits.

```sh
bin/ai-runner local-integrate "$id"
```

The preview shows the repository, exact refs, full commit IDs, prospective tree, plan digest, cumulative diff, checks, review, outstanding actions and risks. A noninteractive invocation only inspects the proposal. Main must still point to the original starting commit. Both refs need Git reflog coverage. If automatic branch reflogs are disabled and either log is absent, integration stops. A changed target, divergent work or unresolved review requires separate inspection. Moving either ref away and back invalidates the preview. The runner never merges, rebases, switches your checkout or pushes changes.

If main is checked out, inspect `git -C "$repo" worktree list`. Release main in every checkout yourself when safe and request a new preview. Keep the task checkout intact. Inspect locked registrations or unfinished Git operations before continuing.

For a write, use an interactive terminal. Review the fresh offline Java check and the complete proposal. Pause **all other Git and IDE writers across this repository until the command exits**, including other worktrees. Confirm the maintenance window, then confirm the exact pair separately. Press Enter to decline. Keep the window in effect until exit even after giving consent. A manual checkout can race the final registration check and leave files and index inconsistent with main. The runner coordinates its own writes on this host. It cannot exclude independent tools.

A successful command advances only local main, leaving the task branch and journal available. Use `local-status "$id"` to check the recorded result. After interruption, stop the prior writer and use `local-recover "$id"`. Recovery requires the exact recorded transaction and Git writer evidence. Uncertain effects require manual inspection. Recovery never repeats or reverses a ref update.
