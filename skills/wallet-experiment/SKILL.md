---
name: wallet-experiment
description: Preview the seven Wallet configurations or operate an authorized autonomous evaluation through independent assessment and publication of the GitHub report.
disable-model-invocation: true
---

# Run the Java Wallet experiment

Use the ai-config source checkout. Installed Codex gives its skill path on line one of the adjacent `SKILL.md.ai-config`. In Claude Code resolve the `SKILL.md` symlink. Resolve commands and links from source.

## Prepare

From the checkout root with [Git, uv and Python](../../documentation/evaluations.md#run-evaluations), prepare outside Git and the temporary tree. Preview starts no sessions.

```bash
wallet_series=$(mktemp -d "$HOME/.wallet.XXXXXXXX")/wallet
uv run tests/evals_runner/evaluate.py experiment prepare "$wallet_series"
```

Inspect both previews. Record fingerprints, images, budgets and schedule. Expect five Terra workflows and two Sol/Astra arms at low effort, one original each with no retries. `--rounds N` rotates each block by round. Verify [matched inputs and limits](../../documentation/java-evaluations.md#repeat-the-seven-wallet-configurations).

## Run and answer

Only with explicit live authorization, [qualify the disposable host](../../documentation/java-evaluations.md#authorize-a-separate-live-run), then prepare and inspect fresh plans there. Use the same committed answer bank across both blocks. Keep evidence private and participants isolated.

You are `wallet-operator`. Use a separate interactive PTY (`tty: true`) for each block. Set `wallet_series` to the prepared absolute path and `block` to `workflows` or `models`. Use that block’s inspected fingerprint as `plan`.

```bash
umask 022
uv run tests/evals_runner/evaluate.py experiment run \
  "$wallet_series/$block.json" "$wallet_series/$block-run" --live \
  --isolated-host --expect "$plan" --operator wallet-operator > "$wallet_series/$block.stdout"
```

Monitor the PTY through exit. For each business question set, use the [scenario answers](references/scenario-answers.md) consistently across both blocks. Send one JSON line via `write_stdin` with the exact `ref`, `"kind":"business"`, `answer` and `source`, then newline. Send a blank line for any unsupported, conflicting or technical question. Preserve stops. Skills and task planning allow two clarifications and delegated approval after independent review. Plain and rules have no dialogue.

## Assess and publish

Have a fresh independent agent [assess unlabeled candidates](../../documentation/java-evaluations.md#review-a-candidate-and-read-the-report) before seeing handoffs. Record any identifying metadata and preserve assessment targets. No human sign-off is required. Collect each block, including incomplete grades (exit 2).

```bash
uv run tests/evals_runner/evaluate.py experiment collect "$wallet_series/$block-run" > "$wallet_series/$block.collected"
```

[Draft and publish](../../documentation/evaluations.md#publish-the-wallet-report) the report in `tests/evals/readme.md`. Write the TL;DR, compare previous results and explain stops, costs and missing grades. Verify the score, price and token charts.

Finish when both previews are recorded or both authorized blocks are assessed, collected and reported. If blocked, identify the block and missing prerequisite or evidence.
