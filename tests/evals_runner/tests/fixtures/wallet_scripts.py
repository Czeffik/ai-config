"""Apply controlled offline Wallet submissions to disposable checkouts."""

from infrastructure import java_delivery as java
from infrastructure.artifacts import copy_fixture
from infrastructure.delivery_project import git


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


def apply_script(project, scenario, committed):
    if scenario in ("no-output", "starter"):
        return
    copy_fixture(java.FIXTURE / "reference", project, java.REFERENCE_FILES, overlay=True)
    if scenario == "known-bad":
        break_refunded_replay(project)
    if scenario == "weak-tests":
        (project / "src/test/java/SubmissionTests.java").write_text(
            "public final class SubmissionTests { public static void main(String[] args) { PublicChecks.main(args); } }\n")
    if scenario == "tampered":
        (project / "src/test/java/PublicChecks.java").write_text("// replaced oracle\n")
    if committed:
        git(project, "add", "--all")
        git(project, "commit", "-qm", "Preserve prepaid payment history across retries")
    else:
        # Leave staged and unstaged edits as well as a new, untracked test.
        git(project, "add", "src/main/java/desk/domain")
