"""Interpret trusted delivery test receipts."""

import json
import re


EXPECTED = {"public": 2, "hidden": 7}


def verdict(suite, code, output):
    expected = EXPECTED.get(suite)
    incomplete = ("unverified", 0, expected or 0)
    if code in (125, 126, 127):
        return "error", 0, expected or 0
    records = re.findall(r"^DELIVERY (.*)$", output, re.MULTILINE)
    if len(records) != 1 or not output.rstrip().endswith("DELIVERY " + records[0]):
        return incomplete
    try:
        total, passed, successful, skipped, timeout = json.loads(records[0])
    except (TypeError, ValueError):
        return incomplete
    if (type(total) is not int or type(passed) is not int or not 0 <= passed <= total
            or any(type(flag) is not bool for flag in (successful, skipped, timeout))
            or code != int(not successful) or expected is not None and total != expected):
        return incomplete
    if skipped or timeout:
        status = "unverified"
    elif not total or not successful:
        status = "fail"
    elif passed != total:
        status = "unverified"
    elif suite == "submitted":
        # These tests share the reporter's interpreter and can forge a success record.
        # Independent inspection of their behavior and assertions is still required.
        status = "reported"
    else:
        status = "pass"
    return status, passed, total
