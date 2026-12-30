"""External operations used by the evaluation CLI."""

from infrastructure.artifacts import SUITE
from infrastructure.matrix_checkpoint import load_standalone


def published_report():
    report = SUITE / "skills.md"
    return report.read_text() if report.exists() else None


def batch_suite(directory):
    return load_standalone(directory)["suite"]
