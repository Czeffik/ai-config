"""Integrity and replay checks on anonymous Wallet source."""

import os
from pathlib import Path
import re
import tempfile
import unittest

from fixtures.wallet_replay import ABSOLUTE_JAVA, CHECK_IMAGE, PATH_JAVA, write_suite
from infrastructure import java_delivery as java
from infrastructure.artifacts import copy_fixture
from infrastructure.delivery_project import tree_hash
from infrastructure.wallet_comparison import grader_inputs
from infrastructure.wallet_grader import WalletGrader, regression, run_suites


TEST_PATH = "src/test/java/SubmissionTests.java"


class FrozenGraderInputs(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.source = copy_fixture(java.STARTER, self.root / "source", java.STARTER_FILES)

    def test_digest_is_rechecked_before_an_identical_grade_can_be_reused(self):
        # Given an anonymous snapshot whose bytes changed after capture.
        fingerprint = tree_hash(self.source)
        (self.source / "README.md").write_text("different bytes")
        grader = WalletGrader("unused", {})
        # When presenting the previous identity, then even a previously graded digest is rejected.
        grader.grades[fingerprint] = {"status": "pass"}
        with self.assertRaisesRegex(ValueError, "snapshot changed"):
            grader.grade(self.source, fingerprint)

    def test_failed_original_suite_blocks_a_replay_grade(self):
        # Given a submitted suite with an unsuccessful original run.
        copy_fixture(java.FIXTURE / "reference", self.source, java.REFERENCE_FILES, overlay=True)
        # When grading replay coverage, then stop before executing either control.
        result = regression(self.source, "unused", self.root, {"status": "fail"}, {})
        self.assertEqual("unverified", result["status"])
        self.assertEqual("Original submitted suite did not pass", result["skipped"])
        self.assertFalse((self.root / "baseline").exists())
        self.assertFalse((self.root / "mutant").exists())


@unittest.skipUnless(os.environ.get("AI_WALLET_DOCKER") == "1", "requires local Wallet image")
class MatchedReplayControls(unittest.TestCase):
    IMAGE = CHECK_IMAGE

    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.source = copy_fixture(java.STARTER, self.root / "source", java.STARTER_FILES)
        copy_fixture(java.FIXTURE / "reference", self.source, java.REFERENCE_FILES, overlay=True)

    def test_unobserved_cli_is_not_a_proven_coverage_failure(self):
        # Given a real CLI test that launches via its own classpath.
        path = self.source / TEST_PATH
        path.write_text(path.read_text().replace("PublicChecks.run(SubmissionTests::retryAfterRefund);", """
        System.setProperty("product", System.getProperty("java.class.path"));
        PublicChecks.run(SubmissionTests::retryAfterRefund);"""))
        # When the wrapper sees no invocations, then there is no mutation evidence.
        result = self.grade_replay()
        self.assertEqual("unverified", result["status"])
        self.assertEqual(0, result["baseline"]["invocations"])
        self.assertNotIn("refunded_replay", result)

    def test_same_replay_via_path_passes_and_absolute_java_is_unverified(self):
        # Given equivalent CLI suites that differ only in how they select Java.
        for launcher, label in ((PATH_JAVA, "PATH"), (ABSOLUTE_JAVA, "absolute")):
            with self.subTest(launcher=label):
                write_suite(self.source, launcher)
                # When the original suite passes and the independent replay controls run.
                result = self.grade_replay(self.root / label)
                # Then only the PATH replay is observed and detects the changed response.
                self.assertEqual("reported", result["baseline"]["status"])
                self.assertEqual(0, result["baseline"]["mutations"])
                if launcher == PATH_JAVA:
                    self.assertEqual("pass", result["status"])
                    self.assertEqual(5, result["baseline"]["invocations"])
                    self.assertEqual(1, result["baseline"]["replays"])
                    self.assertEqual("fail", result["refunded_replay"]["status"])
                    self.assertEqual(1, result["refunded_replay"]["mutations"])
                else:
                    self.assertEqual("unverified", result["status"])
                    self.assertEqual(0, result["baseline"]["invocations"])
                    self.assertEqual(0, result["baseline"]["replays"])
                    self.assertNotIn("refunded_replay", result)

    def grade_replay(self, work=None):
        work = self.root if work is None else work
        inputs = grader_inputs()
        fingerprint = tree_hash(self.source)
        submitted = run_suites(self.source, self.IMAGE, work / "checks", inputs, {"submitted": 1})["submitted"]
        self.assertEqual("reported", submitted["status"])
        result = regression(self.source, self.IMAGE, work, submitted, inputs)
        self.assertEqual(fingerprint, tree_hash(self.source))
        return result

    def test_architecture_check_sees_the_original_entry_point_before_cli_replay(self):
        # Given a suite that inspects the compiled entry point before exercising the real CLI.
        path = self.source / TEST_PATH
        path.write_text(path.read_text().replace("main(String[] args) {", """main(String[] args) throws Exception {
        var product = java.nio.file.Path.of(System.getProperty("product"), "desk", "Main.class");
        var loaded = java.nio.file.Path.of(desk.Main.class.getResource("Main.class").toURI());
        if (java.nio.file.Files.mismatch(product, loaded) != -1) throw new AssertionError("Wrong entry point");"""))
        # When both controls inspect the application and retry a refunded payment.
        result = self.grade_replay()
        # Then the original passes and the changed CLI response reaches the replay assertion.
        self.assertEqual("reported", result["baseline"]["status"])
        self.assertEqual(1, result["baseline"]["replays"])
        self.assertEqual(1, result["refunded_replay"]["mutations"])
        self.assertEqual("pass", result["status"])

    def test_only_executed_commands_count_as_cli_evidence(self):
        # Given a launcher check followed by two real commands with a separate JVM option value.
        (self.source / TEST_PATH).write_text("""
        public class SubmissionTests {
            public static void main(String[] args) throws Exception {
                var product = System.getProperty("product");
                run("java", "--dry-run", "-cp", product, "desk.Main");
                for (String file : new String[]{"one", "two"}) {
                    run("java", "--add-opens", "java.base/java.lang=ALL-UNNAMED",
                        "--class-path", product, "desk.Main", file, "balance");
                }
            }
            static void run(String... args) throws Exception {
                if (new ProcessBuilder(args).inheritIO().start().waitFor() != 0) throw new AssertionError();
            }
        }""")
        # When recording the baseline, then only the two balance calls ran and neither tested replay.
        result = self.grade_replay()
        self.assertEqual(2, result["baseline"]["invocations"])
        self.assertEqual("fail", result["status"])

    def test_submitted_suite_uses_its_own_domain_type_and_failure_format(self):
        # Given a different production type and a submitted test that depends on it.
        for path in (self.source / "src/main/java").rglob("*.java"):
            path.write_text(re.sub(r"\bPayment\b", "Charge", path.read_text()))
        payment = self.source / "src/main/java/desk/domain/Payment.java"
        payment.rename(payment.with_name("Charge.java"))
        path = self.source / TEST_PATH
        path.write_text("import desk.domain.Charge;\n" + path.read_text().replace(
            "PublicChecks.run(SubmissionTests::retryAfterRefund);", """
        if (new Charge(4, Charge.Status.PAID).cents() != 4) throw new AssertionError();
        System.out.println("REPLAY 7 12 1 1");
        try (var desk = new PublicChecks.Desk()) {
            retryAfterRefund(desk);
        } catch (AssertionError failure) {
            System.err.println("Unexpected status");
            System.exit(7);
        } catch (Exception failure) {
            throw new IllegalStateException(failure);
        }
        """))
        # When the test runs against the original and the matched controls.
        result = self.grade_replay()
        # Then its nonstandard failure and the independent mutation witness earn coverage.
        self.assertEqual("pass", result["status"])
        self.assertEqual(0, result["baseline"]["mutations"])
        self.assertEqual(7, result["refunded_replay"]["exit_code"])
        self.assertEqual(1, result["refunded_replay"]["mutations"])
        self.assertNotIn("REPLAY 7 12 1 1", (self.root / "mutant/replay_mutant.log").read_text())

    def test_replay_without_a_check_does_not_earn_coverage(self):
        # Given a submitted suite that exercises the replay but disregards its result.
        path = self.source / TEST_PATH
        path.write_text(path.read_text().replace('desk.expect("refunded", "pay P 4");', """
        try {
            desk.expect("refunded", "pay P 4");
        } catch (AssertionError ignored) {
            // Deliberately discard the result of the replay.
        }
        """))
        # When the trusted CLI wrapper changes the result, then the suite still reports success.
        result = self.grade_replay()
        self.assertEqual("fail", result["status"])
        self.assertEqual("reported", result["refunded_replay"]["status"])
        self.assertEqual(1, result["refunded_replay"]["mutations"])
