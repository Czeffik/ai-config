import json
import os
import subprocess
import tempfile
from pathlib import Path

runner = str(Path(os.environ['F1A_SOURCE']) / 'ai-runner')
scenarios = []
with tempfile.TemporaryDirectory() as home:
    env = {'PATH': os.environ['PATH'], 'HOME': home, 'LC_ALL': 'C', 'TZ': 'UTC', 'TMPDIR': '/tmp'}
    for name, args in [('models-openai', ['--json', 'models', 'deliver-task', '--provider', 'openai']),
                       ('models-anthropic', ['--json', 'models', 'deliver-task', '--provider', 'anthropic']),
                       ('unknown-command', ['--json', 'not-a-command'])]:
        result = subprocess.run([runner, *args], input='', text=True, capture_output=True, env=env, cwd=home)
        scenarios.append({'name': name, 'inputs': {}, 'arguments': args, 'stdin': '',
                          'exit_code': result.returncode, 'stdout': result.stdout,
                          'stderr': result.stderr, 'ordered_events': [], 'state': None,
                          'candidate_tree': None, 'allowed_effects': []})
(Path(os.environ['F1A_OUTPUT']) / 'models.json').write_text(json.dumps({'revision': '86a64f09254a415a2f90b835dcef5b4f2af6acbe', 'scenarios': scenarios}, indent=2, ensure_ascii=False) + '\n')
