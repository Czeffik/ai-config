# Deliver a task in an agent session

Use this workflow when you want to decide the business behavior and architecture, then review a tested local change. Paste the task, including relevant Jira text. The coordinator stays in the conversation, asks about tradeoffs, delegates and integrates work. It stops for your plan approval and again for your review of the finished change. There is no Jira client, background model service, push, merge request or automatic merge.

See the [CLI guide](ai-runner.md) for terminal startup, decision commands and troubleshooting.

## Start a session

Use a Git project with an initial commit, a client that supports fresh agents, Bash, and a running local Docker engine with the trusted `python:3.12-slim` image. Inspect it with `docker image inspect python:3.12-slim`. If missing, obtain it deliberately with `docker pull python:3.12-slim` before starting. The state commands refuse to pull images. Git, Docker and project-specific checks need appropriate permissions. Missing permissions or unavailable required models block dependent steps.

After the [shared installation](installation.md), start a new session in the project. Example request for Codex (use `/deliver-task` in Claude Code):

> $deliver-task PROJ-123. Here is the ticket text. Allow a clerk to refund a payment in parts. Preserve the existing audit history. Discuss validation, duplicate requests and recovery with me.

A ticket key alone is insufficient without access to the actual requirements. Expect a proposed run ID, a link to the plan, alternatives and examples. Approve only the exact reviewed plan you want implemented. Ask for revisions at either checkpoint. The plan in `documentation/tasks/<id>/plan.md` is the authoritative agreement for this run. Keep its substantive decisions self-contained and pin any external source versions.

## Storage and isolation

Each CLI call runs Python and its standard-library SQLite driver inside a short-lived network-disabled Docker container. This reuses the evaluation runtime and needs no additional host runtime, database server or packages. Bash observes the Git worktree on the host. Only the state program, its arguments and a named volume enter the container. SQLite stores run state and event history at `/state/runs.sqlite3` on `ai-config-delivery`. The volume survives container removal and Docker restarts on the same engine. It does not back up Git worktrees. Losing the volume, pruning it or resetting Docker can destroy the history.

Use a trusted private Docker context. A named volume and file permissions do not isolate users who control the same daemon. Keep credentials, raw logs, sensitive ticket content and personal data out of arguments and evidence. Use short sanitized summaries and references. Records remain until you deliberately retire the volume. To separate projects or experiments, export `AI_DELIVERY_VOLUME` with a distinct volume name and reuse it on every call and resume. Protect the volume and the project worktrees together. No automatic cleanup runs.

From the ai-config checkout, inspect saved runs without launching models:

```bash
./ai-runner list
./ai-runner --json status PROJ-123
```

Replace `PROJ-123` with the run ID. The status includes the event history. Treat it as the last recorded state. Inspect Git again before acting. Different IDs may run concurrently. Give each run its own integration branch and worktree, and each writing agent a separate branch and worktree. Isolate other mutable resources such as ports and database fixtures too. Keep one coordinator per run. Do not have another writer, including a background checkout or rebase, modify its integration worktree.

## Recovery

- Resume with `$deliver-task Resume PROJ-123` and the same Docker context and volume. First establish that the previous coordinator and any outstanding writers have stopped. Compare history, decisions, branch, HEAD, index, working tree and worker changes. Reuse only matching evidence.
- Git operations and database writes are separate. If worktree creation succeeded before registration, inspect the existing branch, path, clean state and expected starting commit. Register it only after confirming ownership. Never overwrite an existing path, force a branch or recreate an assignment blindly.
- If a commit succeeded before its receipt, inspect the commit and status. Repeat only `record` if the direct parent and reviewed tree still match and the receipt is missing. A recorded commit must not be repeated. Stop on unrelated commits, changed history, missing worktrees or uncertain ownership. Preserve the evidence and agree on recovery before proceeding.
- If a process stops during a state change, inspect status before any retry. SQLite transactions commit the state and event together. A stale command lock requires checking both host and container processes have exited before removing only the reported empty lock directory with `rmdir`. Never remove a live lock.
- If the agreement changes, separate pending code from planning changes, retain the earlier evidence and obtain fresh plan review and approval. Recheck the integrated result after corrections. If the target branch has advanced, reassess conflicts and repeat affected verification before integrating into that branch. The workflow never rebases or publishes automatically.

The CLI checks transition order and Git identities. Review, approval, check results, assignment scope and walkthrough content are attestations supplied by the coordinator. Anyone with direct Git or Docker access can bypass the procedure. Verify evidence at handoff. A conversation ending does not schedule future execution.

## Evaluate the workflow

Run the scripted checks or plan a separate live rehearsal using the [evaluation guide](evaluations.md#evaluate-the-delivery-workflow). The installed skill runs Python inside Docker.
