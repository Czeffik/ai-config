import importlib.util
import json
import os
from pathlib import Path

source = Path(os.environ['F1A_SOURCE']) / 'skills/deliver-task/state.py'
spec = importlib.util.spec_from_file_location('legacy_state', source)
state = importlib.util.module_from_spec(spec)
spec.loader.exec_module(state)
base = {'repository': '/fixture/project', 'base': '0123456789abcdef', 'goal': 'Zażółć 日本語',
        'constraints': [], 'acceptance': ['done'], 'metadata': {'10': 10, '2': 2, '01': -0.0, 'é': 1.25, 'z': 1e-7},
        'tasks': [{'id':'A', 'depends_on':[], 'outcome':'Done', 'allowed_paths':['a'],
                   'checks':[{'command':'test', 'expected':'pass'}]}]}
multiple = dict(base, tasks=[*base['tasks'], {'id':'B', 'depends_on':['A'], 'outcome':'Done',
                                               'allowed_paths':['b'], 'checks':[{'command':'test', 'expected':'pass'}]}])
cases = []
for name, plan in [('single-unicode-numbers', base), ('multi-unicode-numbers', multiple)]:
    inputs = ['fixture', 1, '0123456789abcdef', plan]
    content = json.dumps(inputs, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False)
    cases.append({'name':name, 'inputs':inputs, 'canonical_utf8':content,
                  'reference':state.snapshot_reference(*inputs)})
(Path(os.environ['F1A_OUTPUT']) / 'snapshots.json').write_text(json.dumps(cases, indent=2, ensure_ascii=False) + '\n')
