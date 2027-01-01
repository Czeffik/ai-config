# Maintain tests and evaluation fixtures

## Installer checks

From the checkout root, run `bash tests/test_install.sh` for installer or package changes. The suite runs two groups at a time. Each process owns its temporary root and each scenario gets a fresh home and checkout. Run one group directly for diagnosis, for example `bash tests/installer/test_locations.sh`.

A good installer test runs the real entry point against a fixture and checks the exit status and affected paths. Avoid tests that apply changes to your actual home or weaken the expected outcome to accommodate a regression.

## Run and interpret evaluations

From the checkout root with uv and Python 3.12, run the regression suite and inspect Wallet without starting participant sessions.

```bash
uv run python -m unittest discover -s tests/evals_runner
uv run tests/evals_runner/evaluate.py preview tests/evals/experiments/wallet/experiment.json
```

See [operation and verification](../documentation/evaluations.md#run-evaluations) for offline checks and [Java prerequisites](../documentation/java-evaluations.md) for the launcher, images and JARs. Live usage requires explicit authorization. Compare only matched tasks and rounds with the same grading rules. Preserve missing evidence as unknown.

## Maintain experiments

Follow the [authoring guide](evals/experiments/AGENTS.md) and [publication procedure](../documentation/evaluations.md#publish-the-wallet-report). Keep evaluator code and regression tests in [evals_runner/](evals_runner/). Keep [starter files](evals/cases/projects/java/) separate from trusted [standards](evals/standards/java/). Update the explicit inventories in [java_delivery.py](evals_runner/src/infrastructure/java_delivery.py) when changing Java inputs. Keep private evidence outside Git. Only the [results index](evals/) links the maintained reports together.
