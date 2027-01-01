"""Render the experiment data without reopening private evidence."""

import unittest

from domain.experiment_grades import decide
from domain.experiment_report import report
from fixtures.definition import example
from interfaces import experiment_markdown
from interfaces.experiment_markdown import render
from tests.unit.test_experiment_report import attempt, plan, session


class ExperimentMarkdownTests(unittest.TestCase):
    def test_invisible_cli_still_reports_zero_baseline_invocations(self):
        # Given a normal exit through an absolute Java path, with no mutation attempted.
        original = attempt(product={"status": "unverified", "regression": {
            "status": "unverified", "skipped": "No CLI invocation observed through -Dproduct",
            "baseline": {"status": "reported", "invocations": 0, "replays": 0, "mutations": 0},
        }})
        # When rendering, then show the observed zero without inventing a second run.
        markdown = render(report(plan(), [original]))
        self.assertIn("| Baseline | 0 | 0 | 0 |", markdown)
        self.assertNotIn("Fault injected", markdown)
        self.assertIn("No CLI invocation observed through -Dproduct", markdown)

    def test_write_evidence_reports_denial_retry_and_replay_separately_from_product_status(self):
        # Given a passing product with a submitted suite that skipped write denial.
        proof = {"status": "unverified", "reason": "No enforced update denial",
                 "observed": {"invocations": 3, "denied": 0, "retried": 0, "replayed": 0}}
        original = attempt(product={"status": "pass", "regression": {"status": "pass", "write_failure": proof}})
        # When rendering, then an absent observation cannot look like successful write coverage.
        markdown = render(report(plan(), [original]))
        self.assertIn("| Write coverage | CLI calls | Denied | Retried | Replayed |", markdown)
        self.assertIn("| unverified | 3 | 0 | 0 | 0 |", markdown)
        self.assertIn("No enforced update denial", markdown)
        self.assertNotIn("Write coverage", render(report(plan(), [attempt()])))

    def test_planning_block_and_phase_usage_are_visible(self):
        # Given a verified stop and one metered detail launch.
        original = attempt(sessions=[session(phase="detailing", cached_input=0)])
        original["workflow"].update(stop="blocked", stage="blocked", diagnosis={
            "kind": "assignment", "steps": ["integration"],
            "reason": "Assignment conflict for step integration.",
        })

        # When rendering, then the actual step and its cached inputs and cost remain inspectable.
        markdown = render(report(plan(), [original]))
        self.assertIn("| plain | detailing | 1 | 0 | $0.00015 |", markdown)
        self.assertIn("| detailing | 1 | 0 | $0.00015 |", markdown)
        self.assertIn("Planning stop (assignment). Assignment conflict for step integration.", markdown)

    def test_execution_budget_stop_reports_the_shortfall_in_its_own_phase(self):
        original = attempt()
        original["workflow"].update(stop="budget-exhausted", stage="correcting", diagnosis={
            "kind": "execution-call-budget", "step": "integration", "phase": "correcting",
            "used": 13, "limit": 14, "minimumRemaining": 2, "shortfall": 1,
        })

        markdown = render(report(plan(), [original]))

        self.assertIn("Execution call budget stopped step integration in correcting. "
                      "Used 13/14 calls, with 2 mandatory calls remaining and a shortfall of 1.", markdown)

    def test_organization_is_visible_when_business_rules_fail_and_build_failures_have_no_structural_evidence(self):
        # Given a good dependency graph and a bad refund alongside a noncompiling patch.
        original = attempt(product={"status": "fail", "behavior": "fail", "architecture": "pass",
                                    "checks": {"hidden": {"scenarios": {"impossible_refund": "fail"}},
                                               "architecture": {"rules": {"storage_route": "pass"}}},
                                    "regression": {"status": "pass"}})
        broken = attempt("rules", product={"status": "fail", "behavior": "fail", "architecture": "fail",
                                           "checks": {"hidden": {"exit_code": 10}, "architecture": {"rules": {}}}})
        # When rendering the matched results, then the rule and scenario remain separately inspectable.
        data = report(plan(), [original, broken])
        markdown = render(data)
        self.assertIn("| plain | 0 / 1 / 0 | 1 / 0 / 0 | 1 / 0 / 0 |", markdown)
        self.assertIn("| rules | 0 / 0 / 1 | 0 / 0 / 1 | 0 / 0 / 1 |", markdown)
        self.assertIn(r"| impossible\_refund | fail |", markdown)
        self.assertIn(r"| storage\_route | pass |", markdown)

    def test_summary_precedes_realized_attempts_and_displays_rubric_receipts_and_session_evidence(self):
        # Given matched original attempts and a retry with a product and release judgment.
        original = attempt()
        original["workflow"].update(stop="timeout", stage="grading")
        retry = attempt(id="plain-retry", retry_of="plain-1", release={
            "status": "pass", "decision": "pass", "human": "unverified", "human_required": False,
            "gates": {"required_commits": "pass"},
            "independent": {"handoff": "pass"},
        }, product={"status": "pass", "behavior": "pass", "architecture": "pass", "checks": {
            "hidden": {"status": "pass", "passed": 6, "total": 6, "exit_code": 0},
        }, "regression": {"status": "pass", "refunded_replay": {"status": "fail", "exit_code": 1}}},
                        sessions=[session(role="implementer", observed={}, error="bad | <tag>\nend")])
        other = attempt("rules", sessions=[session(responses=None)], release={
            "status": "unverified", "decision": "pass", "human": "unverified", "human_required": True,
        })
        data = report(plan(), [original, other, retry])
        data["mode"] = "offline"

        # When rendering the same records.
        markdown = render(data)

        # Then summary, attempt and receipt tables retain their interpretation and original order.
        self.assertLess(markdown.index("## Variant summary"), markdown.index("## Attempts in realized order"))
        self.assertIn("| Session starts | Model calls (responses) |", markdown)
        self.assertIn("| plain | 1/1 | 1/1 | 1/1 (100.0%) | 1/1 (100.0%) | 1 | 1 | 2 | 4 | "
                      "$0.000148 (requested settings) | $0.000148 (requested settings) |", markdown)
        self.assertIn("| rules | 1/1 | 1/1 | 1/1 (100.0%) | 0/1 (0.0%) | 0 | 0 | 1 | unavailable |", markdown)
        self.assertIn("rules − plain", markdown)
        self.assertIn("| plain-1 | 1 | plain | — | delivered | timeout | grading | 0 | pass | unverified |", markdown)
        self.assertIn("| plain-retry | 1 | plain | plain-1 | delivered", markdown)
        self.assertIn("| hidden | pass | 6/6 | 0 |", markdown)
        self.assertIn("| Refunded replay control | fail | unavailable | 1 |", markdown)
        self.assertIn("| Release gate | required commits | pass |", markdown)
        self.assertIn("| Independent criterion | handoff | pass |", markdown)
        self.assertIn("| Human sign-off | Human sign-off required |", markdown)
        self.assertIn("| pass | pass | unverified | no |", markdown)
        self.assertIn("| unverified | pass | unverified | yes |", markdown)
        self.assertIn("| delivery | implementer | session-a | unobserved / unobserved / unobserved / unobserved |", markdown)
        self.assertIn(r"bad \| &lt;tag&gt; end", markdown)
        self.assertLess(markdown.index("Offline session counters are synthetic"), markdown.index("## Variant summary"))
        self.assertIn("Actual charges unavailable. External grading cost unavailable.", markdown)

    def test_partial_price_and_unavailable_time_are_rendered_as_distinct_from_complete_estimates(self):
        # Given an interrupted attempt with one metered session and one missing receipt.
        partial = attempt(usage_complete=False, approval_seconds=None, gaps=["A session receipt is missing."],
                          sessions=[session(), session(session="unknown", cached_input=None)])

        # When rendering, then the subset is labeled partial and no unit cost or active time is implied.
        markdown = render(report(plan(), [partial]))
        self.assertIn("$0.000074 (partial) | unavailable |", markdown)
        self.assertIn("| 4 | 0 | unavailable | unavailable | 8 |", markdown)
        self.assertIn("- A session receipt is missing.", markdown)
        self.assertIn("- Incomplete participant token usage.", markdown)


def summary_plan(*names, metrics=None, baseline=None):
    definition = example()
    task, executor = definition["tasks"][0], definition["executors"][0]
    reporting = definition["reporting"]
    if metrics is not None:
        reporting["metrics"] = metrics
    if baseline is not None:
        reporting["baseline"] = {executor["name"]: baseline}
    template = plan()
    return {**template, "shared": {"price": template["shared"]["price"]},
            "variants": dict.fromkeys(names, template["variants"]["plain"]),
            "matrix": [{"id": f"{name}-1", "round": 1, "variant": name} for name in names],
            "config": {"experiment": definition["name"], "block": executor["name"], "task": task["name"],
                       "reporting": reporting}}


def summary_attempt(variant="plain", **changes):
    return attempt(variant, task="edit", block="work", product=None, **changes)


def observation(status, score, reason, evidence):
    return {"status": status, "score": score, "reason": reason, "evidence": evidence}


class SummaryMarkdownTests(unittest.TestCase):
    def test_single_variant_reports_configured_metrics_and_raw_scores(self):
        # Given a score without a weight and a required minimum that the finding misses.
        spec = dict(example()["graders"][0], range=[0, 5], minimumScore=1)
        grade = decide([spec], {"check": observation("pass", 0, "Zero from [logic] | <tag> ~~detail~~",
                                                     "Fixture value `0`\nSecond line")})
        row = summary_attempt(grade=grade, release={"status": "fail", "decision": "fail"},
                              sessions=[session(input=0, cached_input=0, output=0, reasoning=0)])

        # When rendering a configured summary, then the raw score and required failure remain visible.
        markdown = render(report(summary_plan("plain"), [row]))
        self.assertIn("# sample", markdown)
        self.assertIn("Task edit", markdown)
        self.assertIn("Block work", markdown)
        self.assertIn("| Variant | Originals started / planned | Stops | Retries | Evidence gaps | Acceptance | Total tokens |",
                      markdown)
        self.assertIn("| plain | 1/1 | 0 | 0 | 0 | 0/1 (0.0%) | 0 |", markdown)
        self.assertIn("| check | pass | 0 | 0–5 | 0.0% | unavailable | fail | 1 |", markdown)
        self.assertIn(r"Zero from \[logic\] \| &lt;tag&gt; \~\~detail\~\~ | Fixture value \`0\` Second line", markdown)
        self.assertIn("| plain-1 | 1 | plain | — | delivered | completed | ready | fail | fail | 0 |", markdown)
        self.assertIn("At least two variants are required for matched differences.", markdown)
        for excluded in ("Weighted score", "API-equivalent USD", "Replay coverage", "Business scenario", "Wallet"):
            self.assertNotIn(excluded, markdown)

    def test_weighted_zero_and_incomplete_score_remain_distinct_in_a_stopped_attempt(self):
        # Given an observed zero and a second attempt with missing score and partial usage.
        spec = dict(example()["graders"][0], range=[0, 10], weight=1)
        measured = decide([spec], {"check": observation("fail", 0, "Failed measured check", "Measured zero")})
        missing = decide([spec], {})
        first = summary_attempt(grade=measured, release={"status": "fail", "decision": "fail"})
        other = summary_attempt("rules", grade=missing, usage_complete=False,
                                gaps=["A receipt | <missing>"],
                                sessions=[session(), session(session="missing", observed={}, cached_input=None)])
        other["workflow"].update(stop="timeout", stage="dispatch",
                                 diagnosis={"kind": "fixture", "reason": "Timed out on the protected evidence."})
        options = summary_plan("plain", "rules", metrics=["score", "cost_usd"])

        # When rendering, then show the known subtotal, observed settings and stop alongside both grade values.
        markdown = render(report(options, [first, other]))
        self.assertIn("| plain-1 | 1 | plain | — | delivered | completed | ready | fail | fail | 0.0% |", markdown)
        self.assertIn("| rules-1 | 1 | rules | — | delivered | timeout | dispatch | unverified | unverified | unavailable |",
                      markdown)
        self.assertIn("$0.000074 (partial)", markdown)
        self.assertIn("No finding recorded.", markdown)
        self.assertIn("Timed out on the protected evidence.", markdown)
        self.assertIn(r"- A receipt \| &lt;missing&gt;", markdown)
        self.assertIn("openai / gpt-6.1-terra / low / standard", markdown)
        self.assertIn("unobserved / unobserved / unobserved / unobserved", markdown)

    def test_baseline_compares_only_selected_pairs_and_requires_observed_values(self):
        # Given three variants and a chosen baseline with one fully observed comparison.
        variants = ("plain", "rules", "other")
        spec = dict(example()["graders"][0], range=[1, 5], weight=1)
        def scored(number):
            return decide([spec], {"check": observation("pass", number, "Scored", "Observed")})

        rows = [summary_attempt("plain", grade=scored(5), release={"status": "pass", "decision": "pass"}),
                summary_attempt("rules", grade=scored(3), release={"status": "pass", "decision": "pass"}),
                summary_attempt("other", grade=decide([spec], {}))]
        options = summary_plan(*variants, metrics=["score", "acceptance"], baseline="rules")

        # When rendering, then compare only against the baseline and show matched originals and sample sizes.
        markdown = render(report(options, rows))
        self.assertIn("Baseline variant rules.", markdown)
        self.assertIn(r"| plain − rules | 1/1 | 50.0% \[50.0%, 50.0%\] (n=1) | 0 \[0, 0\] (n=1) |", markdown)
        self.assertIn("| other − rules | 1/1 | unavailable (n=0) | unavailable (n=0) |", markdown)
        self.assertIn("| plain − rules | 1 | rules-1 | plain-1 | 50.0% | 0 |", markdown)
        self.assertNotIn("other − plain", markdown)

    def test_copied_wallet_uses_summary_layout_and_preserves_distinct_product_and_acceptance(self):
        # Given a Wallet report with summary layout and a passing raw Wallet grade with a dirty checkout.
        options = summary_plan("plain", metrics=["acceptance"])
        options["shared"] = plan()["shared"]
        spec = {"name": "wallet", "builtin": "wallet", "required": True, "range": [0, 9], "minimumScore": 9}
        row = summary_attempt(grade=decide([spec], {"wallet": observation("pass", 9, "Passed checks", "Nine scenarios")}),
                              release={"status": "fail", "decision": "pass", "gates": {"required_commits": "fail"}})
        row["product"] = {"status": "pass", "behavior": "pass"}
        row["capture"].update(clean=False, commits=2)

        # When rendering, then show the raw grade, product evidence and failed commit gate in the selected layout.
        markdown = render(report(options, [row]))
        self.assertTrue(markdown.startswith("# sample\n"))
        self.assertIn("| wallet | pass | 9 | 0–9 | 100.0% | unavailable | pass | 9 | Passed checks | Nine scenarios |", markdown)
        self.assertIn("| Grade | Product behavior | Architecture | Regression coverage |", markdown)
        self.assertIn("| Release gate | required commits | fail |", markdown)
        self.assertIn("| plain-1 | 1 | plain | — | delivered | completed | ready | pass | fail |", markdown)


class PublicSummaryTests(unittest.TestCase):
    def test_only_selected_public_fields_survive_rendering(self):
        # Given matched result records containing private text in both expected and malformed fields.
        metrics = ["acceptance", "score", "tokens", "cost_usd"]
        definition = example()
        definition["reporting"]["metrics"] = metrics
        definition["executors"][0]["variants"] = [{"name": name, "adapter": name} for name in ("plain", "rules")]
        spec = dict(example()["graders"][0], range=[0, 5], weight=1)
        measured = decide([spec], {"check": observation("fail", 0, "PRIVATE_REASON", "PRIVATE_EVIDENCE")})
        first = summary_attempt(grade=measured, release={"status": "fail", "decision": "fail"},
                                sessions=[session(input=0, cached_input=0, output=0, reasoning=0)])
        other = summary_attempt("rules", grade=decide([spec], {}), usage_complete=False,
                                gaps=["PRIVATE_GAP"], sessions=[session(), session(cached_input=None)])
        block = report(summary_plan("plain", "rules", metrics=metrics), [first, other])
        block["plan"]["config"]["prompt"] = "PRIVATE_PROMPT"
        block["attempts"][0]["id"] = "PRIVATE_ID"
        block["attempts"][0]["capture"]["revision"] = "PRIVATE_REVISION"
        block["attempts"][0]["sessions"][0]["error"] = "PRIVATE_TRACE"
        block["attempts"][1]["workflow"]["stop"] = "PRIVATE_STATUS"
        block["attempts"][1]["usage"]["cost_usd"] = "PRIVATE_COST"
        block["attempts"][1]["usage"]["tokens"] = "PRIVATE_TOKENS"
        block["paired"][0]["rounds"][0]["right_attempt"] = "PRIVATE_PAIR_ID"

        # When rendering the public projection, then safe numeric observations and available subtotals survive.
        markdown = experiment_markdown.public_summary(definition, [block])
        self.assertTrue(markdown.startswith("# Experiment · sample\n"))
        self.assertIn("## edit · work", markdown)
        self.assertIn("| plain | 1 | no | completed | fail | fail | 0.0% | 0 | $0.00 |", markdown)
        self.assertIn("| rules | 1 | no | unavailable | unverified | unverified | unavailable | unavailable | $0.000074 (partial) |",
                      markdown)
        self.assertIn("| rules | 1 | 1 | 0 | 0 | 0/1 (0.0%) | 220 (partial) | $0.000074 (partial) |", markdown)
        self.assertIn("| plain | rules | 1 | unavailable | unavailable | unavailable | unavailable |", markdown)
        self.assertNotIn("PRIVATE_", markdown)
        self.assertNotIn("openai", markdown)

    def test_unselected_metrics_are_omitted_and_unsafe_names_are_rejected(self):
        # Given a definition that selects only acceptance and a matching report.
        definition = example()
        definition["reporting"]["metrics"] = ["acceptance"]
        definition["executors"][0]["variants"] = [{"name": "plain", "adapter": "plain"}]
        block = report(summary_plan("plain", metrics=["acceptance"]), [summary_attempt()])

        # When rendering, then the selected metrics determine the public columns.
        markdown = experiment_markdown.public_summary(definition, [block])
        self.assertIn("| Variant | Round | Retry | Stop | Grade | Acceptance |", markdown)
        self.assertNotIn("Total tokens", markdown)
        self.assertNotIn("API-equivalent USD", markdown)
        self.assertNotIn("Weighted score", markdown)

        # And a path-like variant identity fails closed.
        block["attempts"][0]["variant"] = "secret/path"
        with self.assertRaises(ValueError):
            experiment_markdown.public_summary(definition, [block])
