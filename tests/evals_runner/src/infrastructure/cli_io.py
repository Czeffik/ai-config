"""External operations used by the evaluation CLI."""

from domain.parsing import parse_answer
from infrastructure.artifacts import SUITE


def published_report():
    report = SUITE / "skills.md"
    if not report.exists():
        report = SUITE / "latest.md"
    return report.read_text() if report.exists() else None


def batch_suite(directory):
    return parse_answer((directory / "batch.json").read_text())["suite"]
