# Deliver a task in an agent session

Use this workflow when you want to decide the business behavior and architecture, then review a tested local change. Paste the task, including relevant Jira text. The planning coordinator asks about tradeoffs and stops after recording your approval of the reviewed plan. It returns the run ID, integration worktree and a fresh-session invocation. The fresh `$implement-change ID` session (or `/implement-change ID` in Claude Code) verifies the approved checkpoint and Git state before assigning work. There is no Jira client, background model service, push, merge request or automatic merge.

See the [CLI guide](ai-runner.md) for first use from a terminal, command syntax, decisions and troubleshooting.

## Start a session

Use a Git project with an initial commit, a client that supports fresh agents, Bash, host Python 3, and a running local Docker engine with the trusted `python:3.12-slim` image. Inspect it with `docker image inspect python:3.12-slim`. If missing, obtain it deliberately with `docker pull python:3.12-slim` before starting. The state commands refuse to pull images. Git, Docker and project-specific checks need appropriate permissions. Missing permissions or unavailable required models block dependent steps.

After the [shared installation](installation.md), start a new session in the project. Example request for Codex (use `/deliver-task` in Claude Code):

> $deliver-task PROJ-123. Here is the ticket text. Allow a clerk to refund a payment in parts. Preserve the existing audit history. Discuss validation, duplicate requests and recovery with me.

A ticket key alone is insufficient without access to the actual requirements. Expect a run ID, the saved plan reference, alternatives and examples. Approve only the exact reviewed plan you want implemented. Ask for revisions before approving the plan. The saved plan is the authoritative agreement for this run; read it with `ai-runner plan ID` using the same Docker context and volume. If you lose the run ID, use `ai-runner list` to find it and its integration worktree. Keep its substantive decisions self-contained and pin any external source versions.

## Storage and isolation

Each CLI call runs Python and its standard-library SQLite driver inside a short-lived network-disabled Docker container. This reuses the evaluation runtime and needs no database server or additional packages. Bash observes the Git worktree on the host; host Python 3 is also used when inferring a single card during assignment and for check and resume operations. Only the state program, its arguments and a named volume enter the container. SQLite stores the private saved plan, run state and event history at `/state/runs.sqlite3` inside the `ai-config-delivery` Docker volume (or the volume named by `AI_DELIVERY_VOLUME`). The plan is not a file in the project worktree. The volume survives container removal and Docker restarts on the same engine. It does not back up Git worktrees. Losing the volume, pruning it or resetting Docker can destroy the history.

Use a trusted private Docker context. A named volume and file permissions do not isolate users who control the same daemon. Keep credentials, raw logs, sensitive ticket content and personal data out of arguments and evidence. Use short sanitized summaries and references. Records remain until you deliberately retire the volume. To separate projects or experiments, export `AI_DELIVERY_VOLUME` with a distinct volume name and reuse it on every call and resume. Protect the volume and the project worktrees together. No automatic cleanup runs.

[Inspect saved runs](ai-runner.md#run-and-assignment-commands) without launching models. Status is the last recorded state; inspect Git again before acting. Different IDs may run concurrently. Give each run its own integration branch and worktree, and each writing agent a separate branch and worktree. Isolate other mutable resources such as ports and database fixtures too. Keep one coordinator per run. Do not have another writer, including a background checkout or rebase, modify its integration worktree.

## Recovery

Runs created before the saved-plan workflow remain readable with `list`, `status` and `compare`, but this runner rejects further changes to them. Preserve their volume and worktrees; use the original runner revision to recover an unfinished legacy run. This runner does not migrate, reset or delete those records.

Resume with the same Docker context and volume only after the previous coordinator and outstanding writers have stopped. Compare history, decisions, branch, HEAD, index, working tree and worker changes; reuse only matching evidence. Follow the [resume and recovery commands](ai-runner.md#conversation-and-manual-intervention).

Git operations and database writes are separate, so an interrupted operation may leave a worktree or commit without its receipt. Inspect ownership and Git state before registering or retrying anything. Never overwrite an existing path, force a branch or recreate an assignment blindly. Stop on unrelated commits, changed history, missing worktrees or uncertain ownership; preserve the evidence and agree on recovery before proceeding. The [troubleshooting guide](ai-runner.md#troubleshooting) describes the checks and retry conditions.

SQLite transactions commit state and event together. After interruption, inspect status before retrying. Check both host and container processes have exited before removing a stale lock; never remove a live lock.

If the agreement changes, separate pending code from planning changes, retain earlier evidence and obtain fresh plan review and approval. Recheck the integrated result after corrections. If the target branch has advanced, reassess conflicts and repeat affected verification before integrating into that branch. The workflow never rebases or publishes automatically. See the [approval and correction commands](ai-runner.md#plan-implementation-and-acceptance-gates).

The CLI checks transition order and Git identities. Review, approval, check results, assignment scope and walkthrough content are attestations supplied by the coordinator. Anyone with direct Git or Docker access can bypass the procedure. Verify evidence at handoff. A conversation ending does not schedule future execution.

## Evaluate the workflow

Run the scripted checks or plan a separate live rehearsal using the [evaluation guide](evaluations.md#evaluate-the-delivery-workflow). The installed skill runs Python inside Docker.

For a disposable local rehearsal of a blocked refund, independent work, restart,
clarification and final handoff, run from the checkout root:

```bash
uv run python -m unittest discover -s tests/evals_runner -p 'test_execution*.py'
```

The functional scenario uses temporary Git worktrees, SQLite and bounded local
scripted actors. It checks the preserved question, launch counts, reviewed
receipts, three integrated commits and one verified HEAD awaiting human review.
The checks, reviews, clarification and walkthrough are simulated evidence: they
are not user acceptance or proof of cost savings. No model sessions or human
notifications are started. The temporary state is deleted after the test; any
failure remains visible in the test output. The loop's explicit per-call limits
are set in the scenario, and interrupted or uncertain real work still requires
manual inspection as described above.
