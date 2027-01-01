"""Render the experiment data without reopening private evidence."""

import unittest

from domain.experiment_report import report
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
