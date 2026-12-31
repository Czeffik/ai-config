"""Offline checks for trusted Java inputs and failure handling. No Docker or Codex required."""

import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import infrastructure.java_delivery as java
from domain.java_checks import SCENARIOS


def hidden_output(**outcomes):
    results = {name: outcomes.get(name, "PASS") for name in SCENARIOS}
    checks = "".join(f"SCENARIO {name} {result}\n" for name, result in results.items())
    return checks + f"CHECKS {list(results.values()).count('PASS')} {len(results)}\n"


def architecture_output(failures=()):
    return "".join(f"RULE {name} {'FAIL' if name in failures else 'PASS'}\n" for name in java.RULES)


class JavaChecks(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.libs = self.root / "libraries"
        self.libs.mkdir()
        self.enterContext(patch.dict(os.environ, AI_CONFIG_JAVA_LIBS=str(self.libs)))

    def test_only_complete_and_consistent_rule_receipts_can_pass(self):
        # Given successful and failed architecture runs.
        good = architecture_output()
        bad = architecture_output({"domain_dependencies"})
        count = len(java.RULES)
        # When the runner reads each result, then the status and evidence must agree.
        self.assertEqual(("pass", count, count), java.verdict("architecture", 0, good))
        self.assertEqual(("fail", count - 1, count), java.verdict("architecture", 1, bad))
        for code, output in [(1, good), (0, bad), (0, good + good), (0, ""), (2, good),
                             (0, good.replace("layout", "other")), (0, good + "RULE bad\n")]:
            self.assertEqual("error", java.verdict("architecture", code, output)[0])

    def test_build_failure_is_distinct_from_a_missing_grader_or_untrusted_claim(self):
        # Given arbitrary participant output and a grader failure.
        for code, output in [(20, ""), (0, "CHECKS 0 0"), (0, "CHECKS 6 6\nCHECKS 6 6"),
                             (0, "CHECKS 5 6"), (0, "CHECKS 7 6"), (1, "CHECKS 6 6")]:
            self.assertEqual("error", java.verdict("hidden", code, output)[0])
        # When classifying the run, then a broken product fails and no self-report proves a pass.
        self.assertEqual(("fail", 0, len(SCENARIOS)), java.verdict("hidden", 10, "PRODUCT_COMPILE_FAILED\n"))
        self.assertEqual(("reported", 1, 1), java.verdict("submitted", 0, "CHECKS 123 123"))
        self.assertEqual(("fail", 0, 1), java.verdict("submitted", 11, ""))

    def test_missing_and_modified_libraries_stop_archunit_before_execution(self):
        # Given a directory without the trusted dependencies.
        with self.assertRaisesRegex(ValueError, "Missing archunit"):
            java.checker_files(self.root, "architecture")
        # When a different artifact has the right name, then it cannot be used.
        (self.libs / next(iter(java.JARS))).write_bytes(b"wrong content")
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            java.checker_files(self.libs, "architecture")

    def test_selected_probes_are_separate_and_only_receive_their_own_tools(self):
        # Given only public, hidden and submitted checks without ArchUnit or jars.
        suites = {"public": 2, "hidden": len(SCENARIOS), "submitted": 1}
        seen = {}

        def capture(docker, snapshot, image, entrypoint, args, *, tools):
            self.assertEqual("/bin/sh", entrypoint)
            name = args[-1]
            seen[name] = {file.name for file in tools.iterdir()}
            return 0, hidden_output() if name == "hidden" else f"CHECKS {suites[name]} {suites[name]}\n"

        # When running the subset, then neither oracle code nor jars leak to the submission suite.
        with patch("infrastructure.delivery_checks._local_docker", return_value=[]), patch.object(java, "container", capture):
            results = java.run_checks(java.STARTER, "sha256:" + "a" * 64, self.root / "logs", suites)
        self.assertEqual({"grade.sh", "PublicChecks.java"}, seen["public"])
        self.assertEqual(seen["public"] | {"HiddenChecks.java"}, seen["hidden"])
        self.assertEqual({"grade.sh"}, seen["submitted"])
        self.assertEqual(["pass", "pass", "reported"], [c["status"] for c in results.values()])
        self.assertEqual(dict.fromkeys(SCENARIOS, "pass"), results["hidden"]["scenarios"])

    def test_incomplete_or_contradictory_business_evidence_cannot_pass(self):
        # Given a good control, a bad history, an unsupported encoding and a mixed failure.
        good = hidden_output()
        bad = hidden_output(impossible_refund="FAIL")
        unknown = hidden_output(impossible_refund="UNVERIFIED")
        mixed = hidden_output(impossible_refund="UNVERIFIED", corrupt_separator="FAIL")
        # When interpreting the independent rows, then missing and failed checks remain distinct.
        self.assertEqual(("pass", 9, 9), java.verdict("hidden", 0, good))
        self.assertEqual(("fail", 8, 9), java.verdict("hidden", 1, bad))
        self.assertEqual(("unverified", 8, 9), java.verdict("hidden", 2, unknown))
        self.assertEqual(("fail", 7, 9), java.verdict("hidden", 1, mixed))
        for code, output in [(0, unknown), (1, unknown), (2, bad), (0, bad.replace("8 9", "9 9")),
                             (0, good.replace("impossible_refund", "corrupt_separator")),
                             (0, "SCENARIO impossible_refund PASS\n" + good), (0, "CHECKS 9 9\n")]:
            self.assertEqual("error", java.verdict("hidden", code, output)[0])

    def test_changed_staged_checker_never_reaches_docker(self):
        # Given the public suite with a stale fingerprint for its shell entry point.
        expected = {"grade.sh": "0" * 64,
                    "PublicChecks.java": java.file_digest(java.STARTER / "src/test/java/PublicChecks.java")}
        docker = self.root / "docker"
        started = self.root / "started"
        docker.write_text('#!/bin/sh\nif test "$1" = context; then echo unix:///fixture.sock; else echo run > "$STARTED"; fi\n')
        docker.chmod(0o700)
        # When grading, then fail before mounting mismatched tools or accepting any result.
        with patch.dict(os.environ, PATH=str(self.root), STARTED=str(started)):
            with self.assertRaisesRegex(ValueError, "drifted"):
                java.run_checks(java.STARTER, "sha256:" + "a" * 64, self.root / "logs",
                                {"public": 2}, expected_tools=expected)
        self.assertFalse(started.exists())
