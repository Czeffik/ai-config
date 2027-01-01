"""Grade anonymous Wallet source only. No adapter, Git, workflow or usage data enters here."""

from pathlib import Path
import tempfile

from domain.comparison import product_grade
from infrastructure import java_delivery as java
from infrastructure.delivery_project import tree_hash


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
    if submitted["status"] != "reported":
        return {"status": "unverified", "skipped": "Original submitted suite did not pass"}

    # Both controls build and test the same product. The CLI wrapper provides the only change.
    baseline = run_suites(source, image, work / "baseline", inputs, {"replay_baseline": 1})["replay_baseline"]
    if baseline["status"] != "reported" or baseline["mutations"] != 0:
        return {"status": "unverified", "baseline": baseline, "skipped": "Replay baseline did not pass"}
    if not baseline["invocations"]:
        return {"status": "unverified", "baseline": baseline, "skipped": "No CLI invocation observed through -Dproduct"}
    if not baseline["replays"]:
        return {"status": "fail", "baseline": baseline, "skipped": "No refunded payment replay witnessed"}

    mutant = run_suites(source, image, work / "mutant", inputs, {"replay_mutant": 1})["replay_mutant"]
    if (mutant["status"] not in ("reported", "fail") or not mutant["mutations"]
            or mutant["mutations"] != mutant["replays"]):
        status = "unverified"
    else:
        status = "pass" if mutant["status"] == "fail" else "fail"
    return {"status": status, "baseline": baseline, "refunded_replay": mutant}


def write_failure(source, image, work, submitted, inputs):
    """Report independently observed submitted coverage without changing the product grade."""
    if submitted.get("status") != "reported":
        return {"status": "unverified", "reason": "Original submitted suite did not pass"}
    suite = java.WRITE_SUITE
    observed = run_suites(source, image, work / "write-proof", inputs, {suite: 1})[suite]
    if observed["status"] != "reported":
        reason = "Write-failure control did not pass with a valid receipt"
    elif not observed["denied"]:
        reason = "No enforced update denial on an existing, unchanged regular wallet was observed"
    elif not observed["replayed"]:
        reason = "No denied update was observed to complete a matching retry and replay"
    else:
        return {"status": "pass", "observed": observed}
    return {"status": "unverified", "reason": reason, "observed": observed}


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
                coverage["write_failure"] = write_failure(source, self.image, work, checks["submitted"], self.inputs)
            if tree_hash(source) != snapshot_sha256:
                raise ValueError("Anonymous snapshot changed during grading")
            self.grades[snapshot_sha256] = product_grade(checks, coverage)
        return self.grades[snapshot_sha256]
