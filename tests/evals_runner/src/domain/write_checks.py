"""Read the isolated Wallet write-failure supervisor's receipt."""

import re


def receipt(code, output):
    row = {"status": "unverified", "passed": None, "total": 1,
           "invocations": None, "denied": None, "retried": None, "replayed": None}
    match = re.fullmatch(r"WRITE ([0-9]{1,3}) ([0-9]{1,3}) ([0-9]{1,3}) ([0-9]{1,3}) ([0-9]{1,3})\n", output)
    if not match:
        return row
    suite_exit, invocations, denied, retried, replayed = map(int, match.groups())
    if (code != suite_exit or suite_exit >= 128 or not replayed <= retried <= denied
            or not denied + retried + replayed <= invocations <= 512):
        return row
    return {"status": "reported" if suite_exit == 0 else "fail", "passed": int(suite_exit == 0), "total": 1,
            "invocations": invocations, "denied": denied, "retried": retried, "replayed": replayed}
