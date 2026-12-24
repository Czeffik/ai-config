"""Shared capture of synthetic CLI results, state, events and candidate indexes."""
import base64
import json
import sqlite3
import subprocess
from concurrent.futures import Future
from pathlib import Path


class SerialExecutor:
    # Fix input ordering; the existing E workflow separately tests concurrency.
    def __init__(self, **kwargs):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def submit(self, function, *args):
        future = Future()
        try:
            future.set_result(function(*args))
        except Exception as error:
            future.set_exception(error)
        return future

    def map(self, function, values):
        return [self.submit(function, value).result() for value in values]


def candidate_index(path, run):
    index = run(['git', 'ls-files', '--stage', '-z'], cwd=path, capture_output=True, check=True)
    tree = []
    for entry in index.stdout.split(b'\0'):
        if not entry:
            continue
        metadata, name = entry.split(b'\t', 1)
        mode, object_id, stage = metadata.decode('ascii').split()
        blob = run(['git', 'cat-file', 'blob', object_id], cwd=path, capture_output=True, check=True)
        tree.append({'path': name.decode('utf-8'), 'mode': mode, 'stage': stage,
                     'content_base64': base64.b64encode(blob.stdout).decode('ascii')})
    return tree


def capture_command(args, kwargs, result, fixture, run=subprocess.run):
    state, events = [], []
    if fixture.state_root.exists():
        with sqlite3.connect(fixture.state_root) as db:
            tables = {row[0] for row in db.execute('SELECT name FROM sqlite_master')}
            if 'runs' in tables:
                state = [json.loads(row[0]) for row in db.execute('SELECT payload FROM runs ORDER BY rowid')]
            if 'events' in tables:
                events = [{'run_id': ident, 'event': json.loads(payload)} for ident, payload in
                          db.execute('SELECT id, payload FROM events ORDER BY rowid')]

    arguments = list(map(str, args[1:]))
    action = arguments[1] if len(arguments) > 1 and arguments[0] == '--json' else None
    run_id = arguments[2] if action and action != 'list' and len(arguments) > 2 else None
    root = fixture.checkouts.get(run_id)
    if root is not None and not Path(root).is_dir():
        root = None
    cwd = kwargs.get('cwd')
    return {'arguments': arguments, 'stdin': kwargs.get('input') or '',
            'exit_code': result.returncode, 'stdout': result.stdout or '', 'stderr': result.stderr or '',
            'cwd': str(cwd) if cwd is not None else None,
            'candidate_root': str(root) if root is not None else None,
            'candidate_tree': candidate_index(root, run) if root is not None else None,
            'state': state, 'ordered_events': events}


class Recorder:
    def __init__(self, runner):
        self.runner = str(runner)
        self.original_run = subprocess.run
        self.test = None
        self.records = []

    def run(self, args, *pos, **kwargs):
        result = self.original_run(args, *pos, **kwargs)
        if self.test and isinstance(args, (list, tuple)) and str(args[0]) == self.runner:
            self.records.append(capture_command(args, kwargs, result, self.test, self.original_run))
        return result
