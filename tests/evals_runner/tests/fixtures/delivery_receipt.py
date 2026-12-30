"""Build the line protocol emitted by a completed delivery check."""

import json


def receipt(total, passed, successful=True, skipped=False, timeout=False):
    line = json.dumps([total, passed, successful, skipped, timeout])
    return int(not successful), f"test log\nDELIVERY {line}\n"
