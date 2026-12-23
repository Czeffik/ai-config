"""Use the same grading rules for tasks, rule probes and future skills."""

from copy import deepcopy
import json
import unittest

from artifacts import CASES_DIR
from benchmark import build_case, grade
from fact_checks import parse_answer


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

    def test_every_shipped_case_accepts_its_key_and_detects_each_mutation(self):
        paths = sorted((CASES_DIR / "decisions").glob("*/*.json"))
        self.assertTrue(paths, "No shipped decision cases found")
        for path in paths:
            # Given a complete answer assembled from every check.
            case = build_case(path.parent.name, path.stem, parse_answer(path.read_text()))
            correct = {k: v for c in case.checks for k, v in c["expected"].items()}
            self.assertEqual(100, grade(case, json.dumps(correct))["score"])
            for index, check in enumerate(case.checks):
                with self.subTest(case=path.stem, check=check["name"]):
                    # When one field is corrupted.
                    wrong = deepcopy(correct)
                    wrong[next(iter(check["expected"]))] = {"wrong": True}
                    result = grade(case, json.dumps(wrong))
                    # Then exactly that weight is lost and critical errors always fail.
                    self.assertEqual(100 - check["weight"], result["score"])
                    self.assertEqual("fail", result["checks"][index]["status"])
                    if check["critical"]:
                        self.assertEqual("fail", result["status"])
