"""Normalize only synthetic paths, times and opaque identifiers in captures."""
import re

REVISION = '86a64f09254a415a2f90b835dcef5b4f2af6acbe'


def normalize(value, root, source):
    identifiers = {}
    def visit(item):
        if isinstance(item, dict):
            return {key: visit(part) for key, part in item.items()}
        if isinstance(item, list):
            return [visit(part) for part in item]
        if not isinstance(item, str):
            return item
        item = item.replace(str(root), '<FIXTURE>').replace(str(source), '<RUNNER_SOURCE>')
        item = re.sub(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:\+00:00|Z)', '<UTC>', item)
        def replace(match):
            identifier = match.group()
            if identifier == REVISION:
                return identifier
            if identifier not in identifiers:
                identifiers[identifier] = f'<OBJECT_{len(identifiers) + 1}>'
            return identifiers[identifier]
        return re.sub(r'(?<![a-f0-9])(?:[a-f0-9]{64}|[a-f0-9]{40})(?![a-f0-9])', replace, item)
    return visit(value)
