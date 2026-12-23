"""Verify workflow scoring on immutable, explicitly scoped evidence."""

from dataclasses import FrozenInstanceError, replace
from datetime import date
from decimal import Decimal, localcontext
import unittest

from domain.workflow_score import (
    Assessment, Assignment, Binding, Criterion, Decision, Gate, PriceBasis, Receipt,
    Rejected, Segment, SegmentUsage, Usage, Workflow, grade,
)


class Trial:
    def __init__(self):
        self.binding = Binding("run-1", "deliver-task/shuttle", "base", "head", "config", "client", "rubric")
        self.gates = (
            Gate("plan-review", "plan-tree", "plan-review-ref"),
            Gate("approval", "plan-tree", "approval-ref"),
            Gate("final-review", "final-tree", "final-review-ref"),
            Gate("acceptance", "head", "acceptance-ref"),
        )
        self.decision = Decision("queue-policy", "a" * 64, "decision-ref")
        sources = ("independent", "human", "independent", "human")
        self.receipts = tuple(Receipt(self.binding, gate.reference, gate.kind, gate.target, source, True)
                              for gate, source in zip(self.gates, sources))
        self.receipts += (Receipt(self.binding, self.decision.reference, "decision", self.decision.answer,
                                  "human", True, self.decision.point),)
        self.criteria = (Criterion("fifo", True), Criterion("cancel"), Criterion("regression"))
        self.assessment = Assessment(self.binding, "assessment", True,
                                     (("fifo", True), ("cancel", False), ("regression", True)))
        self.coordinator = Assignment("coordinator", "terra", "medium")
        self.worker = Assignment("worker", "sol", "high")
        self.team = (self.coordinator, replace(self.worker, effort="default"))
        self.segments = (
            Segment("initial", "attempt-1", "interrupted"),
            Segment("resumed", "attempt-1"),
            Segment("corrected", "attempt-2"),
        )
        self.basis = PriceBasis("api-short-context", date(2026, 12, 13), "estimated")
        self.parts = (
            SegmentUsage("initial", True, "actor-a", self.coordinator, "planning", "deliver-task",
                         Decimal("12.5"), (("input", 9), ("cached_input", 2)), Decimal("1.234"), self.basis),
            SegmentUsage("resumed", True, "actor-a", self.coordinator, "implementation", "deliver-task",
                         Decimal("14.5"), (("input", 6),), Decimal("0"), self.basis),
            SegmentUsage("corrected", True, "actor-b", self.worker, "verification", "deliver-task",
                         Decimal("16"), (("input", 17),), Decimal("2.001"), self.basis),
        )
        self.usage = Usage(self.binding, "usage", self.parts, Decimal("32"))
        self.workflow = Workflow(
            self.binding, "final-tree", "complete", self.criteria, self.team,
            self.gates, (self.decision.point,), (self.decision,), self.receipts, self.assessment,
            self.segments, self.usage,
        )

    def grade(self, **changes):
        return grade(replace(self.workflow, **changes))


class WorkflowScoreTest(unittest.TestCase):
    def setUp(self):
        self.trial = Trial()

    def test_complete_run_uses_the_fixed_rubric_and_counts_resume_and_retry_separately(self):
        # Given independently supported reviews, decisions, grades and usage.
        trial = self.trial

        # When grading twice.
        verdict = trial.grade()
        replay = trial.grade()

        # Then all metrics are scoped, the explicit default has an observed effort,
        # and a noncritical failure does not bar a recommendation.
        self.assertEqual(verdict, replay)
        self.assertEqual(("pass", True, True, True),
                         (verdict.status, verdict.accepted, verdict.verified, verdict.eligible))
        self.assertEqual(Decimal("66.66666666666666666666666667"), verdict.score)
        self.assertEqual((2, 3, 0), (verdict.passed, verdict.checked, verdict.critical))
        self.assertEqual(((trial.decision.point, trial.decision.answer),), verdict.decisions)
        self.assertEqual((trial.coordinator, trial.worker), verdict.observed_team)
        self.assertEqual("default", verdict.team[1].effort)
        self.assertEqual((2, 3, 3, 3, 3),
                         (verdict.totals.attempts, verdict.totals.expected, verdict.totals.observed,
                          verdict.totals.complete, verdict.totals.priced))
        self.assertEqual(Decimal("3.235"), verdict.totals.usd)
        self.assertEqual(trial.basis, verdict.totals.basis)
        self.assertEqual((("input", 32),), verdict.totals.tokens)
        self.assertEqual(Decimal("32"), verdict.totals.elapsed_seconds)
        self.assertEqual(Decimal("43"), verdict.totals.participant_seconds)
        self.assertEqual(trial.parts, verdict.usage.segments)
        with self.assertRaises(FrozenInstanceError):
            verdict.score = 0

    def test_acceptance_requires_a_matching_human_receipt_for_the_delivered_head(self):
        trial = self.trial
        acceptance = trial.receipts[3]
        for label, gate, receipt in (
            ("missing", trial.gates[3], None),
            ("runner claim", trial.gates[3], replace(acceptance, source="runner")),
            ("unknown reference", replace(trial.gates[3], reference="foreign-ref"), acceptance),
            ("stale receipt", trial.gates[3], replace(acceptance, target="old-head")),
            ("stale gate", replace(trial.gates[3], target="old-head"), replace(acceptance, target="old-head")),
        ):
            with self.subTest(label=label):
                # Given incomplete or stale human evidence.
                receipts = (*trial.receipts[:3], trial.receipts[4]) + ((receipt,) if receipt else ())

                # When scoring the same assessed artifact.
                verdict = trial.grade(gates=(*trial.gates[:3], gate), receipts=receipts)

                # Then the independent score survives and human acceptance remains open.
                self.assertEqual(("unverified", None, True, False),
                                 (verdict.status, verdict.accepted, verdict.verified, verdict.eligible))
                complete = trial.grade()
                self.assertEqual(complete.score, verdict.score)
                self.assertEqual(complete.totals, verdict.totals)

    def test_explicit_human_rejection_remains_distinct_from_unknown(self):
        # Given a human rejection for the delivered HEAD and all references present.
        trial = self.trial
        receipts = (*trial.receipts[:3], replace(trial.receipts[3], confirmed=False), trial.receipts[4])

        # When grading the artifact.
        verdict = trial.grade(receipts=receipts)

        # Then the rejected run retains independent grade evidence.
        self.assertEqual(("fail", False, True, False),
                         (verdict.status, verdict.accepted, verdict.verified, verdict.eligible))

    def test_reviews_and_plan_approval_are_independent_ordered_revision_checks(self):
        trial = self.trial
        for label, gates, receipts in (
            ("no review", trial.gates, trial.receipts[1:]),
            ("no approval", trial.gates, (*trial.receipts[:1], *trial.receipts[2:])),
            ("no plan review gate", trial.gates[1:], trial.receipts),
            ("different plan", (*trial.gates[:1], replace(trial.gates[1], target="new-plan"), *trial.gates[2:]),
             (*trial.receipts[:1], replace(trial.receipts[1], target="new-plan"), *trial.receipts[2:])),
            ("approval precedes review", (trial.gates[1], trial.gates[0], *trial.gates[2:]), trial.receipts),
            ("new plan pending", (*trial.gates[:3], Gate("plan-review", "new-plan", "new-ref"), trial.gates[3]),
             (*trial.receipts, Receipt(trial.binding, "new-ref", "plan-review", "new-plan", "independent", True))),
            ("runner review", trial.gates, (*trial.receipts[:2], replace(trial.receipts[2], source="runner"),
                                           *trial.receipts[3:])),
            ("different final tree", trial.gates, (*trial.receipts[:2], replace(trial.receipts[2], target="older-tree"),
                                                   *trial.receipts[3:])),
        ):
            with self.subTest(label=label):
                # Given incomplete or stale workflow evidence.
                # When scoring independently assessed criteria.
                verdict = trial.grade(gates=gates, receipts=receipts)

                # Then approval and independent review stay unverified even with a human acceptance.
                self.assertEqual(("unverified", True, False, False),
                                 (verdict.status, verdict.accepted, verdict.verified, verdict.eligible))
                self.assertEqual(trial.grade().score, verdict.score)

    def test_correction_keeps_prior_review_but_requires_review_of_the_final_tree(self):
        # Given two independently reviewed code trees, only the corrected one is current.
        trial = self.trial
        earlier = Gate("final-review", "earlier-tree", "earlier")
        receipt = Receipt(trial.binding, "earlier", "final-review", "earlier-tree", "independent", True)

        # When grading with both reviews and then only the earlier one.
        verified = trial.grade(gates=(*trial.gates[:2], earlier, *trial.gates[2:]),
                               receipts=(*trial.receipts, receipt))
        stale = trial.grade(gates=(*trial.gates[:2], earlier, trial.gates[3]),
                            receipts=(*trial.receipts, receipt))

        # Then the corrected tree needs its own review.
        self.assertTrue(verified.eligible)
        self.assertFalse(stale.verified)

    def test_incomplete_or_dependent_assessment_has_coverage_without_a_score(self):
        trial = self.trial
        for assessment, checked, critical in (
            (None, 0, 0),
            (replace(trial.assessment, independent=False), 0, 0),
            (replace(trial.assessment, checks=(("fifo", False),)), 1, 1),
        ):
            with self.subTest(assessment=assessment):
                # Given absent, non-independent or partial assessment.
                # When grading.
                verdict = trial.grade(assessment=assessment)

                # Then only independently checked results count.
                self.assertEqual(("unverified", None, True, False, False),
                                 (verdict.status, verdict.score, verdict.accepted, verdict.verified, verdict.eligible))
                self.assertEqual((0, checked, 3, critical),
                                 (verdict.passed, verdict.checked, len(verdict.checks), verdict.critical))

    def test_critical_failure_blocks_even_an_accepted_high_score(self):
        # Given one failed critical check out of ten.
        trial = self.trial
        criteria = (Criterion("critical", True), *(Criterion(f"check-{n}") for n in range(9)))
        checks = tuple((criterion.id, not criterion.critical) for criterion in criteria)

        # When grading.
        verdict = trial.grade(criteria=criteria, assessment=replace(trial.assessment, checks=checks))

        # Then the score and human decision are preserved and recommendation is barred.
        self.assertEqual((Decimal("90"), 1, "fail", True, True, False),
                         (verdict.score, verdict.critical, verdict.status,
                          verdict.accepted, verdict.verified, verdict.eligible))

    def test_decisions_require_evidence_for_the_actual_answer_and_the_same_point(self):
        trial = self.trial
        for label, receipts in (
            ("missing", trial.receipts[:-1]),
            ("runner claim", (*trial.receipts[:-1], replace(trial.receipts[-1], source="runner"))),
            ("different answer", (*trial.receipts[:-1], replace(trial.receipts[-1], target="b" * 64))),
            ("different point", (*trial.receipts[:-1], replace(trial.receipts[-1], point="other-point"))),
        ):
            with self.subTest(label=label):
                # Given a claimed decision with no matching human evidence.
                # When grading.
                verdict = trial.grade(receipts=receipts)

                # Then the observed run cannot be compared on the basis of its claimed answer.
                self.assertEqual((None, "unverified", False), (verdict.decisions, verdict.status, verdict.eligible))

    def test_decision_match_uses_canonical_answers_independent_of_order_and_receipt(self):
        # Given one equivalent choice and a second convergent choice in a different order.
        trial = self.trial
        second = Decision("cancel-policy", "b" * 64, "second-ref")
        receipt = Receipt(trial.binding, second.reference, "decision", second.answer, "human", True, second.point)

        # When comparing ordered and reversed imports.
        ordered = trial.grade(decision_points=(trial.decision.point, second.point),
                              decisions=(trial.decision, second), receipts=(*trial.receipts, receipt))
        reversed_input = trial.grade(decision_points=(second.point, trial.decision.point),
                                     decisions=(second, trial.decision), receipts=(receipt, *trial.receipts))

        # Then the comparable answers are canonical and retain the actual selected values.
        self.assertEqual(((second.point, second.answer), (trial.decision.point, trial.decision.answer)),
                         ordered.decisions)
        self.assertEqual(ordered.decisions, reversed_input.decisions)

    def test_partial_usage_keeps_available_values_without_inventing_totals(self):
        trial = self.trial
        for label, state, parts, expected_status in (
            ("active", "active", trial.parts[:1], "unverified"),
            ("interrupted", "interrupted", (replace(trial.parts[0], complete=False),), "interrupted"),
            ("error", "error", (), "error"),
        ):
            with self.subTest(label=label):
                # Given a run whose observations stop before all attempts are reconciled.
                # When grading.
                verdict = trial.grade(state=state, usage=replace(trial.usage, segments=parts))

                # Then partial counts stay visible and no complete usage or grade is invented.
                self.assertEqual((expected_status, None, False), (verdict.status, verdict.score, verdict.eligible))
                self.assertEqual(parts, verdict.usage.segments)
                self.assertEqual(len(parts), verdict.totals.observed)
                self.assertEqual((None, None, None, ()),
                                 (verdict.totals.usd, verdict.totals.basis, verdict.totals.participant_seconds,
                                  verdict.totals.tokens))

    def test_unpriced_or_incompatibly_priced_segments_preserve_other_totals(self):
        trial = self.trial
        for change in (
            {"usd": None, "basis": None},
            {"basis": replace(trial.basis, kind="reported")},
            {"basis": replace(trial.basis, date=date(2026, 12, 14))},
        ):
            with self.subTest(change=change):
                # Given finalized usage with a price gap or different price basis.
                parts = (*trial.parts[:2], replace(trial.parts[2], **change))

                # When grading.
                verdict = trial.grade(usage=replace(trial.usage, segments=parts))

                # Then only the reconciled full price is unavailable.
                self.assertIsNone(verdict.totals.usd)
                self.assertEqual(Decimal("43"), verdict.totals.participant_seconds)
                self.assertEqual((("input", 32),), verdict.totals.tokens)
                self.assertTrue(verdict.eligible)

    def test_explicit_zero_price_and_other_precise_amounts_are_preserved(self):
        # Given fully priced segments, including a zero, under a narrow ambient Decimal context.
        trial = self.trial
        parts = (replace(trial.parts[0], usd=Decimal("1.0000000000000000000000000001")),
                 replace(trial.parts[1], usd=Decimal("0")),
                 replace(trial.parts[2], usd=Decimal("2.0000000000000000000000000001")))

        # When grading with all amounts and then with all-zero amounts.
        with localcontext(prec=4):
            verdict = trial.grade(usage=replace(trial.usage, segments=parts))
            zeroes = tuple(replace(part, usd=Decimal(0)) for part in parts)
            zero = trial.grade(usage=replace(trial.usage, segments=zeroes))

        # Then currency precision is preserved and zero stays distinct from a missing price.
        self.assertEqual(Decimal("3.0000000000000000000000000002"), verdict.totals.usd)
        self.assertEqual(Decimal(0), zero.totals.usd)

    def test_verified_defaults_require_observed_effort_and_requested_models(self):
        trial = self.trial
        for observed in (None, replace(trial.worker, effort="default"), replace(trial.worker, model="other"),
                         replace(trial.worker, role="other")):
            with self.subTest(observed=observed):
                # Given full usage but unknown or discrepant effective settings.
                parts = (*trial.parts[:2], replace(trial.parts[2], observed=observed))

                # When grading.
                verdict = trial.grade(usage=replace(trial.usage, segments=parts))

                # Then no team recommendation is attributed to the requested settings.
                self.assertFalse(verdict.team_verified)
                self.assertFalse(verdict.eligible)
                self.assertEqual("unverified", verdict.status)
                self.assertIsNotNone(verdict.totals.usd)

    def test_wrong_binding_in_any_artifact_rejects_the_import(self):
        trial = self.trial
        for key in ("run", "task", "base", "head", "configuration", "client", "rubric"):
            with self.subTest(binding_field=key):
                # Given one stale or cross-run field in each kind of evidence.
                binding = replace(trial.binding, **{key: "wrong/task" if key == "task" else "wrong"})
                artifacts = (
                    {"receipts": (*trial.receipts[:-1], replace(trial.receipts[-1], binding=binding))},
                    {"assessment": replace(trial.assessment, binding=binding)},
                    {"usage": replace(trial.usage, binding=binding)},
                )

                # When importing any of those artifacts.
                # Then each is rejected as scoped to different evidence.
                for changes in artifacts:
                    self.assertIsInstance(trial.grade(**changes), Rejected)

    def test_invalid_or_duplicate_records_return_one_rejection(self):
        trial = self.trial
        cases = {
            "empty rubric": {"criteria": ()},
            "duplicate criterion": {"criteria": (*trial.criteria, trial.criteria[0])},
            "duplicate assessment": {"assessment": replace(trial.assessment, checks=(("fifo", True),) * 2)},
            "unknown criterion": {"assessment": replace(trial.assessment, checks=(("unknown", True),))},
            "invalid grade": {"assessment": replace(trial.assessment, checks=(("fifo", 1),))},
            "duplicate segment": {"segments": (*trial.segments, replace(trial.segments[0], attempt="attempt-3"))},
            "duplicate usage": {"usage": replace(trial.usage, segments=(*trial.parts, trial.parts[0]))},
            "foreign segment": {"usage": replace(trial.usage, segments=(replace(trial.parts[0], segment="foreign"),))},
            "duplicate receipt": {"receipts": (*trial.receipts, trial.receipts[0])},
            "duplicate event": {"gates": (*trial.gates, trial.gates[0])},
            "reused assessment receipt": {"assessment": replace(trial.assessment, id=trial.gates[0].reference)},
            "duplicate acceptance": {"gates": (*trial.gates, replace(trial.gates[-1], reference="different"))},
            "duplicate decision point": {"decision_points": (trial.decision.point,) * 2},
            "private answer": {"decisions": (replace(trial.decision, answer="raw free text"),)},
            "invalid request": {"team": (replace(trial.coordinator, role="/root/private"),)},
            "mutable input": {"segments": list(trial.segments)},
        }
        for label, changes in cases.items():
            with self.subTest(label=label):
                # Given invalid evidence or a duplicate count.
                # When grading, the single outcome is a rejection.
                self.assertIsInstance(trial.grade(**changes), Rejected)

    def test_malformed_usage_is_rejected(self):
        trial = self.trial
        for changes in (
            {"usd": Decimal("NaN")}, {"usd": Decimal("-0.01")}, {"usd": 0.1},
            {"basis": None}, {"basis": replace(trial.basis, kind="unknown")}, {"usd": None},
            {"participant_seconds": Decimal("Infinity")}, {"tokens": (("input", -1),)},
            {"tokens": (("input", True),)}, {"tokens": (("input", 1), ("input", 2))},
            {"phase": "/tmp/private"}, {"actor": None}, {"complete": 1},
        ):
            with self.subTest(changes=changes):
                # Given one malformed usage record.
                usage = replace(trial.usage, segments=(replace(trial.parts[0], **changes),))

                # When grading, the single outcome is a rejection.
                self.assertIsInstance(trial.grade(usage=usage), Rejected)
