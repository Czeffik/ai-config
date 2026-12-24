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



subprocess.run = recorder.run
with tempfile.TemporaryDirectory() as home:
    os.environ.update(HOME=home, TMPDIR=home, TZ='UTC', LC_ALL='C', GIT_CONFIG_NOSYSTEM='1',
                      GIT_AUTHOR_DATE='2000-01-01T00:00:00Z', GIT_COMMITTER_DATE='2000-01-01T00:00:00Z')
    os.environ.pop('AI_DELIVERY_E2E_DOCKER', None)
    test = module.DeliveryPipelineEndToEnd('test_resume_approved_checkpoint_and_reject_invalid_dispatch')
    recorder.test = test
    current = 'question-generations'
    test.setUp()
    try:
        ident = test.ids[0]
        test.command(ident, 'start', 'Question fixture')
        ref = test.stage_plan(ident)
        test.command(ident, 'plan-review', ref, 'reviewer', 'Reviewed')
        test.command(ident, 'approve', ref, 'Approved')
        details = {'question':'Refund?', 'consequence':'A waits', 'recommendation':'Yes', 'attempt':'1',
                   'output':'saved', 'affected_ids':['refund'], 'notification_limit':3}
        test.command(ident, 'report-question', 'q', json.dumps(details))
        test.command(ident, 'retry-question', 'q', '3')
        test.command(ident, 'resolve-question', 'q', 'Yes')
        test.command(ident, 'report-question', 'q', json.dumps(details))
        test.command(ident, 'status')
        scenario = {'name': current, 'commands': normalize(recorder.records, test.base, source)}
        (Path(os.environ['F1A_OUTPUT']) / 'questions.json').write_text(json.dumps(scenario, indent=2, ensure_ascii=False) + '\n')
    finally:
        test.doCleanups()
