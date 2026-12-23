"""Interpret trusted Java test and architecture receipts."""

import re


RULES = ("layout", "domain_dependencies", "interface_dependencies", "infrastructure_dependencies",
         "package_cycles", "port_contract", "port_adapters", "command_event", "domain_fields",
         "domain_io", "domain_telemetry", "domain_time")
TOTALS = {"public": 2, "hidden": 6, "architecture": len(RULES), "submitted": 1}


def rules_from(output):
    records = re.findall(r"^RULE (\w+) (PASS|FAIL)$", output, re.MULTILINE)
    if tuple(name for name, _ in records) != RULES or len(re.findall(r"^RULE ", output, re.MULTILINE)) != len(RULES):
        return {}
    return {name: status.lower() for name, status in records}


def verdict(suite, code, output):
    total = TOTALS[suite]
    if code == 10 and output.rstrip().endswith("PRODUCT_COMPILE_FAILED"):
        return "fail", 0, total
    if code in (20, 125, 126, 127):
        return "error", 0, total
    if suite == "submitted":
        # A participant can exit successfully without making any assertions.
        return ("reported", 1, 1) if code == 0 else ("fail", 0, 1)
    if suite == "architecture":
        rules = rules_from(output)
        if not rules:
            return "error", 0, total
        passed = list(rules.values()).count("pass")
    else:
        matches = re.findall(r"^CHECKS (\d{1,3}) (\d{1,3})$", output, re.MULTILINE)
        if len(matches) != 1 or int(matches[0][1]) != total or not output.rstrip().endswith("CHECKS " + " ".join(matches[0])):
            return "error", 0, total
        passed = int(matches[0][0])
    if passed > total or code != int(passed < total):
        return "error", 0, total
    return ("pass" if passed == total else "fail"), passed, total
