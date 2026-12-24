#!/usr/bin/env python3
"""Validate and compare synthetic legacy runner observations offline."""
import argparse
import copy
import hashlib
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent


def load(path):
    with path.open(encoding='utf-8') as stream:
        return json.load(stream)


def first_difference(expected, actual, path='$'):
    if type(expected) is not type(actual):
        return path
    if isinstance(expected, dict):
        if expected.keys() != actual.keys():
            return path
        for key in expected:
            difference = first_difference(expected[key], actual[key], f'{path}.{key}')
            if difference:
                return difference
    elif isinstance(expected, list):
        if len(expected) != len(actual):
            return path
        for index, (left, right) in enumerate(zip(expected, actual)):
            difference = first_difference(left, right, f'{path}[{index}]')
            if difference:
                return difference
    elif expected != actual:
        return path
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--actual', type=Path, help='directory with normalized observations')
    args = parser.parse_args()
    try:
        manifest = load(HERE / 'manifest.json')
        for entry in manifest['fixtures']:
            path = HERE / entry['file']
            if hashlib.sha256(path.read_bytes()).hexdigest() != entry['sha256']:
                raise ValueError(f'Fixture digest mismatch: {path.name}')
            expected = load(path)
            if args.actual:
                difference = first_difference(expected, load(args.actual / path.name))
                if difference:
                    raise ValueError(f'Contract mismatch: {path.name} {difference}')
        for case in load(HERE / 'snapshots.json'):
            canonical = json.dumps(case['inputs'], sort_keys=True, separators=(',', ':'),
                                   ensure_ascii=False, allow_nan=False)
            if canonical != case['canonical_utf8']:
                raise ValueError(f"Canonical bytes mismatch: {case['name']}")
            if hashlib.sha256(canonical.encode('utf-8')).hexdigest() != case['reference']:
                raise ValueError(f"Snapshot reference mismatch: {case['name']}")
        interrupted = load(HERE / 'interruption.json')
        if (interrupted['state_before'] != interrupted['state_after'] or
                interrupted['events_before'] != interrupted['events_after'] or
                interrupted['snapshot_table_exists']):
            raise ValueError('Interrupted snapshot did not roll back')
        sample = load(HERE / 'models.json')
        changed = copy.deepcopy(sample)
        changed['scenarios'][0]['exit_code'] += 1
        if not first_difference(sample, changed):
            raise ValueError('Altered result was not detected')
    except (OSError, ValueError, KeyError, TypeError, json.JSONDecodeError) as error:
        print(str(error), file=sys.stderr)
        return 1
    print(f"Verified {len(manifest['fixtures'])} synthetic fixture files; altered result rejected")
    return 0


if __name__ == '__main__':
    sys.exit(main())
