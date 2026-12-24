import importlib.util
from common import normalize
from capture_support import Recorder, SerialExecutor
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

source = Path(os.environ['F1A_SOURCE']).resolve()
spec = importlib.util.spec_from_file_location('pipeline_e2e', source / 'tests/evals_runner/tests/functional/test_pipeline_e2e.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
recorder = Recorder(module.RUNNER)


module.ThreadPoolExecutor = SerialExecutor


scenarios = [
    'test_resume_approved_checkpoint_and_reject_invalid_dispatch',
    'test_multi_card_claims_are_atomic_and_interrupted_creation_is_recoverable',
    'test_each_parallel_claim_requires_fresh_check_and_own_review',
    'test_correction_respects_ancestor_blocks_and_declared_conflicts',
    'test_conflicting_worker_can_restart_after_recorded_card',
    'test_restart_preserves_unregistered_worktree_while_independent_card_completes',
    'test_interrupted_claim_remains_visible_and_can_be_registered',
    'test_isolated_runs_complete_review_correction_and_acceptance',
]
all_scenarios = []
subprocess.run = recorder.run
with tempfile.TemporaryDirectory() as home:
    os.environ.update(HOME=home, TMPDIR=home, TZ='UTC', LC_ALL='C',
                      GIT_CONFIG_NOSYSTEM='1', GIT_AUTHOR_DATE='2000-01-01T00:00:00Z',
                      GIT_COMMITTER_DATE='2000-01-01T00:00:00Z')
    os.environ.pop('AI_DELIVERY_E2E_DOCKER', None)
    for name in scenarios:
        test = module.DeliveryPipelineEndToEnd(name)
        recorder.test = test
        recorder.records.clear()
        result = unittest.TestResult()
        test.run(result)
        if not result.wasSuccessful():
            raise RuntimeError(f'{name}: {result.errors} {result.failures}')
        all_scenarios.append({'name': name, 'commands': normalize(recorder.records, test.base, source)})
        print(name, len(recorder.records), flush=True)
(Path(os.environ['F1A_OUTPUT']) / 'workflows.json').write_text(json.dumps(all_scenarios, indent=2, ensure_ascii=False) + '\n')
