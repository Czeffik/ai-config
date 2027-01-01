---
name: wallet-experiment
description: Preview the seven Wallet configurations or operate an authorized evaluation through independent assessment and reviewed publication.
disable-model-invocation: true
---

# Run the Java Wallet experiment

Use the ai-config source checkout. In Codex, read the source skill path from the first line of the adjacent `SKILL.md.ai-config`. In Claude Code, resolve the `SKILL.md` symlink. Resolve commands and links from that source checkout.

## Preview

From the checkout root with [Git, uv and Python](../../documentation/evaluations.md#run-evaluations), use the [single Wallet definition](../../tests/evals/experiments/wallet/experiment.json). Choose an owner-only evidence directory outside Git and the system temporary tree.

```sh
definition="$PWD/tests/evals/experiments/wallet/experiment.json"
wallet_series=$(mktemp -d "$HOME/.wallet.XXXXXXXX")
uv run tests/evals_runner/evaluate.py preview "$definition" > "$wallet_series/preview.json"
```

Expect five Terra workflow variants and the two Sol and Astra model variants, all at low effort. The default has one original per variant and no retries. An explicit `execution.rounds` in a private definition rotates each block independently. Record the inspected order, fingerprints, images and budgets. Preview starts no participant. Check the [matched conditions and limits](../../documentation/java-evaluations.md#repeat-the-seven-wallet-configurations).

## Run and answer

Only with explicit authorization for live model use, [qualify the disposable host](../../documentation/java-evaluations.md#authorize-a-separate-live-run) and inspect fresh plans there. Keep evidence private. Use a separate interactive PTY (`tty: true`) for each block and set `block` to `workflows` or `models`. The `wallet-operator` controls that terminal. Use the same committed answer bank across both blocks.

```sh
uv run tests/evals_runner/evaluate.py preview "$definition" --block "$block" > "$wallet_series/$block.preview.json"
plan=$(uv run python -c 'import json,sys; print(json.load(open(sys.argv[1]))["plan_sha256"])' "$wallet_series/$block.preview.json")
```

Confirm the selected block and its fresh fingerprint before launching it.

```sh
(umask 022; uv run tests/evals_runner/evaluate.py run \
  "$definition" "$wallet_series/$block-run" --block "$block" --live \
  --isolated-host --expect "$plan" --operator wallet-operator) > "$wallet_series/$block.stdout"
```

Monitor the PTY through exit. For each business question set, follow the [scenario answers](references/scenario-answers.md). Send one JSON line via `write_stdin` with the exact `ref`, `"kind":"business"`, `answer` and `source`, then a newline. Send a blank line for unsupported, conflicting or technical questions. The skills and task workflows allow up to two clarifications and use delegated approval after independent plan review. Plain and rules have no dialogue. Preserve every stop and keep any separately authorized [continuation](../../documentation/java-evaluations.md#authorize-a-separate-live-run) linked to its original.

## Assess and publish

Have a fresh independent assessor [review unlabeled candidates](../../documentation/java-evaluations.md#review-a-candidate-and-read-the-report) before seeing handoffs. Record partial blinding and preserve all assessment targets. Include judge provenance for model judgments in `assessment.json`. The shipped definition requires independent release assessment. A separate human sign-off is optional.

Collect each block after saving the independent forms. Use exit code 2 and the private report to identify incomplete evidence.

```sh
uv run tests/evals_runner/evaluate.py collect "$wallet_series/workflows-run" > "$wallet_series/workflows.collected.json"
uv run tests/evals_runner/evaluate.py collect "$wallet_series/models-run" > "$wallet_series/models.collected.json"
```

Use the [Wallet publication procedure](../../documentation/evaluations.md#publish-the-wallet-report) with the workflow directory, `--models` for the separate model block and the actual UTC date. Include a verified continuation with `--remaining` when applicable. Write the TL;DR, compare earlier results and explain stops, costs and missing grades. Fill every review placeholder and verify the score, price and token charts before installing the reviewed draft in the [Wallet report folder](../../tests/evals/experiments/wallet/).

Finish when the requested preview is recorded or both authorized blocks are assessed, collected and reported. If blocked, identify the block and the access, decision or evidence needed.
