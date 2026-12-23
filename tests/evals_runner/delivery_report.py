"""Join frozen delivery evidence with independent assessments, without running submitted code."""

from decimal import Decimal
import re

from artifacts import file_digest
from delivery_project import tree_hash
from delivery_review import process_criteria, read_review, rubric
from fact_checks import parse_answer
from java_delivery import JARS, RULES
from trends import row


def verdict(result, review):
    checks = result["checks"]
    if result["exit_code"] or any(c["status"] == "error" for c in checks.values()):
        return "error"
    if result["routing"] != "pass":
        return "unverified"
    project = result.get("project", "shuttle")
    diagnostics = process_criteria(project)
    judgments = [review.get(key, {}).get("status") for key in rubric(project) if key not in diagnostics]
    outcomes = [c["status"] for c in checks.values()]
    if (not result["clean"] or not result["inputs_intact"] or not result["commits"]
            or "fail" in outcomes or "fail" in judgments):
        return "fail"
    if project == "java":
        architecture = checks.get("architecture", {})
        rules = architecture.get("rules", {})
        if "fail" in rules.values():
            return "fail"
        if (rules != dict.fromkeys(RULES, "pass") or architecture.get("status") != "pass"
                or checks.get("submitted", {}).get("status") != "reported"):
            return "unverified"
    if (result["omitted"] or "unverified" in outcomes
            or any(checks.get(key, {}).get("status") != "pass" for key in ("public", "hidden"))
            or "answer.txt" not in result["hashes"]
            or any(item != "pass" for item in judgments)):
        return "unverified"
    return "pass"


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


def collect(root):
    batch, grid, results, interrupted = read_batch(root)
    project = batch.get("project", "shuttle")
    criteria = rubric(project)
    java = project == "java"
    teams = list(batch["teams"])
    receipts = batch["runs"]
    complete = len(receipts) == len(grid) and not interrupted
    prices = parse_answer((root / "rates.json").read_text())["openai"]
    title = "Java wallet" if java else "Shuttle"
    lines = [f"# {title} implementation comparison", "",
             f"{batch['utc']} · {batch['client']} · harness {batch['revision']}", "",
             f"Starter `{batch.get('starter', 'unknown (preparation incomplete)')}` · hidden checks "
             f"`{batch['acceptance']}` · image `{batch['image']}`", "",
             "A runs solo. B adds rules. C and D add implement-change and a team. "
             "Seconds cover implementation and internal review. Token and estimated USD totals cover linked "
             "sessions, including retries. External assessment and grading are separate. A dash means unavailable.",
             "", prices["basis"], ""]
    if len(teams) == 1:
        lines += ["**Single variant.** No comparison or cost advantage can be inferred.", ""]
    if not complete:
        lines += ["**Incomplete batch.** Missing candidates preclude a comparison.", ""]
    suites = ["public", "hidden", *(["architecture"] if java else []), "submitted"]
    headers = ["Public", "Hidden", *(["ArchUnit"] if java else []), "New tests²"]
    lines += [row("Variant", "Effort", "Candidate", "Commit", "Commits", "Git clean", "Ignored¹", "Inputs intact",
                  "Routing", *headers, "Product", "Seconds", "Tokens", "Est. USD"),
              row(*["---"] * (13 + len(headers)))]
    for r in results:
        scores = [f"{c['passed']}/{c['total']} {c['status']}" for c in
                  (r["checks"][k] for k in suites)]
        lines.append(row(r["variant"], r["effort"], r["candidate"], r["revision"][:12], r["commits"],
                         r["clean"], r["omitted"], r["inputs_intact"], r["routing"], *scores, r["status"],
                         r["seconds"], r["tokens"], r["cost_usd"]))
    lines += ["", "¹ See ignored.txt for omitted files.", "",
              "² Submitted tests are untrusted diagnostics. Java counts one suite entry point. "
              "Acceptance requires the trusted checks and six independent product judgments. "
              "The team's internal process is assessed separately."]
    if java:
        lines += ["", "## ArchUnit", "", f"Checks `{batch['archunit']['checks']}` · " +
                  ", ".join(batch["archunit"]["jars"]), "",
                  "See architecture.log for the class and access evidence. Missing results remain unverified.", "",
                  row("Variant", "Effort", *RULES), row(*["---"] * (len(RULES) + 2))]
        for r in results:
            rules = r["checks"]["architecture"].get("rules", {})
            lines.append(row(r["variant"], r["effort"], *(rules.get(k, "unverified") for k in RULES)))
    lines += ["", "## Independent assessment", "", row("Variant", "Effort", *criteria), row(*["---"] * (len(criteria) + 2))]
    for r in results:
        lines.append(row(r["variant"], r["effort"], *(r["review"][k]["status"] for k in criteria)))
    lines += ["", "## Observed team", "",
              row("Variant", "Effort", "Role", "Provider", "Model", "Observed effort", "Uncached", "Cached",
                  "Output", "Est. USD"), row(*["---"] * 10)]
    for r in results:
        for actor in r["roles"]:
            lines.append(row(r["variant"], r["effort"], *(actor.get(k) for k in (
                "role", "actual_provider", "actual_model", "effort", "uncached_input", "cached_input", "output", "usd"))))
    lines += ["", "## Comparability", "",
              "Cost differences below require accepted submissions, complete pricing and a full batch. "
              "One result per team and effort cannot establish equivalent quality or justify a new default.", ""]
    if interrupted:
        receipt = receipts[-1]
        variant, effort = grid[len(receipts) - 1]
        evidence = ", ".join(receipt.get("evidence", [])) or "available files"
        cost = receipt.get("cost_usd")
        usage = "The total cost is unknown." if cost is None else f"Recorded team cost is {cost} USD."
        lines += ["## Incomplete attempts", "",
                  f"- {variant} {effort} · {receipt['state']} at {receipt['stage']} "
                  f"({receipt.get('interruption', 'no completion receipt')}). {usage} "
                  f"Inspect `runs/{receipt['candidate']}` ({evidence}).", ""]
    for r in results:
        label = f"{r['variant']} {r['effort']}"
        for gap in [*r["gaps"], r["accounting_error"]]:
            if gap:
                lines.append(f"- {label} · {gap}")
        if complete and "A" in teams and r["variant"] != "A" and r["status"] == "pass" and r["cost_usd"] is not None:
            base = next(a for a in results if a["variant"] == "A" and a["effort"] == r["effort"])
            if base["status"] == "pass" and base["cost_usd"] is not None and Decimal(base["cost_usd"]) > 0:
                delta = (Decimal(r["cost_usd"]) / Decimal(base["cost_usd"]) - 1) * 100
                lines.append(f"- {label} · {delta:+.1f}% estimated cost vs A at the same effort")
    lines += ["", "See each private review packet for evidence and each result.json for the observed "
              "assignments, applied rates, measurements and checks.", ""]
    return "\n".join(lines)
