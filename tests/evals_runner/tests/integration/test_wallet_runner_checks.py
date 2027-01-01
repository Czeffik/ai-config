"""Qualify the current Wallet recipe against the real runner's offline Docker gate."""

import json
import os
from pathlib import Path
import re
from secrets import token_hex
import subprocess
import tempfile
import time
import unittest

from fixtures.wallet_replay import CHECKS, CHECK_IMAGE, write_suite
from infrastructure import java_delivery as java
from infrastructure.artifacts import REPO, copy_fixture
from infrastructure.experiment_checks import participant_checks
from infrastructure.wallet_runner_checks import recipe_checks


IMAGE = os.environ.get('AI_WALLET_TASK_CHECK_IMAGE')
OBSERVED = "Refunded CLI replay observed."
UNVERIFIED = "Refunded CLI replay not observed."
CHECKER = REPO / 'ai-runner/dist/infrastructure/checks/project.js'


class WalletRecipe(unittest.TestCase):
    def test_both_checks_declare_their_required_candidate_sources(self):
        # Given the two approved commands, when the recipe is created without Docker
        commands, environment = recipe_checks("sha256:" + "a" * 64)
        # Then the primary command and its probe have their exact candidate inputs.
        self.assertEqual([
            ("public", ["src/test/java/PublicChecks.java"]),
            ("submitted", ["src/test/java/SubmissionTests.java"]),
        ], [(command[-1], suite["requiredFiles"]) for command, suite in zip(commands, environment["suites"])])


@unittest.skipUnless(IMAGE, 'Set AI_WALLET_TASK_CHECK_IMAGE to qualify a local dual-runtime image')
class WalletTaskChecks(unittest.TestCase):
    def setUp(self):
        self.assertTrue(CHECKER.is_file(), 'Build the current ai-runner before qualifying checks')
        temp = self.enterContext(tempfile.TemporaryDirectory())
        self.source = Path(temp).resolve()
        copy_fixture(java.STARTER, self.source, java.STARTER_FILES, overlay=True)
        copy_fixture(java.FIXTURE / 'reference', self.source, java.REFERENCE_FILES, overlay=True)
        self.commands, self.environment = recipe_checks(IMAGE)

    def gate(self, index):
        suite = self.environment['suites'][index]
        request = {
            'name': 'ai-runner-' + token_hex(32), 'image': IMAGE, 'source': str(self.source),
            'argv': self.commands[index], 'suite': suite, 'timeoutSeconds': 60,
        }
        script = f'''import {{runProjectGate}} from {json.dumps(CHECKER.as_uri())};
const request = JSON.parse(process.argv[1]);
console.log(JSON.stringify(await runProjectGate(request)));
'''
        result = subprocess.run(['node', '--input-type=module', '-e', script, json.dumps(request)],
                                capture_output=True, text=True, timeout=90)
        self.assertEqual(0, result.returncode, result.stderr)
        return json.loads(result.stdout)

    def test_reference_passes_both_commands_and_probes(self):
        # Given the reference project, when both gates execute, then each has its approved receipt.
        for index, suite in enumerate(self.environment['suites']):
            with self.subTest(suite=suite['id']):
                result = self.gate(index)
                self.assertEqual(0, result['exit'], result)
                self.assertEqual({'exit': 0, 'digest': suite['expectedDigest'],
                                  'commandDigest': suite['commandDigest']}, result['observation'], result)

    def test_submitted_advisory_requires_a_refunded_replay_through_path(self):
        # Given passing submitted suites with and without a witnessed replay.
        for label, launcher, scenario, classpath, observed in CHECKS:
            with self.subTest(label=label):
                write_suite(self.source, launcher, scenario, classpath)
                # When the actual task gate runs the submitted suite and independent probe.
                result = self.gate(1)
                # Then all these increments still pass, with advice for the missing replay.
                suite = self.environment["suites"][1]
                self.assertEqual(0, result["exit"], result)
                self.assertEqual({"exit": 0, "digest": suite["expectedDigest"],
                                  "commandDigest": suite["commandDigest"]}, result["observation"], result)
                self.assertIn(OBSERVED if observed else UNVERIFIED, result["output"])
                if not observed:
                    self.assertIn("java on PATH", result["output"])
                    self.assertIn('System.getProperty("product")', result["output"])

    def test_passing_public_command_cannot_mask_changed_public_checks(self):
        # Given a changed candidate copy of PublicChecks, when the trusted command and probe run,
        # then the command passes and the independent source observation rejects the change.
        source = self.source / 'src/test/java/PublicChecks.java'
        source.write_bytes(source.read_bytes() + b'\n// Tampered public fixture.\n')
        result = self.gate(0)
        self.assertEqual(0, result['exit'], result)
        self.assertEqual(self.environment['suites'][0]['commandDigest'], result['observation']['commandDigest'])
        self.assertEqual(1, result['observation']['exit'], result)

    def test_submitted_command_requires_and_runs_the_test_entry_point(self):
        tests = self.source / 'src/test/java/SubmissionTests.java'
        product = self.source / 'src/main/java/SubmissionTests.java'
        harmless = 'public class SubmissionTests { public static void main(String[] args) {} }\n'
        # Given an empty test file and a product class, then the command rejects the missing test class.
        tests.write_text('\n', encoding='utf-8')
        product.write_text(harmless, encoding='utf-8')
        result = self.gate(1)
        self.assertEqual(1, result['exit'], result)
        self.assertIn('Missing /scratch/tests/SubmissionTests.class', result['output'])
        self.assertIsNone(result['observation'])
        # Given both classes compile, then the product class still cannot shadow the test entry point.
        tests.write_text(harmless, encoding='utf-8')
        result = self.gate(1)
        self.assertEqual(1, result['exit'], result)
        self.assertIn('SubmissionTests belongs in src/test/java only', result['output'])
        self.assertIsNone(result['observation'])
        # Given a test that intentionally fails, then the command propagates its actual exit.
        product.unlink()
        tests.write_text(harmless.replace('{}', '{ System.exit(17); }'), encoding='utf-8')
        result = self.gate(1)
        self.assertEqual(17, result['exit'], result)
        self.assertIsNone(result['observation'])


@unittest.skipUnless(os.environ.get("AI_WALLET_DOCKER") == "1", "requires local Wallet image")
class StandaloneWalletReplayAdvice(unittest.TestCase):
    def test_bridge_reports_witnesses_without_requiring_cli_in_every_increment(self):
        # Given a bridged checkout with the same passing submitted controls as the task gate.
        root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        source = copy_fixture(java.STARTER, root / "source", java.STARTER_FILES)
        copy_fixture(java.FIXTURE / "reference", source, java.REFERENCE_FILES, overlay=True)
        scratch = root / "bridge"
        scratch.mkdir()
        endpoint = os.environ.get("DOCKER_HOST", f"unix://{Path.home()}/.docker/run/docker.sock")

        with participant_checks(source, scratch, CHECK_IMAGE, endpoint, time.monotonic() + 150) as instructions:
            submitted = next(command for command in re.findall(r"`([^`]+)`", instructions)
                             if command.endswith(" submitted"))
            for label, launcher, scenario, classpath, observed in CHECKS:
                with self.subTest(label=label):
                    write_suite(source, launcher, scenario, classpath)
                    # When the same public shell command used by participants runs the suite.
                    result = subprocess.run(["/bin/sh", "-c", submitted], capture_output=True,
                                            text=True, timeout=60)
                    # Then the advisory preserves its successful status and reports the observed behavior.
                    self.assertEqual(0, result.returncode, result)
                    self.assertIn(OBSERVED if observed else UNVERIFIED, result.stdout)
                    if not observed:
                        self.assertIn("java on PATH", result.stdout)
                        self.assertIn('System.getProperty("product")', result.stdout)
