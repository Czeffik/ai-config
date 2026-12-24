import importlib.util
import json
import os
import re
import sqlite3
from pathlib import Path

source = Path(os.environ['F1A_SOURCE']) / 'skills/deliver-task/state.py'
spec = importlib.util.spec_from_file_location('legacy_state', source)
state = importlib.util.module_from_spec(spec)
spec.loader.exec_module(state)
plan = {'repository':'root-a', 'base':'h0', 'goal':'Deliver', 'constraints':[], 'acceptance':['Works'],
        'tasks':[{'id':'T1', 'outcome':'Done', 'allowed_paths':['src'], 'depends_on':[],
                  'checks':[{'command':'test', 'expected':'pass'}]}]}
ctx = {'id':'R1', 'root':'root-a', 'head':'h0', 'parents':'', 'head_tree':'t0', 'staged_tree':'t0', 'plan_blob':'-', 'path_ok':'no'}
with sqlite3.connect(':memory:') as db:
    state.execute(db, 'init', ['brief'], ctx)
    db.commit()
    before_state = state.saved_run(db, 'R1')
    before_events = state.history(db, 'R1')
    db.execute("CREATE TRIGGER reject_event BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'rejected'); END")
    try:
        state.save_snapshot(db, 'R1', 'root-a', 'h0', plan)
    except sqlite3.IntegrityError as error:
        failure = {'type':type(error).__name__, 'message':str(error)}
    else:
        raise AssertionError('Expected interrupted insert')
    output = {'name':'snapshot-event-insert-interrupted', 'inputs':{'plan':plan, 'context':ctx},
              'error':failure, 'state_before':before_state, 'state_after':state.saved_run(db, 'R1'),
              'events_before':before_events, 'events_after':state.history(db, 'R1'),
              'snapshot_table_exists':bool(db.execute("SELECT count(*) FROM sqlite_master WHERE name='plan_snapshots'").fetchone()[0])}
    assert output['state_before'] == output['state_after'] and output['events_before'] == output['events_after']
    assert not output['snapshot_table_exists']
text = json.dumps(output, indent=2, ensure_ascii=False)
text = re.sub(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:\+00:00|Z)', '<UTC>', text)
(Path(os.environ['F1A_OUTPUT']) / 'interruption.json').write_text(text + '\n')
