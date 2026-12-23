"""Load delivery evidence and collect the resulting comparison report."""

import re

from infrastructure.artifacts import file_digest
from infrastructure.delivery_project import tree_hash
from domain.delivery_review import process_criteria, rubric
from infrastructure.delivery_review import read_review
from domain.parsing import parse_answer
from infrastructure.java_delivery import JARS
from domain.java_checks import RULES
from domain import delivery_report as decisions


def verdict(result, review):
    return decisions.verdict(result, review, process_criteria=process_criteria, rubric=rubric, architecture_rules=RULES)


def read_candidate(root, receipt, batch, variant, effort):
    candidate = receipt["candidate"]
    if not re.fullmatch("[0-9a-f]{32}", candidate):
        raise ValueError("Invalid candidate ID")
    directory = root / "runs" / candidate
    packet = root / "reviews" / candidate
    path = directory / "result.json"
    if file_digest(path) != receipt["sha256"]:
        raise ValueError(f"Changed result for {candidate}")
    result = parse_answer(path.read_text())
    if (result["candidate"], result["variant"], result["effort"], result["starter"]) != (
            candidate, variant, effort, batch["starter"]):
        raise ValueError(f"Mismatched comparison for {candidate}")
    if (batch.get("expected_starter", result["starter"]) != result["starter"]
            or any(result.get(key) != batch.get(key) for key in ("input_protocol", "rubric_sha256"))):
        raise ValueError(f"Delivery protocol changed for {candidate}")
    for name, expected in result["hashes"].items():
        if (directory / name).parent != directory or file_digest(directory / name) != expected:
            raise ValueError(f"Evidence changed for {candidate}")
    settings = parse_answer((directory / "run.json").read_text())
    if settings != {"provider": "openai", "team": batch["teams"][variant], "effort": effort}:
        raise ValueError(f"Requested team changed for {candidate}")
    if tree_hash(packet, exclude=("assessment.json",)) != result["packet_hash"]:
        raise ValueError(f"Review packet changed for {candidate}")
    project = batch.get("project", "shuttle")
    if result.get("project", "shuttle" if batch["version"] == 1 else None) != project:
        raise ValueError(f"Project mismatch for {candidate}")
    review = read_review(packet, candidate, result["revision"], project)
    return {**result, "review": review, "status": verdict(result, review)}


def read_batch(root):
    batch = parse_answer((root / "delivery.json").read_text())
    if batch["version"] not in (1, 2) or file_digest(root / "rates.json") != batch["prices"]:
        raise ValueError("Unsupported protocol or changed prices")
    project = batch.get("project", "shuttle" if batch["version"] == 1 else None)
    rubric(project)
    java = project == "java"
    if java and (batch["version"] != 2 or batch.get("archunit", {}).get("jars") != JARS
                 or not re.fullmatch("[0-9a-f]{64}", batch["archunit"].get("checks", ""))):
        raise ValueError("Missing or unexpected ArchUnit settings")
    teams = list(batch["teams"])
    if teams != list("ABCD") and (batch["version"] == 1 or len(teams) != 1 or teams[0] not in list("ABCD")):
        raise ValueError("Unknown delivery team selection")
    grid = [(v, e) for e in batch["efforts"] for v in teams]
    receipts = batch["runs"]
    if not receipts or len(receipts) > len(grid) or len({r["candidate"] for r in receipts}) != len(receipts):
        raise ValueError("Missing or repeated candidate")
    results = []
    interrupted = False
    for i, receipt in enumerate(receipts):
        state = receipt.get("state", "complete")
        if state == "complete":
            results.append(read_candidate(root, receipt, batch, *grid[i]))
        elif state in ("started", "interrupted", "invalid"):
            interrupted = True
            if i != len(receipts) - 1:
                raise ValueError("An incomplete attempt must be the last recorded attempt")
        else:
            raise ValueError("Unknown delivery attempt state")
    return batch, grid, results, interrupted



def read_prices(root):
    return parse_answer((root / "rates.json").read_text())["openai"]
