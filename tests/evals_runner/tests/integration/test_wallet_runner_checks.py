"""Qualify the current Wallet recipe against the real runner's offline Docker gate."""

import json
import os
from pathlib import Path
from secrets import token_hex
import subprocess
import tempfile
import unittest

from infrastructure import java_delivery as java
from infrastructure.artifacts import REPO, copy_fixture
from infrastructure.wallet_runner_checks import recipe_checks


IMAGE = os.environ.get('AI_WALLET_TASK_CHECK_IMAGE')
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
