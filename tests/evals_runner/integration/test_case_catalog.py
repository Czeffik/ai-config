"""Check every shipped rubric against its stored key."""

from copy import deepcopy
import json
import unittest

from infrastructure.artifacts import CASES_DIR
from domain.benchmark import build_case, grade
from domain.parsing import parse_answer


class CaseCatalogTests(unittest.TestCase):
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
