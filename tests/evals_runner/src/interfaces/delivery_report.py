"""Render delivery comparison evidence as Markdown."""

from domain.delivery_report import batch_complete, cost_deltas
from domain.delivery_review import rubric
from infrastructure.delivery_report import read_batch, read_prices
from domain.java_checks import RULES
from interfaces.trends import row


def render(batch, grid, results, interrupted, prices, *, rubric, rules, row):
    project = batch.get("project", "shuttle")
    criteria = rubric(project)
    java = project == "java"
    teams = list(batch["teams"])
    receipts = batch["runs"]
    complete = batch_complete(receipts, grid, interrupted)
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
                  row("Variant", "Effort", *rules), row(*["---"] * (len(rules) + 2))]
        for r in results:
            observed_rules = r["checks"]["architecture"].get("rules", {})
            lines.append(row(r["variant"], r["effort"], *(observed_rules.get(k, "unverified") for k in rules)))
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
    for r, delta in zip(results, cost_deltas(complete, teams, results)):
        label = f"{r['variant']} {r['effort']}"
        for gap in [*r["gaps"], r["accounting_error"]]:
            if gap:
                lines.append(f"- {label} · {gap}")
        if delta is not None:
            lines.append(f"- {label} · {delta:+.1f}% estimated cost vs A at the same effort")
    lines += ["", "See each private review packet for evidence and each result.json for the observed "
              "assignments, applied rates, measurements and checks.", ""]
    return "\n".join(lines)


def collect(root):
    batch, grid, results, interrupted = read_batch(root)
    prices = read_prices(root)
    return render(batch, grid, results, interrupted, prices, rubric=rubric, rules=RULES, row=row)
