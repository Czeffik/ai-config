# Maintain tests and evaluation fixtures

- Use [the installer suite](test_install.sh) for lifecycle and package checks. Use disposable homes and fixture checkouts when testing filesystem effects.
- A good installer test runs the real entry point against a fixture and checks the exit status and affected paths. Avoid tests that apply changes to your actual home or weaken the expected outcome to accommodate a regression.
- Keep evaluation inputs and trusted grading separate. For paired decision cases, keep participant inputs identical apart from the intended condition. Keep raw answers, logs and other private outputs out of Git. Follow the [evaluation guide](../documentation/evaluations.md).
- From the checkout root, run `bash tests/test_install.sh` for installer or package changes. Run `uv run python -m unittest discover -s tests/evals` for evaluation changes and `uv run tests/evals/evaluate.py --plan` to validate case discovery without starting participant sessions.
