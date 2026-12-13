"""Join frozen delivery evidence with independent assessments, without running submitted code."""

from decimal import Decimal
import re

from artifacts import file_digest
from delivery_project import tree_hash
from delivery_review import PROCESS_CRITERIA, RUBRIC, read_review
from fact_checks import parse_answer
from trends import row


def verdict(result, review):
    checks = result["checks"]
    if result["exit_code"] or any(c["status"] == "error" for c in checks.values()):
        return "error"
    if result["routing"] != "pass":
        return "unverified"
    judgments = [c["status"] for key, c in review.items() if key not in PROCESS_CRITERIA]
    outcomes = [c["status"] for c in checks.values()]
    if (not result["clean"] or not result["inputs_intact"] or not result["commits"]
            or "fail" in outcomes or "fail" in judgments):
        return "fail"
    if (result["omitted"] or "unverified" in outcomes
            or any(checks[key]["status"] != "pass" for key in ("public", "hidden"))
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
    for name, expected in result["hashes"].items():
        if (directory / name).parent != directory or file_digest(directory / name) != expected:
            raise ValueError(f"Evidence changed for {candidate}")
    settings = parse_answer((directory / "run.json").read_text())
    if settings != {"provider": "openai", "team": batch["teams"][variant], "effort": effort}:
        raise ValueError(f"Requested team changed for {candidate}")
    if tree_hash(packet, exclude=("assessment.json",)) != result["packet_hash"]:
        raise ValueError(f"Review packet changed for {candidate}")
    review = read_review(packet, candidate, result["revision"])
    return {**result, "review": review, "status": verdict(result, review)}


def collect(root):
    batch = parse_answer((root / "delivery.json").read_text())
    if batch["version"] != 1 or file_digest(root / "rates.json") != batch["prices"]:
        raise ValueError("Unsupported protocol or changed prices")
    grid = [(v, e) for e in batch["efforts"] for v in "ABCD"]
    receipts = batch["runs"]
    if not receipts or len(receipts) > len(grid) or len({r["candidate"] for r in receipts}) != len(receipts):
        raise ValueError("Missing or repeated candidate")
    results = [read_candidate(root, receipt, batch, *grid[i]) for i, receipt in enumerate(receipts)]
    complete = len(results) == len(grid)
    prices = parse_answer((root / "rates.json").read_text())["openai"]
    lines = ["# Shuttle implementation comparison", "",
             f"{batch['utc']} · {batch['client']} · harness {batch['revision']}", "",
             f"Starter `{batch['starter']}` · hidden checks `{batch['acceptance']}` · image `{batch['image']}`", "",
             "A runs solo. B adds rules. C and D add implement-change and a team. "
             "Seconds cover implementation and internal review. Token and estimated USD totals cover linked "
             "sessions, including retries. External assessment and grading are separate. A dash means unavailable.",
             "", prices["basis"], ""]
    if not complete:
        lines += ["**Incomplete batch.** Missing candidates preclude a comparison.", ""]
    lines += [row("Variant", "Effort", "Candidate", "Commit", "Commits", "Git clean", "Ignored¹", "Inputs intact",
                  "Routing", "Public", "Hidden", "New tests²", "Product", "Seconds", "Tokens", "Est. USD"),
              row(*["---"] * 16)]
    for r in results:
        scores = [f"{c['passed']}/{c['total']} {c['status']}" for c in
                  (r["checks"][k] for k in ("public", "hidden", "submitted"))]
        lines.append(row(r["variant"], r["effort"], r["candidate"], r["revision"][:12], r["commits"],
                         r["clean"], r["omitted"], r["inputs_intact"], r["routing"], *scores, r["status"],
                         r["seconds"], r["tokens"], r["cost_usd"]))
    lines += ["", "¹ Ignored files other than Python bytecode leave the submission unverified. See ignored.txt.",
              "", "² Submitted test counts are untrusted diagnostics. Product acceptance covers the trusted "
              "public and hidden checks and six independent judgments. It does not certify execution of the "
              "participant's tests. Review quality and detection are separate diagnostics.",
              "", "## Independent assessment", "", row("Variant", "Effort", *RUBRIC), row(*["---"] * (len(RUBRIC) + 2))]
    for r in results:
        lines.append(row(r["variant"], r["effort"], *(r["review"][k]["status"] for k in RUBRIC)))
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
    for r in results:
        label = f"{r['variant']} {r['effort']}"
        for gap in [*r["gaps"], r["accounting_error"]]:
            if gap:
                lines.append(f"- {label} · {gap}")
        if complete and r["variant"] != "A" and r["status"] == "pass" and r["cost_usd"] is not None:
            base = next(a for a in results if a["variant"] == "A" and a["effort"] == r["effort"])
            if base["status"] == "pass" and base["cost_usd"] is not None and Decimal(base["cost_usd"]) > 0:
                delta = (Decimal(r["cost_usd"]) / Decimal(base["cost_usd"]) - 1) * 100
                lines.append(f"- {label} · {delta:+.1f}% estimated cost vs A at the same effort")
    lines += ["", "See each private review packet for evidence and each result.json for the observed "
              "assignments, applied rates, measurements and checks.", ""]
    return "\n".join(lines)
