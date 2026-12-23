from dataclasses import FrozenInstanceError, replace
from decimal import Decimal
import unittest

from domain.measurements import Delta, Observation, Rejected, Snapshot, eligible, update
from domain.metric_fields import freeze_metrics, thaw_metrics


def observation(uid="run-a", *, second=1, variant="A", order=0, model="model-a", effort="medium", **changes):
    defaults = {
        "at": f"2026-12-23T12:00:{second:02}Z",
        "kind": "decision",
        "task": "deliver-task/review-recovery",
        "condition": "skill",
        "revision": "a" * 40,
        "match": "b" * 64,
        "team": (("coordinator", model, effort),),
        "client": "codex-cli-0.177.4",
        "provider": "openai",
        "status": "pass",
        "usd": Decimal("2.00"),
        "basis": "estimated:2026-12-23",
        "score": Decimal(90),
        "accepted": None,
        "critical": 0,
        "verified": True,
    }
    return Observation(uid=uid, variant=variant, order=order, **(defaults | changes))


def workflow(**changes):
    defaults = {
        "kind": "workflow",
        "task": "deliver-task/shuttle",
        "accepted": True,
        "usd": None,
        "basis": None,
        "details": freeze_metrics({
            "decisions_hash": "d" * 64,
            "observed_model": "model-a",
            "observed_effort": "medium",
        }),
    }
    return observation(**(defaults | changes))


def by_uid(snapshot):
    return {row.observation.uid: row for row in snapshot.rows}


class MeasurementTests(unittest.TestCase):
    def test_selective_refresh_updates_both_deltas_and_keeps_unrelated_rows(self):
        # given: a prior edition and two unrelated comparison conditions
        prior_a = observation("old-a", usd=Decimal("3"), score=Decimal(85))
        prior_c = observation("old-c", variant="C", order=2, model="model-c",
                              usd=Decimal("1.50"), score=Decimal(95), revision="c" * 40)
        unrelated = observation("unrelated", condition="plain", usd=None)
        before = update(Snapshot(), [prior_c, unrelated, prior_a])
        current = observation("new-c", second=3, variant="C", order=2, model="model-c")

        # when: a filtered run refreshes C only
        refreshed = update(before, [current])

        # then: all four signed differences use the authoritative baselines
        rows = by_uid(refreshed)
        self.assertEqual(rows["new-c"].previous_team, Delta("old-a", Decimal("-1"), Decimal(5)))
        self.assertEqual(rows["new-c"].previous_run, Delta("old-c", Decimal("0.50"), Decimal(-5)))
        self.assertIs(rows["unrelated"].observation, by_uid(before)["unrelated"].observation)
        self.assertEqual(set(by_uid(before)), {"old-a", "old-c", "unrelated"})
        with self.assertRaises(FrozenInstanceError):
            before.rows = ()

    def test_team_order_skips_incompatible_intervening_rows_and_refreshes_dependents(self):
        # given: run A completed last; B is in another rubric
        a = observation("run-a", second=9, score=Decimal(82))
        b = observation("run-b", second=1, variant="B", order=1, model="model-b", match="c" * 64)
        c = observation("run-c", second=3, variant="C", order=2, model="model-c")
        before = update(Snapshot(), [c, b, a])

        # when: the earlier team alone is refreshed
        newest_a = replace(a, at="2026-12-23T12:00:10+00:00", uid="new-a", score=Decimal(88))
        after = update(before, [newest_a])

        # then: C compares with the matching earlier team in each edition
        self.assertEqual([row.observation.variant for row in before.rows], ["A", "B", "C"])
        self.assertEqual(by_uid(before)["run-c"].previous_team, Delta("run-a", Decimal(0), Decimal(8)))
        self.assertEqual(by_uid(after)["run-c"].previous_team, Delta("new-a", Decimal(0), Decimal(2)))
        self.assertIsNone(by_uid(after)["run-c"].previous_run)
        self.assertEqual(by_uid(after)["new-a"].observation.at, "2026-12-23T12:00:10.000000Z")

    def test_price_gaps_do_not_switch_to_another_baseline(self):
        # given: the nearest earlier team has no price or incompatible pricing
        a = observation("a", usd=Decimal(1))
        c = observation("c", variant="C", order=2, model="model-c")
        for terms in ({"usd": None}, {"basis": "estimated:2026-12-22"},
                      {"details": freeze_metrics({"price_kind": "reported"})}):
            with self.subTest(terms=terms):
                b = observation("b", variant="B", order=1, model="model-b", score=Decimal(92), **terms)
                priced = replace(c, details=freeze_metrics({"price_kind": "estimated"}))

                # when: refresh A, B and C together
                snapshot = update(Snapshot(), [priced, b, a])

                # then: keep B as source for the comparable score points
                self.assertEqual(by_uid(snapshot)["c"].previous_team, Delta("b", None, Decimal(-2)))

    def test_ambiguous_declared_order_rejects_both_comparable_variants(self):
        # given: two alternatives declare the same position in one comparison
        a = observation()
        b = observation("b", variant="B", order=0, model="model-b")

        # when / then: the selection cannot establish a previous team
        self.assertIsInstance(update(Snapshot(), [b, a]), Rejected)

    def test_prior_repeat_skips_an_incompatible_edition(self):
        # given: pre-update row has another rubric, and two earlier editions match
        oldest = update(Snapshot(), [observation("oldest", score=Decimal(75))])
        comparable = update(oldest, [observation("comparable", second=2, score=Decimal(80))])
        before = update(comparable, [observation("incompatible", second=3, match="c" * 64)])

        # when: a selection is run with the original rubric
        after = update(before, [observation("new", second=4)], history=(comparable, oldest))

        # then: use the latest comparable prior edition, and retain the baseline on replay
        self.assertEqual(by_uid(after)["new"].previous_run, Delta("comparable", Decimal(0), Decimal(10)))
        self.assertEqual(after, update(after, [observation("new", second=4)]))

    def test_other_client_revision_or_workflow_decisions_are_not_cross_team_baselines(self):
        # given: variants differ in evidence matching, client or measured revision
        a = observation()
        for changes in ({"match": "c" * 64}, {"client": "codex-cli-0.178.0"}, {"revision": "c" * 40}):
            with self.subTest(changes=changes):
                b = observation("run-b", variant="B", order=1, model="model-b", **changes)

                # when: refresh both variants
                snapshot = update(Snapshot(), [a, b])

                # then: B has no comparable team
                self.assertIsNone(by_uid(snapshot)["run-b"].previous_team)

    def test_effective_aliases_and_unresolved_default_effort_are_not_alternatives(self):
        # given: A uses explicit medium effort, B resolves to the same team, and C has no resolved effort
        a = observation()
        b = observation("b", variant="B", order=1, effort="default", details=freeze_metrics({
            "observed_model": "model-a", "observed_effort": "medium",
        }))
        c = observation("c", variant="C", order=2, model="model-c", effort="default")
        d = observation("d", variant="D", order=3, model="model-d")

        # when: compare all four teams
        snapshot = update(Snapshot(), [a, b, c, d])

        # then: B is equivalent to A, C is unresolved, and D can compare with B
        rows = by_uid(snapshot)
        self.assertIsNone(rows["b"].previous_team)
        self.assertIsNone(rows["c"].previous_team)
        self.assertEqual(rows["d"].previous_team.uid, "b")

    def test_interruption_preserves_last_grade_and_known_usage_on_resume(self):
        # given: an interrupted run with known usage follows a previously graded run
        before = update(Snapshot(), [observation()])
        interrupted = observation("interrupted", second=2, status="interrupted", score=None,
                                  verified=False, details=freeze_metrics({"tokens": 7}))
        paused = update(before, [interrupted])

        # when: resumed execution supplies new evidence with its own attempt identity
        resumed = observation("resumed", second=3, details=freeze_metrics({"tokens": 20}))
        after = update(paused, [resumed])

        # then: retain the latest grade separately and keep the interruption evidence
        self.assertEqual(paused.rows, before.rows)
        self.assertEqual(paused.partials, after.partials)
        self.assertEqual(dict(after.partials[0].details)["tokens"], 7)
        self.assertEqual(by_uid(after)["resumed"].previous_run.uid, "run-a")
        self.assertEqual(after, update(after, [interrupted, resumed]))

    def test_workflow_resume_finalizes_existing_segment_and_adds_new_usage_once(self):
        # given: a prior grade and an interrupted candidate with recorded segment usage
        before = update(Snapshot(), [workflow(uid="prior")])
        first = {"id": "1" * 64, "attempt_id": "a" * 64, "complete": False,
                 "tokens": 10, "usage": {"input_tokens": 8}, "usd": "0.02", "participant_seconds": "11"}
        interrupted = workflow(uid="resumed", second=2, status="interrupted", verified=False,
                               accepted=None, score=None, usd=None, details=freeze_metrics({
                                   "attempts": 1, "segments": [first], "observed_segments": 1,
                                   "expected_segments": 1, "finalized_segments": 0, "priced_segments": 1,
                                   "elapsed_seconds": "20", "decisions_hash": None,
                               }))
        paused = update(before, [interrupted])
        second = {"id": "2" * 64, "attempt_id": "b" * 64, "complete": True,
                  "tokens": 5, "usage": {"input_tokens": 3}, "participant_seconds": "9"}
        details = {
            "tokens": 15, "usage": {"input_tokens": 11}, "attempts": 2,
            "segments": [dict(first, complete=True), second], "observed_segments": 2,
            "expected_segments": 2, "finalized_segments": 2, "priced_segments": 1,
            "elapsed_seconds": "45", "participant_seconds": "20", "decisions_hash": "d" * 64,
            "observed_model": "model-a", "observed_effort": "medium",
        }

        # when: execution finalizes and independent grading arrives for the same UID
        resumed = replace(interrupted, status="unverified", details=freeze_metrics(details))
        pending_grade = update(paused, [resumed])
        self.assertIsInstance(pending_grade, Snapshot)
        graded = replace(resumed, status="pass", verified=True, accepted=True, score=Decimal(90))
        after = update(pending_grade, [graded])

        # then: publish the grade and keep each segment's usage exactly once on replay
        self.assertEqual(pending_grade.rows, before.rows)
        self.assertEqual(after.partials, ())
        published = dict(by_uid(after)["resumed"].observation.details)
        self.assertEqual(published["elapsed_seconds"], "45")
        self.assertEqual(published["participant_seconds"], "20")
        self.assertEqual(by_uid(after)["resumed"].observation.details, graded.details)
        self.assertEqual(after, update(after, [interrupted, resumed, graded]))
        rewritten = details | {"segments": [dict(first, complete=True, tokens=11), second], "tokens": 16}
        duplicated = details | {"segments": [dict(first, complete=True), second, second], "tokens": 20}
        unbacked_elapsed = details | {
            "segments": [dict(first, complete=True)], "observed_segments": 1,
            "expected_segments": 1, "finalized_segments": 1, "tokens": 10, "participant_seconds": "11",
            "usage": {"input_tokens": 8}, "attempts": 1,
        }
        malformed_counts = [details | changes for changes in (
            {"observed_segments": 88}, {"finalized_segments": 99}, {"priced_segments": 2},
            {"expected_segments": 1},
        )]
        stale_totals = [details | changes for changes in (
            {"attempts": 1}, {"tokens": 10}, {"tokens": 20}, {"participant_seconds": "11"},
            {"usage": {"input_tokens": 8}},
        )]
        for invalid in (rewritten, duplicated, unbacked_elapsed,
                        details | {"elapsed_seconds": "19"}, *malformed_counts, *stale_totals):
            with self.subTest(invalid=invalid):
                self.assertIsInstance(update(paused, [replace(resumed, details=freeze_metrics(invalid))]), Rejected)

    def test_distinct_segments_of_one_attempt_do_not_increase_attempt_count(self):
        # given: two measured segments originated from the same attempt
        segments = [{"id": segment_id * 64, "attempt_id": "a" * 64, "complete": True}
                    for segment_id in ("1", "2")]
        details = {"segments": segments, "expected_segments": 2, "attempts": 1}
        candidate = workflow(status="interrupted", verified=False, accepted=None, score=None, usd=None)

        # when: import one attempt, or incorrectly count each segment as a separate attempt
        valid = replace(candidate, details=freeze_metrics(details))
        counted_twice = replace(candidate, details=freeze_metrics(details | {"attempts": 2}))
        snapshot = update(Snapshot(), [valid])
        invalid = update(Snapshot(), [counted_twice])

        # then: publish the one evidenced attempt and reject the overcount
        self.assertEqual(len(snapshot.partials), 1)
        self.assertIsInstance(invalid, Rejected)

    def test_published_cost_must_match_a_fully_priced_inventory(self):
        # given: every segment has a price on the same basis
        segments = [{"id": segment_id * 64, "complete": True, "usd": cost,
                     "price_basis": "tariff", "price_kind": "estimated", "price_date": "2026-12-23"}
                    for segment_id, cost in (("1", "0.02"), ("2", "0.03"))]
        details = {"segments": segments, "expected_segments": 2}
        candidate = workflow(status="interrupted", verified=False, accepted=None, score=None,
                             usd=Decimal("0.05"), basis="estimated:tariff", details=freeze_metrics(details))

        # when: import the true cost and try the stale cost of the first segment alone
        snapshot = update(Snapshot(), [candidate])
        invalid = update(Snapshot(), [replace(candidate, usd=Decimal("0.02"))])

        # then: keep the complete sum and reject the stale price
        self.assertEqual(snapshot.partials[0].usd, Decimal("0.05"))
        self.assertIsInstance(invalid, Rejected)

    def test_attempts_can_include_unmeasured_segments_in_the_workflow(self):
        # given: usage for one segment and a separate count of two attempts
        segment = {"id": "1" * 64, "attempt_id": "a" * 64, "complete": True, "tokens": 10}
        details = {"segments": [segment], "expected_segments": 3, "observed_segments": 1,
                   "attempts": 2}
        partial = workflow(status="interrupted", verified=False, accepted=None, score=None, usd=None,
                           details=freeze_metrics(details))

        # when: import the partial evidence
        snapshot = update(Snapshot(), [partial])

        # then: preserve the runner's attempt count separately from segment token evidence
        self.assertEqual(len(snapshot.partials), 1)
        self.assertEqual(snapshot.partials[0].details, partial.details)

    def test_resume_uses_runner_segment_counts_when_retry_usage_is_missing(self):
        # given: one recorded attempt and its measured segment
        first = {"id": "1" * 64, "attempt_id": "a" * 64, "complete": True}
        second = {"id": "2" * 64, "attempt_id": "b" * 64, "complete": True}
        details = {"segments": [first], "expected_segments": 1, "observed_segments": 1,
                   "attempts": 1}
        interrupted = workflow(status="interrupted", verified=False, accepted=None, score=None, usd=None,
                               details=freeze_metrics(details))
        paused = update(Snapshot(), [interrupted])

        for segments, expected in (([first, second], 3), ([first], 2)):
            with self.subTest(segments=segments, expected=expected):
                # when: the same run reports another attempt with an incomplete usage inventory
                resumed_details = {"segments": segments, "expected_segments": expected,
                                   "observed_segments": len(segments), "attempts": 2}
                resumed = replace(interrupted, details=freeze_metrics(resumed_details))
                after = update(paused, [resumed])

                # then: publish the timeline counts and replay the evidence once
                self.assertIsInstance(after, Snapshot)
                self.assertEqual(after.partials[0].details, resumed.details)
                self.assertEqual(after, update(after, [interrupted, resumed]))

    def test_new_usage_can_reveal_an_already_counted_attempt(self):
        # given: both attempts are known from the timeline and only one has usage
        first = {"id": "1" * 64, "attempt_id": "a" * 64, "complete": True}
        second = {"id": "2" * 64, "attempt_id": "b" * 64, "complete": True}
        details = {"segments": [first], "expected_segments": 2, "observed_segments": 1, "attempts": 2}
        interrupted = workflow(status="interrupted", verified=False, accepted=None, score=None, usd=None,
                               details=freeze_metrics(details))
        paused = update(Snapshot(), [interrupted])

        # when: usage arrives for the second attempt
        refreshed_details = details | {"segments": [first, second], "observed_segments": 2}
        refreshed = replace(interrupted, details=freeze_metrics(refreshed_details))
        snapshot = update(paused, [refreshed])

        # then: publish both measured segments and retain the original attempt count
        self.assertIsInstance(snapshot, Snapshot)
        self.assertEqual(snapshot.partials[0].details, refreshed.details)

    def test_attempt_growth_cannot_exceed_additional_runner_segments(self):
        # given: one recorded attempt spans three segments and usage for one is available
        segment = {"id": "1" * 64, "attempt_id": "a" * 64, "complete": True}
        details = {"segments": [segment], "expected_segments": 3, "attempts": 1}
        interrupted = workflow(status="interrupted", verified=False, accepted=None, score=None, usd=None,
                               details=freeze_metrics(details))
        paused = update(Snapshot(), [interrupted])

        # when: one additional segment is reported but the run claims two additional attempts
        inflated = replace(interrupted, details=freeze_metrics(details | {"attempts": 3, "expected_segments": 4}))
        standalone = update(Snapshot(), [inflated])
        refresh = update(paused, [inflated])

        # then: the incoming count is possible on its own but conflicts with retained facts
        self.assertIsInstance(standalone, Snapshot)
        self.assertIsInstance(refresh, Rejected)

    def test_resume_uses_new_segment_attempt_ids_for_scoped_actor_counts(self):
        # given: one recorded attempt for the coordinator and no actor-level timeline count
        first = {"id": "1" * 64, "attempt_id": "a" * 64, "complete": True}
        retry = {"id": "2" * 64, "attempt_id": "b" * 64, "complete": True}
        agent = {"role": "coordinator", "attempts": 1, "segments": [first]}
        interrupted = workflow(status="interrupted", verified=False, accepted=None, score=None, usd=None,
                               details=freeze_metrics({"agents": [agent]}))
        paused = update(Snapshot(), [interrupted])

        # when: a second attempt appears in the coordinator's usage
        resumed_agent = agent | {"attempts": 2, "segments": [first, retry]}
        resumed = replace(interrupted, details=freeze_metrics({"agents": [resumed_agent]}))
        after = update(paused, [resumed])

        # then: retain the new attempt at actor scope without permitting an unsupported third attempt
        self.assertIsInstance(after, Snapshot)
        self.assertEqual(after.partials[0].details, resumed.details)
        inflated = replace(resumed, details=freeze_metrics({"agents": [resumed_agent | {"attempts": 3}]}))
        self.assertIsInstance(update(paused, [inflated]), Rejected)

    def test_expected_segments_bounds_counts_without_observed_inventory(self):
        # given: the observed count is unavailable and zero segments are expected
        partial = workflow(status="interrupted", verified=False, accepted=None, score=None)

        # when / then: none of the segment-dependent counts can exceed the expected count
        for counts in ({"finalized_segments": 7}, {"priced_segments": 4}, {"attempts": 1}):
            with self.subTest(counts=counts):
                impossible = replace(partial, details=freeze_metrics({"expected_segments": 0} | counts))
                self.assertIsInstance(update(Snapshot(), [impossible]), Rejected)

    def test_resume_keeps_existing_segment_evidence_when_aggregate_coverage_drops(self):
        # given: one priced and timed segment with known token categories
        pricing = {"price_basis": "tariff", "price_kind": "estimated", "price_date": "2026-12-23"}
        first = {"id": "1" * 64, "attempt_id": "a" * 64, "complete": True, "usd": "0.02",
                 "participant_seconds": "4", "usage": {"input_tokens": 5, "output_tokens": 2}} | pricing
        second = {"id": "2" * 64, "attempt_id": "b" * 64, "complete": True,
                  "usage": {"output_tokens": 1}}
        old_details = {"expected_segments": 1, "observed_segments": 1, "finalized_segments": 1,
                       "attempts": 1, "priced_segments": 1, "segments": [first], "elapsed_seconds": "5",
                       "participant_seconds": "4", "usage": first["usage"], "usd": "0.02"} | pricing
        old = workflow(status="interrupted", verified=False, accepted=None, score=None,
                       usd=Decimal("0.02"), basis="estimated:tariff", details=freeze_metrics(old_details))
        paused = update(Snapshot(), [old])

        # when: a retry adds an unpriced and untimed segment with missing input usage
        details = {"expected_segments": 2, "observed_segments": 2, "finalized_segments": 2,
                   "attempts": 2, "priced_segments": 1, "segments": [first, second],
                   "elapsed_seconds": "10", "usage": {"output_tokens": 3}}
        resumed = replace(old, status="unverified", usd=None, basis=None, details=freeze_metrics(details))
        snapshot = update(paused, [resumed])

        # then: publish the evidence that covers the enlarged run and retain earlier segment details
        self.assertIsInstance(snapshot, Snapshot)
        self.assertIsNone(snapshot.partials[0].usd)
        self.assertIsNone(snapshot.partials[0].basis)
        self.assertEqual(snapshot.partials[0].details, resumed.details)
        self.assertEqual(snapshot, update(snapshot, [old, resumed]))

        # when / then: the dropped aggregate cannot conceal a rewritten prior segment price
        rewritten = details | {"segments": [first | {"usd": "0.03"}, second]}
        conflicted = replace(resumed, details=freeze_metrics(rewritten))
        self.assertIsInstance(update(paused, [conflicted]), Rejected)

        # when / then: a missing aggregate is unjustified if the appended segment is fully priced
        fully_priced = details | {"segments": [first, second | pricing | {"usd": "0.01"}], "priced_segments": 2}
        hidden_price = replace(resumed, details=freeze_metrics(fully_priced))
        self.assertIsInstance(update(paused, [hidden_price]), Rejected)

    def test_resume_can_increase_elapsed_time_when_new_segment_has_no_usage(self):
        # given: one measured segment at interruption and elapsed time from the runner
        segment = {"id": "1" * 64, "attempt_id": "a" * 64}
        details = {"expected_segments": 1, "observed_segments": 1, "segments": [segment],
                   "attempts": 1, "elapsed_seconds": "5"}
        old = workflow(status="interrupted", verified=False, accepted=None, score=None, usd=None,
                       details=freeze_metrics(details))
        paused = update(Snapshot(), [old])

        # when: the timeline adds a retry whose participant usage is missing
        resumed = replace(old, details=freeze_metrics(details | {
            "expected_segments": 2, "attempts": 2, "elapsed_seconds": "10",
        }))
        snapshot = update(paused, [resumed])

        # then: the elapsed time increases without adding estimated participant time
        self.assertIsInstance(snapshot, Snapshot)
        self.assertEqual(snapshot.partials[0].details, resumed.details)

    def test_resume_can_record_retry_and_failure_counters_supported_by_segments(self):
        # given: a runner records a failed attempt with separate retry and failure counters
        first = {"id": "1" * 64, "attempt_id": "a" * 64, "retries": 0, "failures": 1}
        second = {"id": "2" * 64, "attempt_id": "b" * 64, "retries": 1, "failures": 1}
        details = {"expected_segments": 1, "attempts": 1, "retries": 0, "failures": 1, "segments": [first]}
        old = workflow(status="interrupted", verified=False, accepted=None, score=None, usd=None,
                       details=freeze_metrics(details))
        paused = update(Snapshot(), [old])

        # when: another failed attempt is recorded with its timeline segment
        newer = {"expected_segments": 2, "attempts": 2, "retries": 1, "failures": 2, "segments": [first, second]}
        resumed = replace(old, details=freeze_metrics(newer))
        inflated = replace(old, details=freeze_metrics(newer | {"retries": 10000, "failures": 10001}))

        # then: publish the expanded counters that agree with the recorded retry and failures
        accepted = update(paused, [resumed])
        self.assertIsInstance(accepted, Snapshot)
        self.assertEqual(accepted.partials[0].details, resumed.details)
        self.assertIsInstance(update(paused, [inflated]), Rejected)

    def test_nonempty_timeline_requires_at_least_one_attempt_when_counted(self):
        # given: a runner segment exists without measured usage
        details = {"expected_segments": 1, "observed_segments": 0, "attempts": 0}
        candidate = workflow(status="interrupted", verified=False, accepted=None, score=None, usd=None,
                             details=freeze_metrics(details))

        # when / then: reject an explicitly contradictory zero count
        self.assertIsInstance(update(Snapshot(), [candidate]), Rejected)

    def test_actor_totals_require_complete_finalized_actor_coverage(self):
        # given: one finalized actor segment used five tokens
        segment = {"id": "1" * 64, "complete": True, "usage": {"input_tokens": 5}}
        agent = {"agent_id": "a" * 64, "role": "coordinator", "segments": [segment],
                 "observed_segments": 1, "usage": {"input_tokens": 5}}
        candidate = workflow(status="interrupted", verified=False, accepted=None, score=None)

        # when / then: only matching totals with complete actor coverage are publishable
        for expected, amount, outcome in ((1, 5, Snapshot), (1, 10, Rejected), (2, 5, Rejected)):
            with self.subTest(expected=expected, amount=amount):
                scoped = agent | {"expected_segments": expected, "usage": {"input_tokens": amount}}
                observed = replace(candidate, details=freeze_metrics({"agents": [scoped]}))
                self.assertIsInstance(update(Snapshot(), [observed]), outcome)

    def test_partial_run_aggregate_cannot_be_below_known_subtotal(self):
        # given: a run has one measured segment and another segment with unavailable usage
        segment = {"id": "1" * 64, "usage": {"input_tokens": 5}}
        details = {"segments": [segment], "observed_segments": 1, "expected_segments": 2,
                   "usage": {"input_tokens": 4}}
        candidate = workflow(status="interrupted", verified=False, accepted=None, score=None, usd=None,
                             details=freeze_metrics(details))

        # when / then: even incomplete usage can disprove a smaller total at the same scope
        self.assertIsInstance(update(Snapshot(), [candidate]), Rejected)

    def test_usage_segment_cannot_be_counted_in_two_actor_inventories(self):
        # given: the same measured segment appears under two different actors
        segment = {"id": "1" * 64, "complete": True}
        agents = [{"agent_id": digest * 64, "role": role, "segments": [segment]}
                  for digest, role in (("a", "coordinator"), ("b", "worker"))]
        candidate = workflow(status="interrupted", verified=False, accepted=None, score=None, usd=None,
                             details=freeze_metrics({"agents": agents, "segments": [segment]}))

        # when / then: reject sibling duplication and allow the run inventory to include its actor's segment
        self.assertIsInstance(update(Snapshot(), [candidate]), Rejected)
        single_actor = replace(candidate, details=freeze_metrics({"agents": agents[:1], "segments": [segment]}))
        self.assertIsInstance(update(Snapshot(), [single_actor]), Snapshot)

    def test_resumed_run_cannot_publish_the_measured_subset_as_its_total(self):
        # given: one priced and timed segment accounts for the complete interrupted scope
        price = {"usd": "0.02", "price_basis": "tariff", "price_kind": "estimated", "price_date": "2026-12-23"}
        first = {"id": "1" * 64, "complete": True, "participant_seconds": "4", "tokens": 5} | price
        second = first | {"id": "2" * 64}
        old_details = {"expected_segments": 1, "segments": [first], "participant_seconds": "4", "tokens": 5}
        old = workflow(status="interrupted", verified=False, accepted=None, score=None,
                       usd=Decimal("0.02"), basis="estimated:tariff", details=freeze_metrics(old_details))
        paused = update(Snapshot(), [old])

        # when: expected scope grows beyond usage coverage, preserving or summing only the known parts
        for parts, usd, seconds, tokens in (([first], "0.02", "4", 5), ([first, second], "0.04", "8", 10)):
            with self.subTest(observed=len(parts)):
                details = {"expected_segments": 3, "segments": parts}
                pending = replace(old, usd=None, basis=None, details=freeze_metrics(details))
                unsupported_totals = (
                    replace(pending, usd=Decimal(usd), basis=old.basis),
                    replace(pending, details=freeze_metrics(details | {"participant_seconds": seconds})),
                    replace(pending, details=freeze_metrics(details | {"tokens": tokens})),
                )

                # then: publish the segment evidence, and reject each unsupported whole-run total
                self.assertIsInstance(update(paused, [pending]), Snapshot)
                for unsupported in unsupported_totals:
                    self.assertIsInstance(update(paused, [unsupported]), Rejected)

    def test_actor_projection_must_agree_with_the_complete_run_inventory(self):
        # given: the same actor segment is recorded in both scopes
        owner = "a" * 64
        segment = {"id": "1" * 64, "agent_id": owner, "complete": True, "usage": {"input_tokens": 5}}
        agent = {"agent_id": owner, "role": "coordinator", "expected_segments": 1, "segments": [segment]}
        details = {"expected_segments": 1, "segments": [segment], "agents": [agent]}
        candidate = workflow(status="interrupted", verified=False, accepted=None, score=None, usd=None,
                             details=freeze_metrics(details))

        # when / then: accept an identical projection and reject differences in usage, owner or membership
        self.assertIsInstance(update(Snapshot(), [candidate]), Snapshot)
        for actor in (
            agent | {"segments": [segment | {"usage": {"input_tokens": 99}}]},
            agent | {"agent_id": "b" * 64},
            agent | {"segments": [segment | {"id": "2" * 64}]},
        ):
            with self.subTest(actor=actor):
                invalid = replace(candidate, details=freeze_metrics(details | {"agents": [actor]}))
                self.assertIsInstance(update(Snapshot(), [invalid]), Rejected)

    def test_grade_coverage_counts_must_be_consistent(self):
        # given: the grade claims ten passes from one checked criterion of two
        details = {"coverage": {"passed": 10, "checked": 1, "total": 2}}
        candidate = workflow(status="unverified", verified=False, accepted=None, score=None, usd=None,
                             details=freeze_metrics(details))

        # when / then: validation rejects the coverage before publication
        self.assertIsInstance(update(Snapshot(), [candidate]), Rejected)

    def test_segment_membership_does_not_establish_finalized_aggregate_usage(self):
        # given: both segments have usage, but only one has finalized
        pricing = {"price_basis": "tariff", "price_kind": "estimated", "price_date": "2026-12-23"}
        first = {"id": "1" * 64, "complete": True, "usage": {"input_tokens": 4},
                 "participant_seconds": "4", "usd": "0.02"} | pricing
        second = first | {"id": "2" * 64, "complete": False, "usage": {"input_tokens": 2}}
        details = {"expected_segments": 2, "observed_segments": 2, "finalized_segments": 1,
                   "priced_segments": 2, "segments": [first, second]}
        candidate = workflow(status="interrupted", verified=False, accepted=None, score=None, usd=None,
                             details=freeze_metrics(details))

        # when / then: retain the segment observations, but withhold unsupported exact aggregates
        self.assertIsInstance(update(Snapshot(), [candidate]), Snapshot)
        for total in ({"usage": {"input_tokens": 6}}, {"participant_seconds": "8"}, {"usd": "0.04"}):
            with self.subTest(total=total):
                unsupported = replace(candidate, details=freeze_metrics(details | total))
                self.assertIsInstance(update(Snapshot(), [unsupported]), Rejected)

    def test_complementary_actor_segment_is_used_to_validate_run_total(self):
        # given: the run has usage for A and the actor's copy supplies the missing usage for B
        first = {"id": "1" * 64, "complete": True, "usage": {"input_tokens": 4}}
        second = {"id": "2" * 64, "complete": True, "agent_id": "a" * 64}
        agent = {"agent_id": "a" * 64, "role": "coordinator",
                 "segments": [second | {"usage": {"input_tokens": 7}}]}
        details = {"expected_segments": 2, "segments": [first, second], "agents": [agent],
                   "usage": {"input_tokens": 5}}
        candidate = workflow(status="interrupted", verified=False, accepted=None, score=None, usd=None,
                             details=freeze_metrics(details))

        # when / then: reject the smaller run total and retain both projections for a matching total
        self.assertIsInstance(update(Snapshot(), [candidate]), Rejected)
        matching = replace(candidate, details=freeze_metrics(details | {"usage": {"input_tokens": 11}}))
        snapshot = update(Snapshot(), [matching])
        self.assertIsInstance(snapshot, Snapshot)
        self.assertEqual(snapshot.partials[0].details, matching.details)

    def test_complementary_run_segment_is_used_to_validate_actor_total(self):
        # given: the run supplies usage for A where the actor's copy has membership only
        first = {"id": "1" * 64, "complete": True, "agent_id": "a" * 64}
        second = {"id": "2" * 64, "complete": True, "usage": {"input_tokens": 6}}
        agent = {"agent_id": "a" * 64, "role": "coordinator", "expected_segments": 1,
                 "segments": [first], "usage": {"input_tokens": 7}}
        details = {"expected_segments": 2, "segments": [first | {"usage": {"input_tokens": 4}}, second],
                   "usage": {"input_tokens": 10}, "agents": [agent]}
        candidate = workflow(status="interrupted", verified=False, accepted=None, score=None, usd=None,
                             details=freeze_metrics(details))

        # when / then: reject the inconsistent actor total even though it is within the run total
        self.assertIsInstance(update(Snapshot(), [candidate]), Rejected)
        matching = replace(candidate, details=freeze_metrics(details | {
            "agents": [agent | {"usage": {"input_tokens": 4}}],
        }))
        snapshot = update(Snapshot(), [matching])
        self.assertIsInstance(snapshot, Snapshot)
        self.assertEqual(snapshot.partials[0].details, matching.details)

    def test_historical_totals_keep_their_reported_decision_and_delivery_scopes(self):
        # given: sources predate segment inventories and report totals directly for their measured scopes
        decision = observation(details=freeze_metrics({"tokens": 7, "elapsed_seconds": "4"}))
        java = observation("java", kind="delivery", task="implement-change/java", accepted=False,
                           details=freeze_metrics({"participant_seconds": "11", "price_kind": "reported"}))

        # when: import the original totals and try to treat the same fields as a workflow aggregate
        snapshot = update(Snapshot(), [decision, java])
        unsupported_workflow_total = workflow(usd=decision.usd, details=decision.details)

        # then: the historical outcomes retain both reported totals, while workflow requires segment evidence
        self.assertEqual(by_uid(snapshot)[decision.uid].observation.usd, decision.usd)
        self.assertEqual(by_uid(snapshot)[java.uid].observation.details, java.details)
        self.assertIsInstance(update(Snapshot(), [unsupported_workflow_total]), Rejected)

    def test_workflow_cost_comparisons_use_the_actual_dated_segment_terms(self):
        def priced(uid, model, date, kind, amount, order):
            segment = {"id": "1" * 64, "complete": True, "usd": amount,
                       "price_basis": "tariff", "price_kind": kind, "price_date": date}
            details = {"expected_segments": 1, "segments": [segment], "decisions_hash": "d" * 64,
                       "observed_model": model, "observed_effort": "medium"}
            return workflow(uid=uid, variant=uid, model=model, order=order, usd=Decimal(amount),
                            basis=f"{kind}:tariff", details=freeze_metrics(details))

        # given: both observations rely on segment pricing and omit the root price metadata
        first = priced("a", "model-a", "2026-12-22", "estimated", "2.00", 0)

        # when / then: only matching tariff, kind and date yield a USD comparison
        for date, kind, expected in (("2026-12-22", "estimated", Decimal("1.00")),
                                     ("2026-12-23", "estimated", None), ("2026-12-22", "reported", None)):
            with self.subTest(date=date, kind=kind):
                second = priced("b", "model-b", date, kind, "3.00", 1)
                snapshot = update(Snapshot(), [first, second])
                self.assertIsInstance(snapshot, Snapshot)
                row = by_uid(snapshot)["b"]
                self.assertEqual(row.previous_team, Delta("a", expected, Decimal(0)))
                self.assertEqual(thaw_metrics(row.observation.details)["price_date"], date)
                self.assertEqual(thaw_metrics(row.observation.details)["price_kind"], kind)

        mislabeled = replace(priced("b", "model-b", "2026-12-23", "reported", "3.00", 1),
                             basis="estimated:tariff")
        self.assertIsInstance(update(Snapshot(), [first, mislabeled]), Rejected)
        derived = update(Snapshot(), [replace(first, basis=None)])
        self.assertEqual(by_uid(derived)["a"].observation.basis, "estimated:tariff")

    def test_actor_coverage_counts_every_known_owned_segment_in_its_declared_scope(self):
        # given: one actor has segments across two phases
        owner = "a" * 64
        first = {"id": "1" * 64, "agent_id": owner, "complete": True, "phase": "planning",
                 "usage": {"input_tokens": 5}}
        second = {"id": "2" * 64, "agent_id": owner, "complete": True, "phase": "implementation",
                  "usage": {"input_tokens": 9}}
        actor = {"agent_id": owner, "role": "coordinator", "expected_segments": 1,
                 "segments": [first], "usage": {"input_tokens": 5}}
        details = {"expected_segments": 2, "segments": [first, second]}
        candidate = workflow(status="interrupted", verified=False, accepted=None, score=None)

        # when / then: five tokens cover planning only, and fourteen cover both known segments
        for scope, outcome in (({}, Rejected), ({"phase": "planning"}, Snapshot),
                               ({"phase": "implementation"}, Rejected),
                               ({"expected_segments": 2, "segments": [first, second],
                                 "usage": {"input_tokens": 14}}, Snapshot)):
            with self.subTest(scope=scope):
                observed = replace(candidate, details=freeze_metrics(details | {"agents": [actor | scope]}))
                self.assertIsInstance(update(Snapshot(), [observed]), outcome)

    def test_workflow_resume_matches_identified_actors_independently_of_order(self):
        # given: the interrupted workflow has worker usage and a legacy anonymous actor record
        worker = {"id": "1" * 64, "agent_id": "b" * 64, "complete": True, "usage": {"input_tokens": 5}}
        coordinator = {"id": "2" * 64, "agent_id": "a" * 64, "complete": True, "usage": {"input_tokens": 9}}
        worker_actor = {"agent_id": worker["agent_id"], "role": "worker", "segments": [worker]}
        coordinator_actor = {"agent_id": coordinator["agent_id"], "role": "coordinator", "segments": [coordinator]}
        anonymous = {"role": "reviewer", "requested_model": "model-r"}
        details = {"expected_segments": 2, "segments": [worker], "agents": [worker_actor, anonymous]}
        old = workflow(status="interrupted", verified=False, accepted=None, score=None, details=freeze_metrics(details))
        paused = update(Snapshot(), [old])

        # when: coordinator coverage arrives at the front of the actor inventory
        current = details | {"segments": [worker, coordinator], "usage": {"input_tokens": 14},
                             "agents": [coordinator_actor, anonymous, worker_actor]}
        resumed = replace(old, details=freeze_metrics(current))
        updated = update(paused, [resumed])

        # then: the worker and anonymous data survive, and replay leaves the observation unchanged
        self.assertIsInstance(updated, Snapshot)
        self.assertEqual(updated.partials[0].details, resumed.details)
        self.assertEqual(updated, update(updated, [old, resumed]))

    def test_resume_accepts_equivalent_decimal_values_in_mirrored_segments(self):
        # given: the actor projection provides the run segment's participant time
        segment = {"id": "1" * 64, "agent_id": "a" * 64, "complete": True}
        actor = {"agent_id": segment["agent_id"], "role": "coordinator",
                 "segments": [segment | {"participant_seconds": "2.0"}]}
        details = {"expected_segments": 2, "segments": [segment], "agents": [actor]}
        old = workflow(status="interrupted", verified=False, accepted=None, score=None, details=freeze_metrics(details))
        paused = update(Snapshot(), [old])

        # when: the runner supplies the same duration with a different decimal representation
        mirrored = details | {"segments": [segment | {"participant_seconds": "2.00"}]}
        refreshed = replace(old, details=freeze_metrics(mirrored))

        # then: matching execution evidence remains a no-op
        self.assertEqual(update(paused, [refreshed]), paused)

    def test_actor_parent_scope_contributes_to_the_run_inventory(self):
        # given: the second segment's planning scope is evidenced on its actor record alone
        owner = "a" * 64
        first = {"id": "1" * 64, "agent_id": owner, "complete": True, "phase": "planning",
                 "usage": {"input_tokens": 5}}
        second = {"id": "2" * 64, "agent_id": owner, "complete": True, "usage": {"input_tokens": 9}}
        actor = {"agent_id": owner, "role": "coordinator", "phase": "planning", "expected_segments": 1}
        first_actor = actor | {"segments": [first], "usage": {"input_tokens": 5}}
        second_actor = actor | {"skill": "define-task", "segments": [second], "usage": {"input_tokens": 9}}
        details = {"expected_segments": 2, "segments": [first, second]}
        candidate = workflow(status="interrupted", verified=False, accepted=None, score=None)

        # when / then: the full planning scope cannot omit the second segment in either input order
        for actors in ([first_actor, second_actor], [second_actor, first_actor]):
            invalid = replace(candidate, details=freeze_metrics(details | {"agents": actors}))
            self.assertIsInstance(update(Snapshot(), [invalid]), Rejected)

        # when / then: disjoint skill scopes can each report exactly their identified segment
        narrower = [first_actor | {"skill": "research-topic"}, second_actor]
        valid = replace(candidate, details=freeze_metrics(details | {"agents": narrower}))
        snapshot = update(Snapshot(), [valid])
        self.assertIsInstance(snapshot, Snapshot)
        stored = thaw_metrics(snapshot.partials[0].details)
        self.assertNotIn("phase", stored["segments"][1])
        self.assertEqual(stored["agents"][1]["phase"], "planning")
        self.assertEqual(stored["agents"][1]["skill"], "define-task")
        incompatible = replace(candidate, details=freeze_metrics(details | {
            "agents": [first_actor | {"phase": "implementation"}],
        }))
        self.assertIsInstance(update(Snapshot(), [incompatible]), Rejected)

    def test_decision_cost_comparisons_use_segment_pricing_when_available(self):
        # given: two reported tariffs have the same identifier and different segment dates
        segment = {"id": "1" * 64, "complete": True, "usd": "2.00", "price_basis": "tariff",
                   "price_kind": "estimated", "price_date": "2026-12-22"}
        first = observation("a", basis="estimated:tariff",
                            details=freeze_metrics({"expected_segments": 1, "segments": [segment]}))
        second_segment = segment | {"usd": "3.00", "price_date": "2026-12-23"}
        second = observation("b", variant="B", order=1, model="model-b", usd=Decimal("3.00"), basis="estimated:tariff",
                             details=freeze_metrics({"expected_segments": 1, "segments": [second_segment]}))

        # when / then: segment facts block the USD comparison without suppressing the score comparison
        snapshot = update(Snapshot(), [first, second])
        self.assertEqual(by_uid(snapshot)["b"].previous_team, Delta("a", None, Decimal(0)))

        # when / then: verified historical rows without segments retain the original date-gap handling
        historic_first = replace(first, details=())
        historic_second = replace(second, details=freeze_metrics({"price_date": "2026-12-23"}))
        historic = update(Snapshot(), [historic_first, historic_second])
        self.assertEqual(by_uid(historic)["b"].previous_team, Delta("a", Decimal("1.00"), Decimal(0)))

    def test_actor_only_segments_constrain_actor_coverage_without_enlarging_root_inventory(self):
        # given: a second planning segment is attested by a narrower actor scope
        owner = "a" * 64
        first = {"id": "1" * 64, "agent_id": owner, "complete": True, "phase": "planning",
                 "usage": {"input_tokens": 5}}
        second = {"id": "2" * 64, "agent_id": owner, "complete": True, "usage": {"input_tokens": 9}}
        actor = {"agent_id": owner, "role": "coordinator", "phase": "planning", "expected_segments": 1}
        first_actor = actor | {"segments": [first], "usage": {"input_tokens": 5}}
        second_actor = actor | {"skill": "define-task", "segments": [second], "usage": {"input_tokens": 9}}
        candidate = workflow(status="interrupted", verified=False, accepted=None, score=None)

        # when / then: the planning total must account for both known IDs, wherever their facts are recorded
        for inventory in (None, [], [first], [first, second]):
            with self.subTest(inventory=inventory):
                source = {"expected_segments": 2}
                if inventory is not None:
                    source |= {"segments": inventory, "observed_segments": len(inventory)}
                undercounted = replace(candidate, details=freeze_metrics(
                    source | {"agents": [first_actor, second_actor]}
                ))
                self.assertIsInstance(update(Snapshot(), [undercounted]), Rejected)

                narrower = replace(candidate, details=freeze_metrics(
                    source | {"agents": [first_actor | {"skill": "research-topic"}, second_actor]}
                ))
                snapshot = update(Snapshot(), [narrower])
                self.assertIsInstance(snapshot, Snapshot)
                stored = thaw_metrics(snapshot.partials[0].details)
                if inventory is None:
                    self.assertNotIn("segments", stored)
                else:
                    self.assertEqual(len(stored["segments"]), len(inventory))
                    self.assertEqual(stored["observed_segments"], len(inventory))

    def test_segment_price_facts_constrain_both_deltas_independent_of_projection(self):
        def measured(uid, kind, placement, *, current=False, variant="A", order=0, model="model-a"):
            root = {"id": "1" * 64, "complete": True, "usd": "1.00", "price_basis": "tariff",
                    "price_kind": "estimated", "price_date": "2026-12-22"}
            supplemental = root | {"id": "2" * 64, "usd": "2.00" if current else "1.00",
                                   "price_date": "2026-12-23" if current else "2026-12-22"}
            inventory = [root]
            projected = []
            if placement in ("root", "mirrored"):
                inventory.append(supplemental)
            if placement in ("actor", "mirrored"):
                projected.append(supplemental)
            if placement == "split":
                inventory.append({"id": supplemental["id"], "price_date": supplemental["price_date"]})
                projected.append({key: value for key, value in supplemental.items() if key != "price_date"})
            if placement == "unknown_date":
                projected.append({key: value for key, value in supplemental.items() if key != "price_date"})
            details = {"expected_segments": 2, "segments": inventory, "observed_segments": len(inventory)}
            if projected:
                details["agents"] = [{"role": "worker", "segments": projected}]
            return observation(uid, second=2 if current else 1, kind=kind, variant=variant,
                               order=order, model=model, usd=Decimal(3 if current else 2),
                               basis="estimated:tariff", details=freeze_metrics(details))

        # given: the second segment is the only evidence of a current price date change
        for kind in ("decision", "delivery", "diagnostic"):
            for placement in ("root", "actor", "mirrored", "split", "unknown_date"):
                with self.subTest(kind=kind, placement=placement):
                    control = measured("control", kind, placement)
                    prior = measured("prior", kind, placement, variant="B", order=1, model="model-b")
                    before = update(Snapshot(), [control, prior])

                    # when: refresh team B with a higher reported price
                    current = measured("current", kind, placement, current=True, variant="B", order=1,
                                       model="model-b")
                    snapshot = update(before, [current])

                    # then: known incompatible dates suppress USD against both baselines
                    expected = Decimal(1) if placement == "unknown_date" else None
                    row = by_uid(snapshot)["current"]
                    self.assertEqual(row.previous_team, Delta("control", expected, Decimal(0)))
                    self.assertEqual(row.previous_run, Delta("prior", expected, Decimal(0)))

    def test_complementary_metric_facts_preserve_raw_counts_at_each_source_scope(self):
        # given: the run lists a pricing date and its actor supplies the finalized cost for the same ID
        segment_id = "1" * 64
        root = {"id": segment_id, "price_date": "2026-12-23"}
        projected = {"id": segment_id, "usd": "0.02", "complete": True,
                     "price_basis": "tariff", "price_kind": "estimated"}
        actor = {"agent_id": "a" * 64, "role": "coordinator", "expected_segments": 1, "observed_segments": 1,
                 "finalized_segments": 1, "priced_segments": 1, "segments": [projected]}
        details = {"expected_segments": 1, "observed_segments": 1, "finalized_segments": 0,
                   "priced_segments": 0, "segments": [root], "agents": [actor]}
        candidate = workflow(status="interrupted", verified=False, accepted=None, score=None,
                             usd=Decimal("0.02"), basis="estimated:tariff", details=freeze_metrics(details))

        # when: import the supporting facts and re-import the stored observation
        snapshot = update(Snapshot(), [candidate])

        # then: the reconciled evidence proves the price while both source projections and counts survive
        self.assertIsInstance(snapshot, Snapshot)
        stored = snapshot.partials[0]
        published = thaw_metrics(stored.details)
        self.assertEqual(stored.usd, Decimal("0.02"))
        self.assertEqual(published["segments"], [root])
        self.assertEqual((published["finalized_segments"], published["priced_segments"]), (0, 0))
        self.assertEqual(published["agents"], [actor])
        self.assertEqual(snapshot, update(Snapshot(), [stored]))
        self.assertEqual(snapshot, update(snapshot, [candidate]))

        # when / then: a later source projection counts its newly explicit facts even if they were already known
        expanded = details | {"segments": [root | projected], "finalized_segments": 1, "priced_segments": 1}
        refreshed = replace(candidate, details=freeze_metrics(expanded))
        updated = update(snapshot, [refreshed])
        self.assertIsInstance(updated, Snapshot)
        self.assertEqual(thaw_metrics(updated.partials[0].details)["priced_segments"], 1)

    def test_known_actor_only_ids_cannot_exceed_the_expected_run_inventory(self):
        # given: a partial run inventory has one ID and an actor supplies two distinct additional IDs
        first, second, third = ({"id": segment_id * 64} for segment_id in ("1", "2", "3"))
        details = {"expected_segments": 2, "observed_segments": 1, "segments": [first],
                   "agents": [{"agent_id": "a" * 64, "role": "worker", "segments": [second, third]}]}
        candidate = workflow(status="interrupted", verified=False, accepted=None, score=None,
                             details=freeze_metrics(details))

        # when / then: reject the contradicted bounds and retain the projections if all IDs can fit
        self.assertIsInstance(update(Snapshot(), [candidate]), Rejected)
        enough = replace(candidate, details=freeze_metrics(details | {"expected_segments": 3}))
        snapshot = update(Snapshot(), [enough])
        self.assertIsInstance(snapshot, Snapshot)
        self.assertEqual(snapshot.partials[0].details, enough.details)

    def test_explicit_root_tariffs_affect_comparisons_without_segment_pricing(self):
        # given: the reported cost labels match, but root tariff IDs provide more specific evidence
        pricing = {"price_kind": "estimated", "price_date": "2026-12-23", "price_basis": "tariff-a"}
        first = observation("a", basis="estimated:tariff", details=freeze_metrics(pricing))

        # when / then: conflicting known tariff IDs suppress cost comparisons and missing IDs preserve them
        for tariff, expected in (("tariff-b", None), ("tariff-a", Decimal(1)), (None, Decimal(1))):
            with self.subTest(tariff=tariff):
                second = observation("b", variant="B", order=1, model="model-b", usd=Decimal(3),
                                     basis=first.basis, details=freeze_metrics(pricing | {"price_basis": tariff}))
                snapshot = update(Snapshot(), [first, second])
                self.assertEqual(by_uid(snapshot)["b"].previous_team, Delta("a", expected, Decimal(0)))

    def test_interrupted_candidate_can_be_graded_without_rewriting_usage(self):
        # given: execution usage arrived before the final grade
        interrupted = observation(status="interrupted", score=None, verified=False,
                                  details=freeze_metrics({"tokens": 7}))
        paused = update(Snapshot(), [interrupted])

        # when: grading supplies the missing evidence for the same candidate
        graded = replace(interrupted, status="pass", score=Decimal(80), verified=True)
        after = update(paused, [graded])

        # then: the candidate has one complete observation and identical late grading is a no-op
        self.assertEqual(after.partials, ())
        self.assertEqual(by_uid(after)["run-a"].observation.details, interrupted.details)
        self.assertEqual(after, update(after, [interrupted, graded]))
        self.assertIsInstance(update(paused, [replace(graded, usd=Decimal(5))]), Rejected)

    def test_late_assessment_can_fill_missing_decisions_and_keep_already_known_metrics(self):
        # given: a fully independently graded candidate awaits human acceptance and decision evidence
        usage = {"expected_segments": 1, "tokens": 17,
                 "segments": [{"id": "1" * 64, "complete": True, "tokens": 17}]}
        coverage = {"coverage": {"checked": 2, "passed": 2, "total": 2}}
        pending = workflow(status="unverified", verified=False, accepted=None, details=freeze_metrics(
            usage | coverage | {"decisions_hash": None}
        ))
        before = update(Snapshot(), [pending])

        # when: the same candidate obtains the missing evidence
        team = {"decisions_hash": "d" * 64, "observed_model": "model-a", "observed_effort": "medium"}
        complete = workflow(match="c" * 64, details=freeze_metrics(usage | coverage | team))
        after = update(before, [complete])

        # then: the full observation replaces the partial and replay leaves it unchanged
        self.assertEqual(before.partials[0].score, Decimal(90))
        self.assertEqual(after.partials, ())
        self.assertTrue(eligible(by_uid(after)["run-a"].observation))
        self.assertEqual(after, update(after, [pending, complete]))
        self.assertIsInstance(update(before, [replace(complete, usd=Decimal(3))]), Rejected)
        rewritten = {"expected_segments": 1, "tokens": 18,
                     "segments": [{"id": "1" * 64, "complete": True, "tokens": 18}]}
        self.assertIsInstance(update(before, [replace(complete, details=freeze_metrics(rewritten | team))]), Rejected)

    def test_replay_of_retained_old_edition_cannot_displace_newer_grade(self):
        # given: a newer run replaced an older edition
        old = observation()
        before = update(Snapshot(), [old])
        latest = update(before, [observation("latest", second=2)])

        # when: replay old evidence, submit a different stale run and reuse a UID with changed data
        replay = update(latest, [old], history=[before])
        stale = update(latest, [replace(old, uid="different")])
        conflict = update(latest, [replace(old, score=Decimal(99))], history=[before])

        # then: the known replay is a no-op, and both conflicting requests are rejected
        self.assertEqual(replay, latest)
        self.assertIsInstance(stale, Rejected)
        self.assertIsInstance(conflict, Rejected)

    def test_workflow_eligibility_requires_reviewed_accepted_candidate_and_no_critical_failures(self):
        # given: candidate variations with partial evidence, rejection or critical failures
        candidates = [
            workflow(accepted=False),
            workflow(status="fail", score=Decimal(75)),
            workflow(critical=1),
            workflow(status="unverified", accepted=None),
            workflow(status="unverified", verified=False),
            workflow(details=freeze_metrics({"decisions_hash": "d" * 64})),
            workflow(details=freeze_metrics({"observed_model": "model-a", "observed_effort": "medium"})),
            observation(accepted=True),
        ]

        # when / then: only the accepted, fully evidenced candidate is eligible
        self.assertTrue(eligible(workflow()))
        for item in candidates:
            with self.subTest(item=item):
                self.assertFalse(eligible(item))

    def test_workflow_rejects_conflicting_actor_even_when_another_matches(self):
        # given: one coordinator matches, and a second has contradictory settings
        first = {"role": "coordinator", "requested_model": "model-a", "requested_effort": "medium",
                 "observed_model": "model-a", "observed_effort": "medium"}
        conflicting = first | {"requested_model": "model-b", "requested_effort": "high",
                               "observed_model": "model-b", "observed_effort": "high"}
        details = {"decisions_hash": "d" * 64, "agents": [first, conflicting]}
        candidate = workflow(details=freeze_metrics(details))

        # when / then: the full set of observed actors cannot establish a matching team
        self.assertFalse(eligible(candidate))
        self.assertIsInstance(update(Snapshot(), [candidate]), Rejected)
        matched = replace(candidate, details=freeze_metrics(details | {"agents": [first, first]}))
        self.assertTrue(eligible(matched))

    def test_invalid_observations_reject_the_whole_selection(self):
        # given: invalid identity, timestamp, grade, cost, team and metric values
        cases = [
            {"uid": "/tmp/run"}, {"task": "private/path/task"}, {"revision": "HEAD"}, {"match": "rubric"},
            {"at": "2026-13-01T10:00:00Z"}, {"at": "2026-12-23T12:00:00"}, {"order": False},
            {"team": (("worker", "model-a", "medium"),)},
            {"usd": Decimal("NaN")}, {"usd": 1.0}, {"score": Decimal(101)}, {"score": None}, {"critical": True},
            {"status": "pass", "verified": False}, {"accepted": "yes"},
            {"details": (("raw_log", "/private/log.txt"),)}, {"details": [("tokens", 5)]},
        ]
        before = update(Snapshot(), [observation()])

        # when / then: a valid observation preceding any invalid item cannot publish by itself
        for changes in cases:
            with self.subTest(changes=changes):
                malformed = replace(observation("bad", second=3), **changes)
                self.assertIsInstance(update(before, [observation("new", second=2), malformed]), Rejected)
                self.assertEqual(set(by_uid(before)), {"run-a"})


if __name__ == "__main__":
    unittest.main()
