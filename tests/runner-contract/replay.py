#!/usr/bin/env python3
"""Recreate synthetic legacy observations from a pinned, unmodified checkout."""
import argparse
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from common import REVISION

HERE = Path(__file__).resolve().parent


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', required=True, type=Path, help='legacy checkout at the pinned revision')
    parser.add_argument('--output', required=True, type=Path, help='new or empty directory for synthetic observations')
    args = parser.parse_args()
    source = args.source.resolve()
    output = args.output.resolve()
    if output == source or source in output.parents or output in source.parents:
        parser.error('Output must be outside the source checkout and its parents')
    if output.exists() and (not output.is_dir() or any(output.iterdir())):
        parser.error('Output must be new or empty')
    result = subprocess.run(['git', '-C', str(source), 'rev-parse', 'HEAD'], capture_output=True, text=True, check=True)
    if result.stdout.strip() != REVISION:
        parser.error('Source must be at the pinned revision')
    status = subprocess.run(['git', '-C', str(source), 'status', '--porcelain'], capture_output=True, text=True, check=True)
    if status.stdout:
        parser.error('Source checkout must be clean')
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='runner-contract-home-') as home:
        env = {'PATH': os.environ.get('PATH', '/usr/bin:/bin'), 'HOME': home, 'TMPDIR': home,
               'TZ': 'UTC', 'LC_ALL': 'C', 'GIT_CONFIG_NOSYSTEM': '1',
               'F1A_SOURCE': str(source), 'F1A_OUTPUT': str(output)}
        for script in ('capture.py', 'capture_workflows.py', 'capture_questions.py',
                       'capture_snapshots.py', 'capture_interruption.py'):
            subprocess.run([sys.executable, '-B', str(HERE / script)], env=env, check=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
