"""Use the same grading rules for tasks, rule probes and future skills."""

import unittest

from domain.benchmark import build_case, grade
from domain.trials import trials


class Scenario:
    @staticmethod
    def contract():
        return {
            "prompt": "Report amount and unit.",
            "sources": {"counter.txt": "Count unknown. Unit is events."},
            "checks": [
                {"name": "Amount", "weight": 80, "critical": False, "expected": {"amount": None}},
                {"name": "Unit", "weight": 20, "critical": True, "expected": {"unit": ["events", 1]}},
            ],
        }

    @classmethod
    def sample(cls, critical=True):
        data = cls.contract()
        data["checks"][0]["critical"] = not critical
        data["checks"][1]["critical"] = critical
        return build_case("sample", "count", data)


class RubricTests(unittest.TestCase):
    def test_equal_totals_can_have_different_verdicts_at_the_threshold(self):
        # Given a wrong nested type in the 20-point check.
        answer = '{"amount": null, "unit": ["events", true]}'
        # When only the critical flag varies.
        required = grade(Scenario.sample(), answer)
        optional = grade(Scenario.sample(False), answer)
        # Then the gate changes the verdict but never changes points.
        self.assertEqual((80, "fail"), (required["score"], required["status"]))
        self.assertEqual((80, "pass"), (optional["score"], optional["status"]))

    def test_passing_every_critical_check_at_79_points_still_fails(self):
        # Given a critical check worth one point below the threshold and a wrong optional answer.
        data = Scenario.contract()
        data["checks"][0].update(weight=79, critical=True)
        data["checks"][1].update(weight=21, critical=False)
        case = build_case("sample", "count", data)

        # When grading the response, then critical checks alone cannot meet the threshold.
        result = grade(case, '{"amount":null,"unit":["requests",1]}')
        self.assertEqual((79, "fail"), (result["score"], result["status"]))

    def test_missing_null_field_and_bad_contracts_earn_no_unjustified_points(self):
        # Given an omitted field, an unknown claim, or invalid JSON.
        for answer, points in [('{"unit":["events",1]}', 20), ('{"amount":null,"more":1}', 0),
                               ('{"amount":null,"amount":0}', 0), ("", 0), ("[]", 0)]:
            # When grading an otherwise completed response.
            result = grade(Scenario.sample(), answer)
            # Then a missing field never matches an expected null.
            self.assertEqual((points, "fail"), (result["score"], result["status"]))

    def test_client_errors_and_unverified_traces_have_no_scores(self):
        for status in ("error", "unverified"):
            # Given an answer without reliable execution evidence.
            text = '{"amount":null,"unit":["events",1]}'
            # When scoring the attempt, then neither a pass nor a zero enters the trend.
            self.assertEqual({"score": None, "checks": [], "status": status},
                             grade(Scenario.sample(), text, status))

    def test_malformed_rubrics_are_rejected_before_launch(self):
        # Given a valid case with one corrupt setting.
        for patch in ({"weight": True}, {"weight": -5}, {"weight": 1}, {"critical": "yes"},
                      {"critical": False}, {"name": "Amount"}, {"expected": {"amount": 3}},
                      {"expected": {}}, {"when": "value"}):
            data = Scenario.contract()
            data["checks"][1].update(patch)
            # When loading a definition, then it cannot be used for a paid trial.
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                build_case("sample", "count", data)
        for key in ("../escape.txt", "/tmp/file.txt", ".hidden.txt"):
            with self.assertRaises(ValueError):
                build_case("sample", "count", Scenario.contract() | {"sources": {key: "x"}})


class TrialOrder(unittest.TestCase):
    def test_adjacent_comparisons_reverse_control_order_within_each_case(self):
        # Given two rules cases and two skill cases, including a repeated case name across suites.
        cases = [build_case(suite, name, Scenario.contract())
                 for suite, name in (("rules", "count"), ("rules", "limit"),
                                     ("sample", "count"), ("sample", "limit"))]

        # When expanding the trials, then rules use two controls and skills include the treatment.
        self.assertEqual([(cases[0], "plain"), (cases[0], "rules"),
                          (cases[1], "rules"), (cases[1], "plain"),
                          (cases[2], "plain"), (cases[2], "rules"), (cases[2], "skill"),
                          (cases[3], "skill"), (cases[3], "rules"), (cases[3], "plain")], list(trials(cases)))

    def test_no_cases_schedule_no_trials(self):
        # Given an empty selection, when expanding trials, then there is nothing to run.
        self.assertEqual([], list(trials([])))
