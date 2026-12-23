"""External operations used by the evaluation CLI."""

import os
import subprocess
import sys

from domain.parsing import parse_answer
from infrastructure.artifacts import RUNNER, SUITE


def run_workflow(docker):
    environment = dict(os.environ, AI_DELIVERY_E2E_DOCKER="1" if docker else "0")
    return subprocess.call([sys.executable, "-B", str(RUNNER / "tests/functional/test_pipeline_e2e.py"), "-v"],
                           env=environment)


def published_report():
    report = SUITE / "skills.md"
    if not report.exists():
        report = SUITE / "latest.md"
    return report.read_text() if report.exists() else None


def batch_suite(directory):
    return parse_answer((directory / "batch.json").read_text())["suite"]
