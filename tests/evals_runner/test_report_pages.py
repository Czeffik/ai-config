from dataclasses import replace
from decimal import Decimal
import unittest

from measurements import Snapshot, update
from metric_fields import freeze_metrics
from report_data import scope_digest
from report_pages import pages
from test_measurements import observation, workflow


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
        original = "a" * 40
        items = [
            observation("decision"),
            observation("control", condition="plain"),
            observation("rule", condition="rules", task="rules/architecture"),
            observation("diagnostic", kind="diagnostic", task="research-topic/roles"),
            observation("delivery", kind="delivery", task="implement-change/java", accepted=False),
        ]
        rendered = pages(update(Snapshot(), items), {}, {"batch": {"source_revision": original}})
        readme, skills = rendered["README.md"], rendered["skills.md"]
        self.assertIn("| pass | Declined |", readme)
        self.assertIn("Original measurement groups and coverage", readme)
        self.assertIn("<summary>deliver-task/review-recovery</summary>", skills)
        self.assertIn("Control observation in [latest.json](latest.json) (1).", skills)
        self.assertIn("<summary>rules/architecture</summary>", skills)
        self.assertIn("## Research diagnostics", skills)
        self.assertIn("<summary>research-topic/roles</summary>", skills)
        self.assertIn("Advice pending.", skills)
        self.assertNotIn("Recommendation eligible", readme)
