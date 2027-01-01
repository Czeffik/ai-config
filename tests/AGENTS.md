# Maintain tests and evaluation fixtures

## Installer checks

From the checkout root, run `bash tests/test_install.sh` for installer or package changes. The suite runs two groups at a time. Each process owns its temporary root and each scenario gets a fresh home and checkout. Run one group directly for diagnosis, for example `bash tests/installer/test_locations.sh`.

A good installer test runs the real entry point against a fixture and checks the exit status and affected paths. Avoid tests that apply changes to your actual home or weaken the expected outcome to accommodate a regression.

## Run and interpret evaluations

From the checkout root with uv and Python 3.12, run the regression suite and preview case discovery without starting participant sessions.

```bash
uv run python -m unittest discover -s tests/evals_runner
uv run tests/evals_runner/evaluate.py --plan
```

The decision preview includes 30 cases and 84 attempts. Use `--plan --suite SUITE` to inspect one decision suite and `matrix --plan` to preview the full model and effort grid. Use the [evaluation guide](../documentation/evaluations.md#run-evaluations) for project and diagnostic checks. For [matched Wallet experiments](../documentation/java-evaluations.md#run-and-replay-an-offline-experiment), build the task launcher before enabling the Docker-backed adapter test. A live measurement requires an explicit request.

Follow the [report maintenance instructions](evals/AGENTS.md) when publishing or updating evaluation results.

Read the matched conditions and individual criteria before interpreting a score difference. A decision attempt passes with at least 80 points and every critical check passing. Missing evidence is unverified and a client error has no grade. Compare scores and costs only where the cases, conditions and evidence support the comparison. See [how to resume an interrupted matrix](../documentation/evaluations.md#resume-an-interrupted-matrix) using the original revision when snapshots are incompatible.

## Maintain evaluation cases

Keep runner and regression code in [evals_runner/](evals_runner/) and evaluation data in [evals/cases/](evals/cases/). Keep research diagnostics under `cases/diagnostics/` and Shuttle and Java projects under `cases/projects/`. Keep participant starter code and trusted grading separate. Keep raw answers, logs and other private outputs out of Git. New starter and diagnostic files must appear in the explicit inventories so only intended files are copied. Update `SHUTTLE_FILES` in `evals_runner/src/infrastructure/artifacts.py`, the applicable `*_FILES` inventory in `evals_runner/src/infrastructure/java_delivery.py`, or `SOURCE_FILES` in `evals_runner/src/infrastructure/fixtures.py`.

Add decision cases to `tests/evals/cases/decisions/<suite>/`. Choose the skill or `rules` suite that governs the behavior. Use synthetic evidence and an explicit rubric following the [case authoring guide](../documentation/evaluations.md#add-a-case). In paired cases, keep participant inputs identical apart from the intended condition. Run the regression suite and preview the affected suite to verify discovery and the intended attempts.

To retire a case, record why its comparison is no longer needed and what still checks the behavior, where applicable. Remove its active fixture and catalog references, then run the checks above for the remaining catalog. Update documented counts and preserve published observations in Git with their original revision and rubric. A changed catalog starts a new comparison series.
