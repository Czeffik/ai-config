from dataclasses import replace
from decimal import Decimal
import unittest

from domain.measurements import Snapshot, update
from domain.metric_fields import freeze_metrics
from domain.report_data import decode, encode, scope_digest
from interfaces.report_pages import pages
from unit.test_measurements import observation, workflow


class ReportPagesTests(unittest.TestCase):
    def test_empty_snapshot_has_workflow_first_and_working_relative_links(self):
        rendered = pages(Snapshot(), {})
        readme = rendered["README.md"]
        self.assertIn("## Deliver-task workflows", readme)
        self.assertLess(readme.index("Deliver-task workflow performance is unmeasured"),
                        readme.index("## Implementation team experiments"))
        self.assertIn("](skills.md)", readme)
        self.assertIn("](README.md)", rendered["skills.md"])
        for page in rendered.values():
            self.assertIn("](latest.json)", page)
            self.assertIn("](../../documentation/evaluations.md)", page)

    def test_workflow_observed_roles_grades_partial_evidence_and_deltas(self):
        team = (("coordinator", "model-a", "medium"), ("worker", "model-w", "high"))
        agents = [
            {"role": role, "observed_model": model, "observed_effort": effort}
            for role, model, effort in team
        ]
        metrics = freeze_metrics({"decisions_hash": "d" * 64, "agents": agents,
                                  "coverage": {"checked": 5, "passed": 4, "total": 5}})
        a = workflow(variant="control", team=team, details=metrics)
        b = workflow(uid="b", variant="B", order=1, score=Decimal("91.25"),
                     team=(team[0], ("worker", "model-v", "low")),
                     details=freeze_metrics({"decisions_hash": "d" * 64, "agents": [
                         agents[0], {"role": "worker", "observed_model": "model-v", "observed_effort": "low"},
                     ]}))
        prior = update(Snapshot(), [replace(b, uid="prior-b", score=Decimal("95.50"))])
        pending = workflow(uid="pending", variant="C", order=2, verified=False, status="unverified",
                           accepted=None, score=None, critical=None, details=())
        failed = workflow(uid="failed", variant="D", order=3, status="fail", critical=1,
                          details=freeze_metrics({"decisions_hash": "d" * 64,
                                                  "observed_model": "model-a", "observed_effort": "medium"}))
        current = update(prior, [a, replace(b, at="2026-12-24T12:00:00Z"), pending, failed])
        key = "workflow/deliver-task/shuttle"
        report = pages(current, {key: {"digest": scope_digest(current, key),
                                       "text": "Variant B had limited evidence."}})["README.md"]
        self.assertIn("Δ team USD | Δ team points | Δ prior run USD | Δ prior run points", report)
        self.assertIn("| — | +1.25 | — | −4.25 |", report)
        self.assertIn("coordinator: model-a / medium<br>worker: model-w / high", report)
        self.assertIn("| pass | Accepted | 0 | 5/5 |", report)
        self.assertIn("Partial or unverified observations", report)
        self.assertIn("| unverified | Unverified |", report)
        self.assertIn("| Score / 100 | Recommendation eligible |", report)
        control_row = next(line for line in report.splitlines() if line.startswith("| control | skill | openai |"))
        self.assertIn("| pass | Accepted | 0 | 5/5 | — | 90 | Yes |", control_row)
        failed_row = next(line for line in report.splitlines() if line.startswith("| D | skill | openai |"))
        self.assertIn("| fail | Accepted | 1 | — | — | 90 | No |", failed_row)
        self.assertIn("Variant B had limited evidence.", report)

    def test_priced_rows_show_four_exact_deltas_in_declared_order(self):
        # given: two priced settings and an earlier baseline for the newer setting
        a = observation("a", usd=Decimal("3.00000007"), score=Decimal(85))
        prior_b = observation("prior-b", variant="B", order=1, model="model-b",
                              usd=Decimal("1.49999999"), score=Decimal(95))
        before = update(Snapshot(), [prior_b])
        b = replace(prior_b, uid="b", at="2026-12-24T12:00:00Z", usd=Decimal("2.00"), score=Decimal(90))

        # when: the complete measurements are rendered
        report = pages(update(before, [b, a]), {})["skills.md"]

        # then: the rows use declared order and all four differences retain precision
        self.assertLess(report.index("| A |"), report.index("| B |"))
        self.assertIn("| 2.00 | 90 | −1.00000007 | +5 | +0.50000001 | −5 |", report)

    def test_experiments_controls_diagnostics_and_history_are_separate(self):
        # given: decisions under applied and control conditions plus distinct experiment types
        original = "a" * 40
        details = freeze_metrics({"observed_model": "observed-model", "observed_effort": "low",
                                  "coverage": {"checked": 4, "passed": 4, "total": 5}})
        items = [
            observation("decision", details=details),
            observation("pending", variant="C", order=2, model="model-c", verified=False,
                        status="unverified", score=None, critical=None, details=details),
            observation("control", variant="control-only", condition="plain"),
            observation("rule", condition="rules", task="rules/architecture"),
            observation("rule-control", variant="rule-control-only", condition="plain",
                        task="rules/architecture"),
            observation("diagnostic", kind="diagnostic", task="research-topic/roles"),
            observation("delivery", kind="delivery", task="implement-change/java",
                        accepted=False, details=details),
        ]
        snapshot = update(Snapshot(), items)

        # when: the summary and full report are rendered
        rendered = pages(snapshot, {}, {"batch": {"source_revision": original}})
        decoded, _, _ = decode(encode(snapshot, {}))
        readme, skills = rendered["README.md"], rendered["skills.md"]
        decisions, diagnostics = skills.split("## Research diagnostics")

        # then: each decision table uses the task's applied condition and observed assignments
        self.assertIn("<summary>deliver-task/review-recovery</summary>", decisions)
        self.assertIn("<summary>rules/architecture</summary>", decisions)
        self.assertEqual(decisions.count("Condition `skill`"), 1)
        self.assertEqual(decisions.count("Condition `rules`"), 1)
        self.assertIn("| A | observed-model / low | pass | 0 | 4/5 |", decisions)
        self.assertIn("| C | observed-model / low | unverified | — | 4/5 |", decisions)
        self.assertNotIn("| Condition |", decisions)
        self.assertNotIn("coordinator:", decisions)

        # and: control measurements remain in the full report
        self.assertEqual(decisions.count("Control observations are included in [the full report](latest.json)."), 1)
        self.assertNotIn("control-only", decisions)
        self.assertEqual({row.observation.uid for row in decoded.rows if row.observation.condition == "plain"},
                         {"control", "rule-control"})

        # and: experiment and diagnostic tables retain their labels and publication context
        self.assertIn("| A | skill | coordinator: observed-model / low | pass | Declined |", readme)
        self.assertIn("Original measurement groups and coverage", readme)
        self.assertIn("<summary>research-topic/roles</summary>", diagnostics)
        self.assertIn("| Team | Condition |", diagnostics)
        self.assertIn("Advice pending.", skills)
        self.assertNotIn("Recommendation eligible", readme)

    def test_control_only_probe_reports_applied_condition_is_unmeasured(self):
        # given: the control is the only measurement of this skill
        snapshot = update(Snapshot(), [observation("control", condition="plain")])

        # when: the skill page is rendered
        report = pages(snapshot, {})["skills.md"]

        # then: the task identifies the missing applied condition and points to the control
        self.assertIn("The applied condition (`skill`) is unmeasured.", report)
        self.assertIn("Control observations are included in [the full report](latest.json).", report)
        self.assertNotIn("| Team |", report)
