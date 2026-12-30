"""Grade anonymous Wallet source only. No adapter, Git, workflow or usage data enters here."""

from pathlib import Path
import re
import shutil
import tempfile

from domain.comparison import product_grade
from infrastructure import java_delivery as java
from infrastructure.artifacts import copy_fixture
from infrastructure.delivery_project import fixture_hash, tree_hash


SERVICE = "src/main/java/desk/domain/WalletService.java"
REPLAY = "previous.status() == Payment.Status.PAID ? new Event.Paid() : new Event.Refunded()"
BROKEN_REPLAY = "new Event.Paid()"


def break_refunded_replay(project):
    """Single-defect control on the trusted reference. Keep paid replays intact."""
    service = project / SERVICE
    original = service.read_text()
    if original.count(REPLAY) != 1:
        raise ValueError("Wallet reference changed. Requalify the replay control")
    service.write_text(original.replace(REPLAY, BROKEN_REPLAY))


def run_suites(source, image, logs, inputs, suites=java.TOTALS):
    results = java.run_checks(source, image, logs, suites, record_commands=True, expected_tools=inputs["tools"])
    # Logs can contain participant paths or answers. Only structured receipts leave the grader.
    for row in results.values():
        del row["log"]
        if row["status"] in ("error", "unverified"):
            row["passed"] = None
    return results


def regression(source, image, work, submitted, inputs):
    if not (source / "src/test/java/SubmissionTests.java").is_file():
        return {"status": "fail", "skipped": "No submitted suite"}

    # Test the same suite on the reference and on a one-line regression. A test API mismatch,
    # compilation failure or arbitrary nonzero exit is not evidence that the defect was caught.
    control = copy_fixture(java.STARTER, work / "control", java.STARTER_FILES)
    if tree_hash(control) != inputs["expected_starter"]:
        raise ValueError("Wallet starter changed before regression checks")
    copy_fixture(java.FIXTURE / "reference", control, java.REFERENCE_FILES, overlay=True)
    if fixture_hash(control, java.REFERENCE_FILES) != inputs["reference_sha256"]:
        raise ValueError("Wallet reference changed before regression checks")
    shutil.copytree(source / "src/test", control / "src/test", dirs_exist_ok=True)
    baseline = submitted
    if tree_hash(source) != tree_hash(control):
        baseline = run_suites(control, image, work / "baseline", inputs, {"submitted": 1})["submitted"]
    if baseline["status"] != "reported":
        return {"status": "unverified", "baseline": baseline, "skipped": "Incompatible reference baseline"}
    break_refunded_replay(control)
    mutant = run_suites(control, image, work / "mutant", inputs, {"submitted": 1})["submitted"]
    log = (work / "mutant/submitted.log").read_text()
    assertion = re.search(r"^Failed scenario \d+ java.lang.AssertionError: Unexpected CLI result on "
                          r"pay [a-zA-Z0-9]+ \d+, expected refunded with exit 0$", log, re.MULTILINE)
    status = "fail" if mutant["status"] == "reported" else "unverified"
    if mutant["exit_code"] == 1 and assertion:
        status = "pass"
    return {"status": status, "baseline": baseline, "refunded_replay": mutant}


class WalletGrader:
    """One invocation, one frozen grading environment and one assessment per distinct set of bytes."""

    def __init__(self, image, inputs):
        self.image = image
        self.inputs = inputs
        self.grades = {}

    def grade(self, source, snapshot_sha256):
        if tree_hash(source) != snapshot_sha256:
            raise ValueError("Anonymous snapshot changed before grading")
        if snapshot_sha256 not in self.grades:
            with tempfile.TemporaryDirectory() as temp:
                work = Path(temp).resolve()
                checks = run_suites(source, self.image, work / "checks", self.inputs)
                coverage = regression(source, self.image, work, checks["submitted"], self.inputs)
            if tree_hash(source) != snapshot_sha256:
                raise ValueError("Anonymous snapshot changed during grading")
            self.grades[snapshot_sha256] = product_grade(checks, coverage)
        return self.grades[snapshot_sha256]
