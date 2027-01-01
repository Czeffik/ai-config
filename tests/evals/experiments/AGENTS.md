# Author an evaluation experiment

An experiment compares defined workflows or settings against the same observable task criteria. Each experiment owns one versioned JSON definition and one report. Use the [template](template.json) for a new experiment or consult the [Wallet definition](wallet/experiment.json) and its [published results](wallet/readme.md) for a matched comparison. Keep private projects and runs outside Git.

In Codex, invoke `$define-experiment` with the task you want to measure. In Claude Code, use `/define-experiment`. The skill prepares the definition and previews it. Follow the [operator guide](../../../documentation/evaluations.md#run-evaluations) to execute or collect a run.

## Copy and preview a disposable experiment

Run these commands from the ai-config checkout root with Git, uv and Python 3.12. They create a disposable Git repository and copy the template outside the checkout. The `review` grader remains pending until an independent finding is recorded.

```bash
experiment=$(mktemp -d)/disposable
mkdir -p "$experiment/repo"
cp tests/evals/experiments/template.json "$experiment/experiment.json"
git -C "$experiment/repo" init --quiet --template= --object-format=sha1 -b main
printf 'Disposable project\n' > "$experiment/repo/README.md"
git -C "$experiment/repo" add README.md
git -C "$experiment/repo" -c core.hooksPath=/dev/null -c user.name='Evaluation author' \
  -c user.email='author@example.invalid' commit --quiet --no-gpg-sign -m 'Start the project'

uv run python - "$experiment/experiment.json" <<'PY'
import json
from pathlib import Path
import sys

path = Path(sys.argv[1])
definition = json.loads(path.read_text())
definition["name"] = "disposable"
definition["tasks"][0]["prompt"] = "Deliver a file named answer.txt containing ready and commit the file."
definition["graders"][0]["rubric"] = "Verify the frozen answer.txt contains ready. Cite the file and observed value."
path.write_text(json.dumps(definition, indent=2) + "\n")
PY

uv run tests/evals_runner/evaluate.py preview "$experiment/experiment.json" > "$experiment/preview.json"
```

The preview for this example has one task, one block, one original and no retries. Inspect the resolved Git commit and tree, variant, requested settings, applicable grader, report owner and `plan_sha256`. Preview starts zero participant sessions and reads Python grader bytes for their fingerprint. Plugin execution begins only when grading is authorized and its prerequisites are available.

## Definition fields

Use `version` `1` and a stable `name` for the experiment. Supply `tasks`, `executors`, `graders`, `execution` and `reporting`. Names are 1–48 letters, digits, underscores or hyphens. Names are unique within each list. References select known names once. Each task needs an eligible executor block and at least one applicable grader. JSON fields are validated against the selected options.

### Tasks and participant inputs

- `tasks[]` requires `name`, `prompt`, `inputs` and `environment`. A generic `prompt` is the actual instruction text. State the observable behavior, permitted edits, deliverables and public checks. Place any files used by the task in its selected Git tree.
- The runnable input is one `inputs[]` entry with `name`, `type` `git`, `source` and `revision`. `source` is a local repository or complete Git bundle. Relative paths resolve from `experiment.json`. `revision` selects a commit, such as a branch, tag or full commit ID. Prefer the full ID for repeatable measurements. The participant gets a separate primary `main` checkout with only that commit's reachable history and tracked files. Dirty source files, other branches and later commits stay outside it. Review earlier reachable history for private material as well as the selected tree. Preview rejects the exact bytes of a selected Python grader anywhere in that history.
- Generic tasks use `environment` `{"network": false}`. The trusted Wallet entry uses `source` `wallet-starter`, the pinned revision in its definition and `prompt` `TASK.md`. Its environment selects a local JDK `image` by ID, `network: false`, `setup: []` and `checks: ["public", "submitted"]`. Native `task` variants also require `task_image` by ID.
- Use separate tasks for independent projects. Preview rejects multiple inputs to one task, remote Git sources, plain folders, websites and document inputs. Source checkout support is limited to complete SHA-1 history and regular files at the selected tree. Shallow or partial stores, alternates, linked source checkouts, incremental bundles with prerequisites, Git LFS filters, symlinks and submodules require a different input.

### Executor blocks and comparisons

- `executors[]` requires `name`, a list of `tasks`, `factor`, `settings` and `variants`. A block runs each variant for each eligible task per round. Keep unrelated tasks or changes in separate comparisons. `start` defaults to `0` and can be any index through the last variant. That index selects the first variant in round one, and each later round rotates the order.
- `settings` requires `model`, `effort` and `service_tier`. Supported OpenAI models are `gpt-6.3-astra`, `gpt-6.2-astra`, `gpt-6.2-sol`, `gpt-6-astra`, `gpt-6.1-terra` and `gpt-6-luna`. Effort is `low`, `medium` or `high`. The service tier is `default`, `standard` or `priority`. Check observed settings before interpreting the comparison.
- `variants[]` requires `name` and `adapter`. `plain` runs standalone without shared guidance. `rules` supplies the shared rules. `skills` also supplies the supported planning and implementation skills. The native AI Runner `task` adapter requires the Wallet environment, `service_tier` `default` and `parallelism` `1`–`4`. Its optional `planning_mode` is `detailed` by default or `single`.
- `factor` is `workflow`, `model`, `effort`, `service_tier`, `parallelism` or `planning_mode`. For a model, effort or service tier comparison, give each variant a distinct `value` for that setting and keep workflow fixed. For `parallelism` or `planning_mode`, use `task` variants and vary only the named dimension using its corresponding variant field. A `workflow` comparison uses distinct workflows and describes their combined changes.
- Wallet regression blocks can optionally set `fixtures`, an object keyed by planned original ID such as `r1-1`. The default is `reference`. Supported standalone scenarios include `dirty`, `timeout`, `starter`, `no-output`, `tampered`, `weak-tests`, `known-bad`, `incomplete`, `mismatch`, `access-reported` and `read-denied`. `skills` adds `blocked`, `provisional`, `question`, `review-failed`, `stale-review` and, with human approval, `denied`. Native `task` uses `reference`, `multi-step` or `question`. Detailed planning also supports `terra-guidance-stop`, `terra-assignment-stop` and `terra-recovery`. Use the same fixture within a matched non-workflow round. Leave `fixtures` out of a live definition.

### Execution controls

| Field | Supported values |
| --- | --- |
| `rounds` | Optional integer `1`–`1000`. The default is `1`. A round schedules one original per variant and task. |
| `budgets` | Required `attempt_seconds` `1`–`86400`, `call_seconds` `1`–`1800`, native `task_calls` `1`–`48` and `task_token_threshold`. The threshold is `null` or a positive integer up to 2⁵³ − 1. |
| `approval` | Required `task_plan` `delegated`, `skills_plan` `delegated` or `human`, and Boolean `human_release`. The latter is `false` for generic tasks. Human plan approval needs a live terminal. |
| `retry` | Required `limit` `0`–`10` and `on`. Use `[]` for zero retries. A positive limit requires distinct stops from `error`, `timeout` and `no-output`. Each retry remains linked to its original. |
| `operator` | Optional Wallet-only `responder` and `max_revisions` `1`–`48`. Operate using the named responder and eligible planning phases. |
| `price` | Optional `date` as `YYYY-MM-DD` and `rates` keyed by supported model. Each rate has decimal strings `uncached_input`, `cached_input` and `output` in USD per million tokens. Omitting the card leaves estimates unavailable. |

### Graders and acceptance

Each `graders[]` entry requires `name`, `tasks` and Boolean `required`. Choose one implementation. Keep the rubric, trusted checks and reference answers outside the participant tree and its reachable history. The runner compares results against the task's contract. The grader implements the task-specific assertions.

- `builtin: "review"` requires a nonempty `rubric`. Give an independent reviewer observable criteria and request evidence from the frozen candidate. The assessment binds to that exact attempt, candidate and rubric.
- `builtin: "wallet"` applies only to the trusted Wallet task. It requires `required: true`, `range: [0, 9]`, `minimumScore: 9` and the existing separate product, clean delivery and release gates.
- `python` names one regular `.py` file under the experiment directory. Use a relative path without symlinks, hard links or `..`. Supply an `image` with a pinned local `sha256:` image ID and `evidence` selected from `source`, `commits` and `response`. The Python 3 container runs without network as an unprivileged user. The image must already exist locally and have no declared volumes. The script and selected evidence are mounted read-only. Source is the anonymous tree at `/desk`, history is `/desk/commits.txt` and the handoff is `/desk/response.txt`. The script receives one stdin JSON object with `evidence`, `path`, `prompt` and `range`, and emits one UTF-8 JSON object to stdout.

For a completed response-only task, the runner retains the response and unchanged Git base. The commit evidence lists only new commits in topological order, with merge changes relative to the first parent. Grader diagnostics on stderr share the process output limit with stdout.

The result fields are `status`, `score`, `reason` and `evidence`. Status is `pass`, `fail`, `reported`, `unverified`, `incomplete` or `error`. Supply a nonempty reason and a string for evidence. Include concrete evidence for observed outcomes or scores. Use `null` for an unavailable score. Process errors and missing evidence remain distinct from an observed failure or zero.

For scores, the optional `range` is `[lower, upper]` with finite, increasing bounds. A positive `weight` requires a range. The weighted result averages normalized components using `(score − lower) / (upper − lower)` and remains unavailable if any weighted score is missing. A required grader can use `minimumScore` within its raw range. Its result applies independently of the weighted result. An optional diagnostic can omit its score. Wallet uses its existing raw count and release rules.

#### Local Python example

For the disposable project above, create `$experiment/graders` and save this example there as `check.py`. It checks the delivered value in the frozen file and reports a valid failure when the value is absent. Keep `graders` beside the definition, outside `repo`.

```python
import json
from pathlib import Path
import sys

request = json.load(sys.stdin)
answer = Path(request["path"]) / "answer.txt"
passed = answer.is_file() and answer.read_text().strip() == "ready"
print(json.dumps({
    "status": "pass" if passed else "fail",
    "score": 1 if passed else 0,
    "reason": "Check the delivered answer.",
    "evidence": "answer.txt contains ready." if passed else "The expected answer is missing.",
}))
```

Replace `LOCAL_PYTHON_IMAGE` with the name of a qualified, already-loaded local Python 3 image. Store its immutable image ID in the definition and preview again.

```bash
grader_image=$(docker image inspect --format '{{.Id}}' LOCAL_PYTHON_IMAGE)
uv run python - "$experiment/experiment.json" "$grader_image" <<'PY'
import json
from pathlib import Path
import sys

path = Path(sys.argv[1])
definition = json.loads(path.read_text())
definition["graders"] = [{
    "name": "check", "python": "graders/check.py", "image": sys.argv[2],
    "tasks": ["edit"], "required": True, "evidence": "source", "range": [0, 1], "weight": 1,
}]
path.write_text(json.dumps(definition, indent=2) + "\n")
PY
uv run tests/evals_runner/evaluate.py preview "$experiment/experiment.json" > "$experiment/preview.json"
```

### Reporting

`reporting` requires `layout` and a nonempty list of distinct `metrics` chosen from `score`, `acceptance`, `tokens` and `cost_usd`. Use `summary` for new experiments. The specialized `wallet` layout requires the matched Wallet workflows and models blocks. Optional `baseline` maps an executor block name to one of that block's variants. Pair differences use matched originals from the same task and round. A single variant has individual results. Keep unavailable totals and known subtotals visible. Interpret one round as an observation.

## Verify and operate the definition

Check that the preview resolves all named inputs and graders, retains the expected comparison factors, lists the intended schedule and limits, and identifies the report owner. Review whether the selected tree and its history, prompt and guidance contain only participant-visible material. If the definition, prompt, source revision, runtime, grader or effective settings change, inspect a fresh plan.

Run the disposable fixture with its inspected fingerprint. The scripted offline participant exercises the local protocol. A configured Python grader still requires the pinned local image. Review the saved Markdown and JSON and verify whether grading and accounting are complete.

```bash
plan_sha=$(uv run python -c 'import json, sys; print(json.load(open(sys.argv[1]))["plan_sha256"])' "$experiment/preview.json")
uv run tests/evals_runner/evaluate.py run "$experiment/experiment.json" "$experiment/run" --offline --expect "$plan_sha"
uv run tests/evals_runner/evaluate.py collect "$experiment/run"
```

Use `--live --expect HASH --isolated-host` only for an explicitly authorized measurement on a qualified host. Review [operator requirements](../../../documentation/evaluations.md#run-evaluations) before dispatch. `collect RUN --regrade` reruns applicable deterministic graders against the same frozen original. Check capture, grade findings, required outcomes, acceptance, stops and any evidence gaps separately. Preserve private run directories, prompts, responses, patches, transcripts, assessments, operator answers and credentials outside published results.

`draft DEFINITION RUN PRIVATE_DRAFT` builds a private publication candidate from the owning experiment's verified live evidence. Installation uses the reviewed draft with `--install-reviewed` and requires the owning `name/experiment.json`. Generic summary publication includes only approved public counts, identifiers and outcomes. Wallet additionally needs `--date YYYY-MM-DD`, with `--models MODELS` for separate model results and `--remaining TAIL` for an eligible verified continuation. Follow the [Wallet publication procedure](../../../documentation/evaluations.md#publish-the-wallet-report) for the page, history and charts.
