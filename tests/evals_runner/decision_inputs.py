"""Discover and fingerprint decision inputs independently of evaluation commands."""

from dataclasses import asdict
from hashlib import sha256
import json
import subprocess

from artifacts import CASES_DIR, MEASURED_PATHS, REPO
from benchmark import PASS_MARK, build_case
from fact_checks import parse_answer
from participant import SETTINGS


def catalog():
    """Require coverage for every implemented skill, while accepting empty placeholders."""
    skills = {p.parent.name for p in (REPO / "skills").glob("*/SKILL.md") if p.read_text().strip()}
    cases = []
    for path in sorted((CASES_DIR / "decisions").glob("*/*.json")):
        try:
            cases.append(build_case(path.parent.name, path.stem, parse_answer(path.read_text())))
        except ValueError as error:
            raise ValueError(f"{path}: {error}") from error
    difference = {case.suite for case in cases} ^ (skills | {"rules"})
    if difference:
        raise ValueError(f"Unmatched skill or suite: {sorted(difference)}")
    return cases


def trials(cases):
    for index, case in enumerate(cases):
        # Reverse adjacent comparisons to vary which condition goes first.
        for condition in (case.conditions if index % 2 == 0 else case.conditions[::-1]):
            yield case, condition


def digest(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def protocol(cases, model, effort, client, observed_effort=None):
    settings = {"version": 1, "cases": [asdict(c) for c in cases], "controls": SETTINGS,
                "threshold": PASS_MARK, "model": model, "effort": effort, "client": client}
    if observed_effort is not None:
        settings["observed_effort"] = observed_effort
    return digest(settings)


def measured_revision():
    changes = subprocess.check_output(
        ["git", "status", "--porcelain", "--untracked-files=all", "--", *MEASURED_PATHS], cwd=REPO, text=True)
    if changes:
        raise ValueError(f"Commit the measured inputs before publishing a comparison:\n{changes}")
    return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=REPO, text=True).strip()
