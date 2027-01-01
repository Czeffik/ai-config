"""Frozen experiment accounting, with no client, filesystem or grader calls."""

from copy import deepcopy
import json
import unittest

from domain.experiment_report import report


REQUESTED = {"provider": "openai", "model": "gpt-6.1-terra", "effort": "low", "service_tier": "standard"}


def plan(rounds=1):
    variants = {name: {"requested": REQUESTED, "adapter": name, "parallelism": None} for name in ("plain", "rules")}
    return {"plan_sha256": "a" * 64, "factor": "workflow", "interpretation": "Descriptive workflow comparison.",
            "shared": {"case": "java-wallet", "rubric": {"version": "wallet-offline-v1"},
                       "price": {"date": "2026-12-28", "rates": {REQUESTED["model"]: {
                           "uncached_input": "1", "cached_input": "0.05", "output": "5"}}}},
            "variants": variants,
            "matrix": [{"id": f"{name}-{number}", "round": number, "variant": name}
                       for number in range(1, rounds + 1) for name in variants]}


def session(**changes):
    return {"phase": "delivery", "role": "coordinator", "session": "session-a", "observed": REQUESTED,
            "input": 100, "cached_input": 80, "output": 10, "reasoning": 5,
            "seconds": 3.0, "responses": 2, "error": None, **changes}


def attempt(variant="plain", number=1, **changes):
    return {"id": f"{variant}-{number}", "variant": variant, "round": number, "requested": REQUESTED,
            "workflow": {"stop": "completed", "stage": "ready", "corrections": 0,
                         "handoff_present": True, "internal_ready": True},
            "capture": {"state": "delivered", "snapshot_sha256": "c" * 64, "revision": "b" * 40, "gaps": []},
            "release": {"status": "unverified", "decision": "unverified", "human": "unverified"},
            "product": {"status": "pass"}, "sessions": [session()], "usage_complete": True,
            "wall_seconds": 4.0, "approval_seconds": 1.0, "grading_seconds": 8.0, "gaps": [], **changes}


class ExperimentReportTests(unittest.TestCase):
    def test_stop_and_retry_usage_is_reported_by_actual_phase(self):
        # Given a blocked original and a later attempt with incomplete detailing usage.
        original = attempt(sessions=[session(phase="planning"),
                                     session(phase="detailing", session="detail-a", cached_input=0)])
        original["workflow"]["stop"] = "blocked"
        retry = attempt(id="retry", retry_of=original["id"], usage_complete=False,
                        sessions=[session(phase="detailing", session="detail-b", cached_input=None)])

        # When reporting metered usage, then phase estimates include stopped work and preserve partial receipts.
        result = report(plan(), [original, retry])
        first = result["attempts"][0]["phase_usage"]
        phases = result["summary"]["plain"]["phase_usage"]
        self.assertEqual((1, 80, "0.000074"), tuple(first["planning"][key]
                                                   for key in ("calls", "cached_input", "cost_usd")))
        self.assertEqual((1, 0, "0.00015"), tuple(first["detailing"][key]
                                                 for key in ("calls", "cached_input", "cost_usd")))
        self.assertEqual(2, phases["detailing"]["calls"])
        self.assertIn("cached_input", phases["detailing"]["partial_fields"])
        self.assertEqual("0.00015", phases["detailing"]["known_cost_usd"])
        self.assertIsNone(phases["detailing"]["cost_usd"])

    def test_decision_and_approval_waits_are_separate_and_both_reduce_active_time(self):
        # Given measured wall time of four seconds including one second of approval wait.
        trial = attempt(decision_seconds=1.5)
        # When reporting, then include both waits in elapsed time and subtract each once.
        result = report(plan(), [trial])
        self.assertEqual(1.5, result["attempts"][0]["active_seconds"])
        self.assertEqual(1.5, result["summary"]["plain"]["statistics"]["decision_seconds"]["median"])

    def test_usage_counts_launches_and_responses_once_and_deduplicates_token_subsets(self):
        # Given overlapping coordinator and child sessions with differently sized cache ratios.
        trial = attempt(sessions=[session(), session(role="worker", session="session-b", input=400, cached_input=20,
                                                     reasoning=None, seconds=4.0, responses=3)])

        # When accounting for all reported calls.
        result = report(plan(), [trial])
        row = result["attempts"][0]

        # Then cache, reasoning, and responses preserve their distinct denominators.
        usage = row["usage"]
        self.assertEqual((2, 5), (usage["calls"], usage["responses"]))
        self.assertIn("session starts", result["metric_definitions"]["calls"])
        self.assertIn("Model responses", result["metric_definitions"]["responses"])
        self.assertEqual((500, 400, 100, 20, 5, 520),
                         tuple(usage[field] for field in ("input", "uncached_input", "cached_input", "output",
                                                         "reasoning", "tokens")))
        self.assertEqual(0.20, usage["cache_hit_rate"])
        self.assertEqual(["reasoning"], usage["partial_fields"])
        self.assertEqual("0.000505", usage["cost_usd"])
        self.assertEqual((4.0, 1.0, 3.0, 8.0), tuple(row[field] for field in (
            "wall_seconds", "approval_seconds", "active_seconds", "grading_seconds")))

    def test_cost_of_stops_and_multiple_retries_uses_only_one_acceptance_per_round(self):
        # Given a stopped but passing original, two accepted retries, and an unverified second round.
        release = {"status": "pass", "decision": "pass", "human": "unverified"}
        primary = attempt()
        primary["workflow"]["stop"] = "timeout"
        late = attempt(number=2, product=None)
        attempts = [primary, attempt(id="retry-a", retry_of=primary["id"], release=release),
                    attempt(id="retry-b", retry_of=primary["id"], release=release), late]

        # When computing the common report.
        result = report(plan(rounds=2), attempts)

        # Then costs include each stopped attempt and retry, and rates use planned matched rounds.
        summary = result["summary"]["plain"]
        self.assertEqual([row["id"] for row in attempts], result["realized_order"])
        self.assertEqual((2, 4, 2, 1, 1, 1), tuple(summary[field] for field in (
            "planned_rounds", "attempts", "retries", "stopped", "accepted", "product_passes")))
        self.assertEqual(["retry-a"], summary["accepted_attempts"])
        self.assertEqual((0.5, 0.5), (summary["product_pass_rate"], summary["release_acceptance_rate"]))
        self.assertEqual("0.000296", summary["cost_per_accepted_usd"])
        self.assertIsNone(result["summary"]["rules"]["cost_per_accepted_usd"])

    def test_partial_usage_or_incorrect_settings_never_produce_a_comparable_total(self):
        # Given incomplete usage, a known conflicting effort, and a session with unknown observations.
        partial = attempt(sessions=[session(), session(session="session-b", cached_input=None)], usage_complete=False)
        mismatch = attempt(number=2, sessions=[session(observed={**REQUESTED, "effort": "high"})])
        unknown = attempt(number=3, sessions=[session(observed={})])
        unknown["release"] = {"status": "pass", "decision": "pass", "human": "unverified"}
        priority = attempt("rules", requested={**REQUESTED, "service_tier": "priority"}, sessions=[session(observed={})])

        # When metered sessions are priced.
        result = report(plan(rounds=3), [partial, mismatch, unknown, priority])

        # Then valid subtotals and pricing assumptions remain visible without any comparable total.
        first, second, third, fourth = result["attempts"]
        self.assertEqual("0.000074", first["usage"]["known_cost_usd"])
        self.assertIsNone(first["usage"]["cost_usd"])
        self.assertIn("cached_input", first["usage"]["partial_fields"])
        self.assertIn("calls", first["usage"]["partial_fields"])
        self.assertIsNone(result["paired"][0]["rounds"][0]["right_minus_left"]["calls"])
        self.assertIsNone(second["usage"]["cost_usd"])
        self.assertEqual({"effort": {"requested": "low", "observed": "high"}},
                         second["sessions"][0]["usage"]["settings_mismatches"])
        self.assertEqual("0.000074", third["usage"]["cost_usd"])
        self.assertEqual("requested", third["sessions"][0]["usage"]["cost_settings"])
        self.assertEqual({}, third["sessions"][0]["observed"])
        self.assertIsNone(fourth["usage"]["cost_usd"])
        self.assertIsNone(result["summary"]["plain"]["cost_per_accepted_usd"])
        self.assertEqual("0.000148", result["summary"]["plain"]["known_cost_usd"])

    def test_paired_spread_uses_only_originals_and_reports_metric_sample_counts(self):
        # Given two rounds, a missing approval measurement and an outlier retry.
        attempts = [attempt(), attempt("rules", wall_seconds=8.0), attempt(number=2, approval_seconds=None),
                    attempt("rules", number=2, wall_seconds=6.0), attempt(id="late", retry_of="plain-1", wall_seconds=99)]

        # When matching the rounds.
        experiment = plan(rounds=3)
        expected = deepcopy((experiment, attempts))
        result = report(experiment, attempts)
        pair, = result["paired"]

        # Then deltas preserve direction, missing measurements and planned versus observed pairs.
        self.assertEqual(expected, (experiment, attempts))
        self.assertEqual(("plain", "rules", 3, 2), (pair["left"], pair["right"], pair["planned_rounds"], len(pair["rounds"])))
        self.assertEqual({"n": 2, "median": 3.0, "min": 2.0, "max": 4.0}, pair["statistics"]["wall_seconds"])
        self.assertEqual({"n": 1, "median": 4.0, "min": 4.0, "max": 4.0}, pair["statistics"]["active_seconds"])
        self.assertEqual(0, pair["statistics"]["release_accepted"]["n"])
        self.assertEqual(result, json.loads(json.dumps(result, allow_nan=False)))

    def test_internal_readiness_or_a_pass_label_cannot_replace_independent_candidate_evidence(self):
        # Given a ready workflow, a release without a decision, and a passing decision without a verified candidate.
        rows = [attempt(release={"status": "pass", "decision": "unverified"}),
                attempt(number=2, release={"status": "pass", "decision": "pass"},
                        capture={"state": "unverified", "revision": None, "snapshot_sha256": None,
                                 "gaps": ["Candidate was unavailable."]})]

        # When summarizing evidence, then neither is an acceptance and the capture gap is retained.
        result = report(plan(rounds=2), rows)
        self.assertEqual(0, result["summary"]["plain"]["accepted"])
        self.assertIn("Candidate was unavailable.", result["attempts"][1]["evidence_gaps"])

    def test_no_session_evidence_remains_unavailable_and_cannot_reduce_unit_cost(self):
        # Given a blocked original with no metering and an accepted retry with complete metering.
        blocked = attempt(sessions=[], usage_complete=False)
        retry = attempt(id="retry-a", retry_of=blocked["id"], release={"status": "pass", "decision": "pass"})

        # When accumulating costs, then the known subtotal remains partial and the per-release cost is unknown.
        result = report(plan(), [blocked, retry])
        summary = result["summary"]["plain"]
        self.assertEqual((1, "0.000074", None, None), (summary["accepted"], summary["known_cost_usd"],
                                                       summary["cost_usd"], summary["cost_per_accepted_usd"]))
        self.assertIsNone(result["attempts"][0]["usage"]["tokens"])
        self.assertIsNone(result["cost_basis"]["actual_charges_usd"])
        self.assertIsNone(result["cost_basis"]["external_grading_cost_usd"])

    def test_missing_response_counts_do_not_imply_a_paired_reduction(self):
        # Given matched starts, with response counts missing in the second variant.
        first = attempt(sessions=[session(responses=4)])
        second = attempt("rules", sessions=[session(responses=None)])

        # When comparing starts and responses, then only starts have a measured delta.
        result = report(plan(), [first, second])
        pair, = result["paired"]
        self.assertEqual(0, pair["rounds"][0]["right_minus_left"]["calls"])
        self.assertIsNone(pair["rounds"][0]["right_minus_left"]["responses"])
        self.assertEqual(0, pair["statistics"]["responses"]["n"])
        self.assertIsNone(result["summary"]["rules"]["usage"]["responses"])
        self.assertIn("Incomplete model response counts.", result["attempts"][1]["evidence_gaps"])


class MatchedBlockTests(unittest.TestCase):
    def test_only_matched_originals_can_supply_a_configured_score_difference(self):
        # Given two variants of one task and a named baseline.
        block = plan()
        block["config"] = {"block": "work", "task": "modify", "reporting": {"baseline": {"work": "rules"}}}
        identity = {"block": "work", "task": "modify", "shared_sha256": "e" * 64}
        block["shared_sha256"] = identity["shared_sha256"]
        rows = [attempt(**identity, grade={"score": 75}), attempt("rules", **identity, grade={"score": 50})]

        # When comparing, then the named baseline is on the left.
        pair, = report(block, rows)["paired"]
        self.assertEqual("rules", pair["left"])
        self.assertEqual(25, pair["rounds"][0]["right_minus_left"]["score"])

        # When originals conflict or reference other inputs, then refuse the entire mixed comparison.
        for change in ({"task": "other"}, {"block": "elsewhere"}, {"shared_sha256": "0" * 64},
                       {"variant": "plain"}, {"id": "unknown"}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                report(block, [rows[0], dict(rows[1], **change)])

    def test_a_single_variant_has_no_paired_claim(self):
        # Given a block with only one original.
        block = plan()
        del block["variants"]["rules"]
        block["matrix"] = block["matrix"][:1]
        # When summarized, then individual results stand alone.
        result = report(block, [attempt()])
        self.assertEqual([], result["paired"])
        self.assertEqual(1, result["summary"]["plain"]["primary_attempts"])
