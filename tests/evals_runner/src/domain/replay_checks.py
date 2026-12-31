"""Read the isolated Wallet replay supervisor's receipt."""

import re


def receipt(code, output):
    row = {"status": "unverified", "passed": None, "total": 1,
           "invocations": None, "replays": None, "mutations": None}
    match = re.fullmatch(r"REPLAY ([0-9]{1,3}) ([0-9]{1,6}) ([0-9]{1,6}) ([0-9]{1,6})\n", output)
    if not match:
        return row
    suite_exit, invocations, replays, mutations = map(int, match.groups())
    if code != suite_exit or suite_exit >= 128 or not mutations <= replays <= invocations:
        return row
    return {"status": "reported" if suite_exit == 0 else "fail", "passed": int(suite_exit == 0), "total": 1,
            "invocations": invocations, "replays": replays, "mutations": mutations}
