import base64
import json
import os
import sqlite3
import subprocess
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from capture_support import capture_command


class CaptureSupport(unittest.TestCase):
    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        environment = {'PATH': os.environ.get('PATH', '/usr/bin:/bin'), 'HOME': home.name,
                       'TMPDIR': home.name, 'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': os.devnull}
        isolate = patch.dict(os.environ, environment, clear=True)
        isolate.start()
        self.addCleanup(isolate.stop)

    def test_primary_cwd_uses_selected_run_tree_and_preserves_event_owners(self):
        # given: two synthetic runs with different candidate indexes and events
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            primary = root / 'primary'
            primary.mkdir()
            checkouts = {}
            for run in ('one', 'two'):
                checkout = root / run
                checkout.mkdir()
                subprocess.run(['git', 'init', '-q', str(checkout)], check=True)
                (checkout / 'candidate.txt').write_text(run)
                subprocess.run(['git', '-C', str(checkout), 'add', 'candidate.txt'], check=True)
                checkouts[run] = checkout
            db_path = root / 'state.sqlite3'
            with sqlite3.connect(db_path) as db:
                db.execute('CREATE TABLE events (id TEXT, payload TEXT)')
                db.executemany('INSERT INTO events VALUES (?, ?)', [
                    ('one', json.dumps({'action': 'first'})), ('two', json.dumps({'action': 'second'}))])
            empty = root / 'empty'
            empty.mkdir()
            subprocess.run(['git', 'init', '-q', str(empty)], check=True)
            checkouts['empty'] = empty
            fixture = SimpleNamespace(state_root=db_path, checkouts=checkouts)
            result = subprocess.CompletedProcess([], 0, stdout='{}', stderr='')
            # when: status is invoked from the primary checkout for run two
            observed = capture_command(['runner', '--json', 'status', 'two'], {'cwd': primary}, result, fixture)
            # then: the candidate comes from two, and event ownership remains explicit
            self.assertEqual(str(primary), observed['cwd'])
            self.assertEqual(str(checkouts['two']), observed['candidate_root'])
            self.assertEqual(base64.b64encode(b'two').decode('ascii'), observed['candidate_tree'][0]['content_base64'])
            self.assertEqual([{'run_id': 'one', 'event': {'action': 'first'}},
                              {'run_id': 'two', 'event': {'action': 'second'}}], observed['ordered_events'])
            # when: a command has no selected run or names a missing worktree
            listing = capture_command(['runner', '--json', 'list'], {'cwd': primary}, result, fixture)
            missing = capture_command(['runner', '--json', 'status', 'absent'], {'cwd': primary}, result, fixture)
            empty_index = capture_command(['runner', '--json', 'status', 'empty'], {'cwd': primary}, result, fixture)
            # then: neither is mistaken for the primary candidate
            self.assertIsNone(listing['candidate_tree'])
            self.assertIsNone(missing['candidate_tree'])
            self.assertIsNone(listing['candidate_root'])
            self.assertIsNone(missing['candidate_root'])
            self.assertEqual([], empty_index['candidate_tree'])
            self.assertEqual(str(empty), empty_index['candidate_root'])

    def test_seeded_two_run_trace_keeps_events_and_candidate_with_their_runs(self):
        # given: the synthetic two-run E scenario
        path = Path(__file__).parent / 'workflows.json'
        scenarios = json.loads(path.read_text())
        scenario = next(item for item in scenarios
                        if item['name'] == 'test_isolated_runs_complete_review_correction_and_acceptance')
        # when: status and resume are called from the primary checkout
        status = next(item for item in scenario['commands']
                      if item['arguments'][:3] == ['--json', 'status', 'pipeline-two'])
        resumes = [item for item in scenario['commands']
                   if item['arguments'][:3] == ['--json', 'resume', 'pipeline-one']]
        # then: each event remains attributable and the staged candidate belongs to its run
        self.assertEqual({'pipeline-one', 'pipeline-two'}, {event['run_id'] for event in status['ordered_events']})
        self.assertEqual('<FIXTURE>/primary', status['cwd'])
        self.assertEqual('<FIXTURE>/work trees/delivery-pipeline-two/primary', status['candidate_root'])
        staged = next(item for item in resumes if any(entry['path'] == 'refund.py' for entry in item['candidate_tree']))
        self.assertEqual('<FIXTURE>/work trees/delivery-pipeline-one/primary', staged['candidate_root'])
        self.assertEqual({'README.md', 'refund.py', 'test_refund.py'},
                         {entry['path'] for entry in staged['candidate_tree']})


if __name__ == '__main__':
    unittest.main()
