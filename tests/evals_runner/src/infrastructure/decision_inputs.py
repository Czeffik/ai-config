"""Discover and fingerprint decision inputs independently of evaluation commands."""

from dataclasses import asdict
import subprocess

from infrastructure.artifacts import CASES_DIR, MEASURED_PATHS, REPO
from domain.benchmark import PASS_MARK, build_case
from domain.parsing import parse_answer
from domain.trials import digest
from infrastructure.participant import SETTINGS


def catalog():
    """Verify decision-suite coverage for the measured catalog."""
    skills = {p.parent.name for p in (REPO / "skills").glob("*/SKILL.md") if p.read_text().strip()}
    cases = []
    for path in sorted((CASES_DIR / "decisions").glob("*/*.json")):
        try:
            cases.append(build_case(path.parent.name, path.stem, parse_answer(path.read_text())))
        except ValueError as error:
            raise ValueError(f"{path}: {error}") from error
    suites = {case.suite for case in cases}
    expected = skills | {"rules"}
    # Dedicated integration and recipe tests cover operator workflows and conflict resolution.
    missing = expected - suites - {"resolve-conflict", "ai-runner", "wallet-experiment"}
    unknown = suites - expected
    if missing or unknown:
        raise ValueError(f"Unmatched skill or suite: {sorted(missing | unknown)}")
    return cases


def protocol(cases, model, effort, client, observed_effort=None):
    settings = {"version": 1, "cases": [asdict(c) for c in cases], "controls": SETTINGS,
                "threshold": PASS_MARK, "model": model, "effort": effort, "client": client}
    if observed_effort is not None:
        settings["observed_effort"] = observed_effort
    return digest(settings)


def measured_revision():
    changes = subprocess.check_output(
        ["git", "--no-optional-locks", "status", "--porcelain", "--untracked-files=all", "--", *MEASURED_PATHS],
        cwd=REPO, text=True)
    if changes:
        raise ValueError(f"Commit the measured inputs before publishing a comparison:\n{changes}")
    return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=REPO, text=True).strip()
