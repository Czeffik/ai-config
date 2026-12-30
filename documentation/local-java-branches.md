# Local Java task branches

Use a task branch when you want to inspect a small Java change between assignments while keeping your checkout intact. The runner records each working increment with its dependent tests. A ready branch still requires a separate integration decision. The [local Java experiment](ai-runner.md#run-a-local-java-experiment) describes the supported layouts, image, model settings and limits.

## Start and inspect

Build the package and run the [local Java preflight](ai-runner.md#run-a-local-java-experiment) first. In the same terminal, keep the verified `image` ID and stay in the ai-config root. Replace the example repository and task. The `local` command can spend ChatGPT credits.

```sh
repo=/path/to/clean-java-repo
bin/ai-runner local --repo "$repo" --image "$image" --branch feature/add-order-lookup \
  --task 'Find an order by ID and test the absent case.' --accept-credit-risk
bin/ai-runner local-status
```

Before running the next commands, set `id`, `ref` and `start` to the task ID, full branch ref and starting commit printed during reservation. The starting commit keeps the task commits visible in Git after integration. Use the same absolute `--home PATH` before each runner command if you selected a custom home. Inspection needs no credits or model login.

```sh
bin/ai-runner --json local-status "$id"
git -C "$repo" log --oneline "$start..$ref"
git -C "$repo" show "$ref"
```

Start on a clean primary checkout of direct local main. Remove no files on the runner’s behalf. Inspect staged, ignored or untracked changes, in-progress Git operations and unsupported settings before retrying. Keep the target and private state separate. Use one trusted local account and host. Keep external writers away from runner-owned resources.

The branch option authorizes isolated Git work. Choose a shareable work type and description of up to 100 characters each. Use lowercase ASCII letters and digits, single hyphens between words and a letter at the start of each segment. Examples include `feature/add-order-lookup`, `bugfix/prevent-duplicate-refunds`, `security/redact-access-tokens`, `migration/upgrade-wallet-format` and `refactor/extract-order-validation`. The runner constructs `ai-runner/<type>/<description>`. For an occupied name it reserves the first available numbered suffix starting at `-2`. Case differences in the final segment count as the same name. Conflicting prefixes, ambiguous ownership and different casing in a parent ref directory stop allocation. Use the printed branch name for the lifetime of the task.

## Review and retain

The runner creates a private linked worktree before analysis. Check the displayed plan, digest and editable paths before typing the one-time approval code. Declining retains the checkout without starting implementation. Each task must include production code and a runnable test. The first Wallet task must supply any missing SubmissionTests. The runner checks the candidate in offline Docker, obtains an independent review and records a direct child only after success. The final review covers the cumulative change. A scoped correction to committed work adds a child commit. Branch delivery permits one plan revision and two corrections across the run. Both must-fix and should-fix findings block a branch commit. Role-only settings remain supported. The default experiment’s demonstration exceptions, iteration preview and configurable limits do not apply to task branches. Combining `--branch` with `--preview` or a settings file containing `limits` is a usage error. Wider scope needs a new reviewed plan and owner approval.

Inspect parent, commit, task, check, review and pending decisions in status. Inspect the worktree directly for unverified partial edits. After a stop, the private report includes the observed edits even if no check ran. If the runner cannot verify that patch, it reports unknown files with `patchComplete` set to false. The saved verification history still describes only the recorded attempts. The runner keeps the branch, worktree and journal indefinitely. With the default home it keeps task directories and a separate worktrees directory under `~/.ai-runner-v2-local`. A custom home uses the same `-local` suffix. The Git common directory retains private coordination files under `ai-runner-local`. Keep these files and the printed report private. Do not remove or edit custody records to retry a task. No local result grants authority over registered deliveries.

## Recover an interrupted task

Use the original account, host and private home. Stop the prior writer and check its linked checkout and task ID before reconciling.

```sh
bin/ai-runner local-status "$id"
bin/ai-runner local-recover "$id"
```

Recovery compares the private journal with Git. It records a proven allocation or an exact checked child once. It never creates a missing branch, removes a partial worktree, launches a model or grants execution. An absent allocation retains its reservation. An uncertain writer, interrupted role, unbound link, staged change, replaced path or unexpected commit requires manual inspection. Keep the saved work intact. A declined plan stays declined.

Read the task phase (`task.phase` in the JSON recovery response). For `absent`, start a new task if the work is still needed. For `resumable`, check the reported branch and remaining assignments. The original task owner must renew execution and credit authorization in a terminal. It uses the recorded settings. A recovered allocation without an approved plan starts planning. An approved checkpoint continues from verified commits, which can include resuming at cumulative review.

```sh
bin/ai-runner local-resume "$id" --authorize --accept-credit-risk
```

## Integrate a reviewed branch

Use the same owner, host and private home. Redirect standard input to inspect the proposed local fast-forward without entering the confirmation flow. This uses no model or credits.

```sh
bin/ai-runner local-integrate "$id" </dev/null
```

The preview shows the repository, exact refs, full commit IDs, prospective tree, plan digest, cumulative diff, checks, review, outstanding actions and risks. A noninteractive invocation inspects recorded evidence and current refs. The fresh Java check and confirmation prompts require a terminal on both standard input and standard error. Main must still point to the original starting commit. Both refs need Git reflog coverage. If automatic branch reflogs are disabled and either log is absent, integration stops. A changed target, divergent work or unresolved review requires separate inspection. Movement of either ref during confirmation invalidates the preview, including a move away and back.

If main is checked out, inspect `git -C "$repo" worktree list`. Release main in every checkout yourself when safe and request a new preview. Keep the task checkout intact. Inspect locked registrations or unfinished Git operations before continuing.

To request a write, rerun the command in an interactive terminal from the ai-config root.

```sh
bin/ai-runner local-integrate "$id"
```

Review the fresh offline Java check and the complete proposal. Pause **all other Git and IDE writers across this repository until the command exits**, including other worktrees. Type the first displayed code to confirm the maintenance window, then type the second code to confirm the exact commit pair and tree. Press Enter to decline either prompt. A manual checkout can race the final registration check and leave files and index inconsistent with main. The runner coordinates its own writes on this host.

A successful command advances only local main, leaving the task branch and journal available. Use `local-status "$id"` to check the recorded result. After interruption, stop the prior writer and use `local-recover "$id"`. Recovery requires the exact recorded transaction and Git writer evidence. Uncertain effects require manual inspection. Recovery never repeats or reverses a ref update.
