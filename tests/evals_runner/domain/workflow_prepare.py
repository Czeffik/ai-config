"""Validate identifiers for prepared workflow runs."""

import re


RUN_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")


def validate_run_id(run_id):
    if not RUN_ID.fullmatch(run_id):
        raise ValueError("Invalid ai-runner ID")
