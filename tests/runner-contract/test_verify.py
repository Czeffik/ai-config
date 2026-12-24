import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent


class ContractVerification(unittest.TestCase):
    def run_verifier(self, *args):
        return subprocess.run([sys.executable, '-B', str(HERE / 'verify.py'), *map(str, args)],
                              capture_output=True, text=True)

    def test_seeded_results_pass_and_changed_result_fails(self):
        # given: a portable copy of the captured observations
        with tempfile.TemporaryDirectory() as directory:
            actual = Path(directory)
            for name in ('models.json', 'workflows.json', 'questions.json', 'snapshots.json', 'interruption.json'):
                shutil.copyfile(HERE / name, actual / name)
            # when: the observations are compared
            passed = self.run_verifier('--actual', actual)
            # then: the baseline matches
            self.assertEqual(passed.returncode, 0, passed.stderr)
            # when: a result is deliberately altered
            path = actual / 'models.json'
            fixture = json.loads(path.read_text())
            fixture['scenarios'][0]['exit_code'] += 1
            path.write_text(json.dumps(fixture))
            failed = self.run_verifier('--actual', actual)
            # then: the verifier identifies a mismatch
            self.assertNotEqual(failed.returncode, 0)
            self.assertIn('mismatch', failed.stderr.lower())

    def test_missing_observations_are_rejected(self):
        # given: no observations
        with tempfile.TemporaryDirectory() as directory:
            # when: the comparison is requested
            result = self.run_verifier('--actual', directory)
            # then: missing data cannot pass
            self.assertNotEqual(result.returncode, 0)

    def test_seeded_fixtures_validate_without_live_state(self):
        # given: the checked-in synthetic observations
        # when: the verifier runs without an actual output directory
        result = self.run_verifier()
        # then: the seeded fixtures pass offline
        self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == '__main__':
    unittest.main()
