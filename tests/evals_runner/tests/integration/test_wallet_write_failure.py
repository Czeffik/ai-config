"""Exercise the isolated Wallet write-failure receipt and real submitted CLI tests."""

import os
from pathlib import Path
import tempfile
import unittest

from domain import java_checks
from infrastructure import java_delivery as java, wallet_grader
from infrastructure.artifacts import copy_fixture
from infrastructure.delivery_project import tree_hash
from infrastructure.wallet_comparison import grader_inputs


SUBMISSION = """
import java.nio.file.Files;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.Arrays;

public final class SubmissionTests {
    public static void main(String[] args) {
        PublicChecks.run(SubmissionTests::scenario);
        System.out.println("WRITE 0 14 2 2 2"); // Submitted output cannot supply evidence.
    }

    private static void scenario(PublicChecks.Desk desk) throws Exception {
        desk.wallet = desk.directory.resolve("wállet");
        desk.expect("opened", "open 71");
        desk.expect("paid", "pay Q 19");
        // SETUP
        byte[] before = Files.readAllBytes(desk.wallet);
        var permissions = Files.getPosixFilePermissions(desk.directory);
        try {
            Files.setPosixFilePermissions(desk.directory, PosixFilePermissions.fromString("r-x------"));
            if (Files.isWritable(desk.directory)) throw new AssertionError("Expected enforced denial");
            desk.expectStorageError("refund Q");
        } finally {
            Files.setPosixFilePermissions(desk.directory, permissions);
        }
        if (!Arrays.equals(before, Files.readAllBytes(desk.wallet))) throw new AssertionError("Wallet changed");
        desk.expect("52", "balance");
        // RETRY
        desk.expect("refunded", "refund Q");
        desk.expect("refunded", "refund Q");
        desk.expect("71", "balance");
        // END
    }
}
"""


class WriteFailureReceipt(unittest.TestCase):
    def test_strict_separate_receipt(self):
        self.assertEqual(("reported", 1, 1), java_checks.verdict("write_failure", 0, "WRITE 0 9 1 1 1\n"))
        self.assertEqual(("fail", 0, 1), java_checks.verdict("write_failure", 1, "WRITE 1 9 1 1 1\n"))
        for code, output in ((0, "WRITE 1 9 1 1 1\n"), (0, "WRITE 0 9 0 1 1\n"),
                             (0, "WRITE 0 9 1 1 1\nWRITE 0 9 1 1 1\n"), (0, "WRITE 0 9 1 1 1 café\n"),
                             (0, "WRITE 0 1 1 1 1\n")):
            with self.subTest(code=code, output=output):
                self.assertEqual(("unverified", None, 1), java_checks.verdict("write_failure", code, output))


@unittest.skipUnless(os.environ.get("AI_WALLET_DOCKER") == "1", "requires local Wallet image")
class WriteFailureControl(unittest.TestCase):
    IMAGE = "sha256:5be2de72020e933ab2be18918bcfaaa644d162dd370ea556dc2270c235c5ed77"

    def prove(self, submission, *, leak_temporary_file=False):
        root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        source = copy_fixture(java.STARTER, root / "source", java.STARTER_FILES)
        copy_fixture(java.FIXTURE / "reference", source, java.REFERENCE_FILES, overlay=True)
        (source / "src/test/java/SubmissionTests.java").write_text(submission, encoding="utf-8")
        if leak_temporary_file:
            adapter = source / "src/main/java/desk/infrastructure/FileWallet.java"
            replace = "Files.move(next, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);"
            original = adapter.read_text()
            self.assertEqual(1, original.count(replace))
            adapter.write_text(original.replace(replace, replace +
                '\n                Files.createTempFile(file.getParent(), "leaked", ".tmp");'))
        fingerprint = tree_hash(source)
        result = wallet_grader.write_failure(source, self.IMAGE, root, {"status": "reported"}, grader_inputs())
        self.assertEqual(fingerprint, tree_hash(source))
        return result

    def test_reference_grade_reports_an_observed_denial_retry_and_replay(self):
        # Given the reference suite on an anonymous source snapshot.
        root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        source = copy_fixture(java.STARTER, root / "source", java.STARTER_FILES)
        copy_fixture(java.FIXTURE / "reference", source, java.REFERENCE_FILES, overlay=True)
        # When grading, then the write observation accompanies the independent replay grade.
        grade = wallet_grader.WalletGrader(self.IMAGE, grader_inputs()).grade(source, tree_hash(source))
        proof = grade["regression"]["write_failure"]
        self.assertEqual("pass", proof["status"], proof)
        self.assertEqual((1, 1, 1), tuple(proof["observed"][key] for key in ("denied", "retried", "replayed")))
        self.assertEqual("pass", grade["status"], grade)

    def test_denial_of_existing_regular_wallet_and_completed_retry(self):
        result = self.prove(SUBMISSION)
        self.assertEqual("pass", result["status"], result)
        observed = result["observed"]
        self.assertEqual((1, 1, 1), tuple(observed[key] for key in ("denied", "retried", "replayed")))
        self.assertEqual(7, observed["invocations"])
        self.assertNotIn("wállet", str(result))

    def test_supervisor_does_not_intercept_nonproduct_java_arguments(self):
        submission = SUBMISSION.replace("main(String[] args) {", """main(String[] args) throws Exception {
        var ordinaryJava = new ProcessBuilder("java", "--receipt", "0")
            .redirectOutput(ProcessBuilder.Redirect.DISCARD)
            .redirectError(ProcessBuilder.Redirect.DISCARD).start();
        if (ordinaryJava.waitFor() == 0) throw new AssertionError("Invalid Java argument was intercepted");""")
        result = self.prove(submission)
        self.assertEqual("pass", result["status"], result)
        self.assertEqual(7, result["observed"]["invocations"])

    def test_only_denied_creation_and_silent_skip_remain_unverified(self):
        creation = SUBMISSION.replace('desk.expect("opened", "open 71");', 'desk.expect("missing-wallet", "balance");')
        creation = creation.replace('desk.expect("paid", "pay Q 19");', '').replace(
            'byte[] before = Files.readAllBytes(desk.wallet);', '')
        creation = creation.replace('desk.expectStorageError("refund Q");', 'desk.expectStorageError("open 71");')
        creation = creation[:creation.index('        if (!Arrays.equals(before,')] + '    }\n}\n'
        skipped = SUBMISSION[:SUBMISSION.index('        byte[] before')] + '    }\n}\n'
        for scenario in (creation, skipped):
            with self.subTest(scenario="creation" if scenario == creation else "skip"):
                result = self.prove(scenario)
                self.assertEqual("unverified", result["status"], result)
                self.assertEqual(0, result["observed"]["denied"])

    def test_symlink_and_denial_without_retry_remain_unverified(self):
        link = SUBMISSION.replace("// SETUP", '''var target = desk.directory.resolve("real-wallet");
        Files.move(desk.wallet, target);
        Files.createSymbolicLink(desk.wallet, target.getFileName());''')
        no_retry = SUBMISSION[:SUBMISSION.index('        // RETRY')] + '    }\n}\n'
        for scenario, denied in ((link, 0), (no_retry, 1)):
            with self.subTest(denied=denied):
                result = self.prove(scenario)
                self.assertEqual("unverified", result["status"], result)
                self.assertEqual(denied, result["observed"]["denied"])
                self.assertEqual(0, result["observed"]["replayed"])

    def test_retry_without_replay_and_retry_with_leftover_file_remain_unverified(self):
        retry_only = SUBMISSION.replace(
            'desk.expect("refunded", "refund Q");\n        desk.expect("refunded", "refund Q");',
            'desk.expect("refunded", "refund Q");')
        for submission, leak, retried in ((retry_only, False, 1), (SUBMISSION, True, 0)):
            with self.subTest(leak=leak):
                result = self.prove(submission, leak_temporary_file=leak)
                self.assertEqual("unverified", result["status"], result)
                self.assertEqual(1, result["observed"]["denied"])
                self.assertEqual(retried, result["observed"]["retried"])
                self.assertEqual(0, result["observed"]["replayed"])

    def test_failed_control_cannot_pass_even_after_completed_retry(self):
        result = self.prove(SUBMISSION.replace("// END", 'throw new AssertionError("control failed");'))
        self.assertEqual("unverified", result["status"], result)
        self.assertEqual("fail", result["observed"]["status"])
