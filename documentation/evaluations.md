# Run evaluations

Open the [results index](../tests/evals/) or the [latest Wallet report](../tests/evals/experiments/wallet/). Wallet is the only maintained experiment. The [definition](../tests/evals/experiments/wallet/experiment.json) compares five workflows and two models in separate matched blocks. One round schedules seven originals without retries. The blocks share a task and grading policy and feed one report.

## Inspect an experiment

From the checkout root with Git, uv and Python 3.12, preview one versioned JSON definition. Preview reads local inputs and resolves the participant environment without logging in, launching a participant, executing a Python grader or publishing anything. Keep the output private. It can contain prompts, local paths and grading instructions.

```bash
runner=tests/evals_runner/evaluate.py
definition=tests/evals/experiments/wallet/experiment.json
series=$(mktemp -d)
series=$(cd "$series" && pwd -P)
uv run "$runner" preview "$definition" > "$series/preview.json"
```

Check the definition path and report owner, resolved Git base and tree, task prompt, executor settings, order, grading inputs, budgets, approval policy, prices and maximum attempts. A missing round count means one. The top-level `plan_sha256` identifies this exact selection. A block selected with `--block workflows` or `--block models` has its own fingerprint. Recheck after changes to the checkout, inputs or runtime. Never approve a refreshed hash without inspecting the changes.

To add a requested evaluation of a rule, skill or workflow, follow the [single definition guide](../tests/evals/experiments/AGENTS.md) or invoke [$define-experiment](../skills/define-experiment/SKILL.md) with the intended comparison. Copy the [template](../tests/evals/experiments/template.json) into a new owner directory. Define tasks with their typed inputs and environment, select executor variants and applicable graders, set execution limits and choose reporting metrics and comparisons. A private copy can live outside this checkout. Only a new experiment with its own name and report location may publish a separate comparison.

## Rehearse and collect

For Wallet first follow the [Java and task launcher prerequisites](java-evaluations.md), including the exact local images and JARs. Build before previewing. For another definition, check only the prerequisites of its selected adapters. A Python grader requires the inspected file and pinned local image. Review custom code before running it.

Using the variables from the preview, set `hash` to the inspected `plan_sha256`. Use a fresh private destination outside Git.

```bash
uv run "$runner" run "$definition" "$series/run" --offline --expect "$hash"
uv run "$runner" collect "$series/run"
```

An offline run exercises controlled clients and real applicable checks. Its results cannot establish model quality or cost. A multi-block run journals each task and block separately in numbered directories, with an ordered `blocks.json` index. A single block uses the run directory itself. Keep each `experiment.json` checkpoint and its attempt folders together. Preserve the original checkout for historical checkpoints.

The runner writes private `report.json` and `report.md` files. Collection verifies saved evidence, reads independent assessments and regenerates these reports. It makes no participant calls and runs no grader scripts. Exit status 2 can accompany a partial report. Inspect stops, uncertain termination, pending blocks and failed or incomplete grading. An interrupted or uncertain launch counts as started. Keep its known time and usage. Compare variants within matched task rounds and include stopped and retried work when explaining costs. Missing totals stay unavailable even when a subtotal is known.

### Live authorization

Only an explicit request for the inspected live scope permits replacing `--offline` with `--live --isolated-host` on a fresh run. Confirm a trusted disposable host and dedicated login first. Keep standalone runs outside `/tmp` and its aliases. Follow the [Wallet procedure](../skills/wallet-experiment/SKILL.md) for the operator terminal, approvals and limits. A workflow with operator dialogue needs the configured `--operator wallet-operator`. Preserve the original deadline, review and answer sources. Do not retry paid calls beyond the approved definition or replace a stop.

If a Wallet workflow block stopped with undispatched originals, inspect only its ordered tail with `preview "$definition" --block workflows --remaining-from "$workflows"`. Here `workflows` is the original block directory. Use the same selection and the new fingerprint for a separately authorized run. The original journal reserves each remaining launch before dispatch. An unresolved reservation requires manual reconciliation. Keep the original and the linked run in place for collection and drafting.

### Review and regrade

Give the independent assessor the relevant frozen candidate and rubric. Keep the target identifiers intact. Record the reviewer, independence, evidence and reasons in the attempt's `assessment.json` for Wallet or `review-NAME.json` for a selected independent review. For a model judgment include the model, prompt, version and available settings under `judge`. Keep `judge` null for a human judgment. Collect after each assessment to retain its private, content-addressed copy beside the original. A later judgment concerns the same attempt. An unresolved required review cannot establish acceptance.

For an authorized repeat of deterministic checks on the frozen evidence, restore the original grader code, input files and environment first.

```bash
uv run "$runner" collect "$series/run" --regrade
```

This can execute the selected isolated grader again. Check failures and any `failed-regrade.json` privately. An incomplete repeat must preserve the previous verified grade. A changed rubric requires a separate evaluation.

## Prepare and review a report

For a complete live experiment with the summary layout, use `draft DEFINITION RUN PRIVATE_DRAFT` with the same definition and a fresh private directory. Resolve uncertain attempts, incomplete captures and required grading gaps before drafting a summary. Review the generated page against the private reports. Only after explicit publication approval, repeat the same command with `--install-reviewed`. The definition must be `NAME/experiment.json`. Maintained definitions live under [experiments](../tests/evals/experiments/). Only the owning `readme.md` is installed for a summary. Keep its generated values intact. Never copy a private manifest or raw evidence into Git. Update the shared index only when adding or relocating an experiment.

### Publish the Wallet report

Verify the measured revision, UTC date, both live plan identities, grading and independent assessments. Retain the previous [history](../tests/evals/experiments/wallet/report/history.json). Set `series` to the canonical private directory, `measured` to the measurement date in UTC (`YYYY-MM-DD`), and `workflows` and `models` to the actual block directories. Use a fresh draft path.

```bash
draft="$series/draft"
uv run "$runner" draft "$definition" "$workflows" "$draft" --models "$models" --date "$measured"
```

For a grouped run use the run root in place of `"$workflows"` and omit `--models "$models"`. For an authorized continuation add `--remaining "$remaining"` with the linked run directory. Keep the same arguments through installation. Confirm every original including stops, the shared task, settings, grader, runtime, rates, revision and any continuation fingerprint. Repeating the latest pair with the same observations adds no point. Offline fixtures and retries cannot enter the series.

1. The reporting agent replaces each `{{…}}` in the draft with concise English analysis. Start with the verdict, a strength and a failure. Compare product passes, clean deliveries, releases, tokens, time and estimated USD against the previous measurement. Explain confounders and recommend the next test. Identify the reviewed evidence, the source of any additional diagnostics, the bank revision when enabled and any limitations in blinding. Do not invent missing observations.
2. Reconcile all attempts with the two private reports and their plan IDs. Include stopped work. Asterisked subtotals are incomplete. Keep known zeroes separate from unavailable values. Check that the release and product judgments match the independent assessment and automated checks respectively. Exclude raw text, participant or session identifiers, local paths and credentials.
3. Check the three SVGs in the draft. Each plot compares the same seven configurations on shared linear axes. Start price and token counts at zero. The score axis includes all observed scores up to nine. Columns are original rounds in measurement order. The legend lists values for ties and close observations. The score is the count of passed hidden scenarios when all nine were observed. Missing data breaks the line. The price uses only complete participant API estimates at the dated rates. Plot total input plus output once, including cached input and reasoning within those counts. Exclude partial token totals even if the known subtotal appears on the page. The plots show up to six rounds and keep older values in JSON. Label changes in conditions explicitly. Earlier runs are descriptive context when protocols differ.

After independent review and explicit publication approval, install only the reviewed [page](../tests/evals/experiments/wallet/readme.md), history and three charts. Preserve the [template](../tests/evals/experiments/wallet/report-template.md), definition and navigation.

```bash
uv run "$runner" draft "$definition" "$workflows" "$draft" --models "$models" --date "$measured" --install-reviewed
git diff -- tests/evals/experiments/wallet
```

Allow one publication per owner at a time. A stale history requires a fresh draft and review. On interruption preserve the previous edition in `.report-install`. Repeat the reviewed installation with the same inputs to recover it before proceeding. If the owner or files changed, stop and reconcile with the verified prior edition. Never commit a mixed edition. Verify the rendered links, all three expandable charts, history and table values. Check the full diff for private content, placeholders, duplicate filenames or unrelated changes.

## Verify the runner

Run the following checks from the repository root. See [Java verification](java-evaluations.md) for opt-in Docker, launcher and macOS checks and [package verification](contributing.md) for the installer and client discovery.

```bash
uv run python -m unittest discover -s tests/evals_runner/tests/unit -t tests/evals_runner
uv run python -m unittest discover -s tests/evals_runner/tests/integration -t tests/evals_runner
uv run python -m unittest discover -s tests/evals_runner/tests/functional -t tests/evals_runner
uv run python -m unittest discover -s tests/evals_runner
git diff --check
```

For the isolated Python grader checks, set `AI_EXPERIMENT_PYTHON_IMAGE` to the full `sha256:` ID of a trusted local image with a `python` executable running Python 3. The tests use disposable evidence and no model sessions.

```bash
uv run python -m unittest discover -s tests/evals_runner -p test_python_grader.py
uv run python -m unittest discover -s tests/evals_runner -p test_private_experiment.py
```
