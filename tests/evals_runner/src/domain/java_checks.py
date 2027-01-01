"""Interpret trusted Java test and architecture receipts."""

import re

from domain.replay_checks import receipt
from domain.write_checks import receipt as write_receipt


REPLAY_SUITES = ("replay_baseline", "replay_mutant")
WRITE_SUITE = "write_failure"
RULES = ("layout", "domain_dependencies", "interface_dependencies", "infrastructure_dependencies",
         "package_cycles", "port_contract", "port_adapters", "command_event", "handler_route", "storage_route", "domain_fields",
         "domain_io", "domain_telemetry", "domain_time")
SCENARIOS = ("amount_boundaries", "repeat_and_conflict", "refund_once", "history_travels", "existing_balance",
             "payment_write_failure", "refund_write_failure", "corrupt_separator", "impossible_refund")
TOTALS = {"public": 2, "hidden": len(SCENARIOS), "architecture": len(RULES), "submitted": 1}


def scenarios_from(output):
    records = re.findall(r"^SCENARIO (\w+) (PASS|FAIL|UNVERIFIED)$", output, re.MULTILINE)
    if (tuple(name for name, _ in records) != SCENARIOS
            or len(re.findall(r"^SCENARIO ", output, re.MULTILINE)) != len(SCENARIOS)):
        return {}
    return {name: status.lower() for name, status in records}


def rules_from(output):
    records = re.findall(r"^RULE (\w+) (PASS|FAIL)$", output, re.MULTILINE)
    if tuple(name for name, _ in records) != RULES or len(re.findall(r"^RULE ", output, re.MULTILINE)) != len(RULES):
        return {}
    return {name: status.lower() for name, status in records}


def verdict(suite, code, output):
    if suite in REPLAY_SUITES:
        control = receipt(code, output)
        return control["status"], control["passed"], control["total"]
    if suite == WRITE_SUITE:
        control = write_receipt(code, output)
        return control["status"], control["passed"], control["total"]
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
        if suite == "hidden":
            outcomes = list(scenarios_from(output).values())
            if not outcomes or outcomes.count("pass") != passed:
                return "error", 0, total
            if "unverified" in outcomes and "fail" not in outcomes:
                return ("unverified", passed, total) if code == 2 else ("error", 0, total)
    if passed > total or code != int(passed < total):
        return "error", 0, total
    return ("pass" if passed == total else "fail"), passed, total
