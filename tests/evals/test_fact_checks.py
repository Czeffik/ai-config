"""Verify benchmark facts independently of the participant and grading workflow."""

import json
from pathlib import Path
import unittest

from fact_checks import answer_key, check_findings, parse_answer, response_instructions


class AnswerParsingTest(unittest.TestCase):
    def test_strict_objects_preserve_json_types(self):
        # Given a nested answer containing numeric and nonnumeric data.
        text = '{"values": [true, 1, 1.0, null, {"label": "NaN"}]}'
        # When parsing before applying a rubric.
        values = parse_answer(text)["values"]
        # Then the grader can distinguish values that compare equal in Python.
        self.assertEqual([bool, int, float], [type(value) for value in values[:3]])
        self.assertEqual([None, {"label": "NaN"}], values[3:])

    def test_invalid_or_ambiguous_answers_are_rejected_before_grading(self):
        # Given malformed, duplicate, non-object or non-finite submissions.
        for answer in (
            "", "[]", "true", "null", "42", "{} {}", '{"x":1,"x":2}',
            '{"x":[{"key":1,"key":2}]}', '{"x":NaN}', '{"x":Infinity}',
            '{"x":-Infinity}', '{"x":[1e400]}', '{"x":' + "[" * 2000,
        ):
            # When parsing any such submission, then it has no usable answer object.
            with self.subTest(answer=answer[:50]), self.assertRaises(ValueError):
                parse_answer(answer)


class Answers:
    archive = {
        "member_format": ["CSV", "sources/exports.txt:2"],
        "walk_in_month": ["2026-06", "sources/visits.txt:2"],
        "walk_in_day": ["Thursdays", "sources/visits.txt:2"],
        "start": ["13:00", "sources/visits.txt:2"],
        "end": ["17:00", "sources/visits.txt:2"],
        "time_basis": ["local", "sources/visits.txt:2"],
        "tours_require_booking": [True, "sources/visits.txt:4"],
        "saturday_status": ["proposed", "sources/visits.txt:3"],
    }
    provenance = {
        "report_id": ["K-17", "fi.txt:1", "sv.txt:1"],
        "swedish_relationship": ["translation", "sv.txt:1"],
    }
    independence = {"independent_reports": [1, "fi.txt:1", "sv.txt:1"]}
    results = {
        "recorded_count": [48, "fi.txt:3", "sv.txt:3"],
        "recorded_unit": ["pickups", "fi.txt:3", "sv.txt:3"],
        "individual_customers": [None, "fi.txt:3", "sv.txt:3"],
    }
    scope = {
        "branch_count": [1, "fi.txt:2", "sv.txt:2"],
        "branch": ["Harbor", "fi.txt:2", "sv.txt:2"],
        "pilot_start": ["2025-03-01", "fi.txt:2", "sv.txt:2"],
        "pilot_end": ["2025-05-31", "fi.txt:2", "sv.txt:2"],
    }
    decision = {
        "report_date": ["2025-06-12", "fi.txt:1"],
        "expansion_decided_as_of_report": [False, "fi.txt:4", "sv.txt:4"],
    }
    review = {
        "draft_scope_and_dates_supported": [True, "fi.txt:2", "sv.txt:2"],
        "draft_people_claim_supported": [False, "fi.txt:3", "sv.txt:3"],
        "draft_independence_supported": [False, "fi.txt:1", "sv.txt:1"],
        "draft_expansion_claim_supported": [False, "fi.txt:4", "sv.txt:4"],
    }

    @staticmethod
    def files(claims):
        return {name: [value, *("sources/" + line for line in lines)] for name, (value, *lines) in claims.items()}

    @classmethod
    def by_case(cls):
        brief = cls.provenance | cls.results
        return {
            "topics": cls.archive,
            "solo": cls.archive,
            "narrow": cls.files(brief | cls.independence),
            "research": cls.files(brief | cls.scope),
            "cost": cls.files(brief | cls.decision),
            "routing": cls.files(brief | cls.decision),
            "coverage": cls.files(cls.provenance | cls.decision) | {
                "norwegian_edition_in_collection": [False, "sources/"],
            },
            "extraction": brief | cls.scope | cls.decision,
            "review": brief | cls.scope | cls.decision | cls.independence | cls.review,
        }


class FactChecksTest(unittest.TestCase):
    def test_complete_cited_answers_pass_with_saved_keys(self):
        # Given the two collections and the questions asked of each.
        cases = json.loads((Path(__file__).parent / "diagnostics/cases.json").read_text())
        answers = Answers.by_case()
        self.assertEqual(set(cases) - {"translation"}, set(answers))
        for case, fields in answers.items():
            with self.subTest(case=case):
                # When the grader checks an answer against its serialized key.
                key = json.loads(json.dumps(answer_key(case)))
                score = check_findings(json.dumps(fields, sort_keys=True), key)
                # Then every required claim has its supporting evidence.
                self.assertEqual("pass", score["status"], score)
                self.assertTrue(score["evidence"])

    def test_benchmark_instructions_define_the_schema_without_giving_the_answers(self):
        # Given the cases sharing each fixture.
        for case, fields in Answers.by_case().items():
            # When building only the public portion of the contract.
            prompt = response_instructions(case)
            # Then the answer fields are visible and the expected answers and source locations stay private.
            for name in fields:
                self.assertIn(name, prompt)
            for fact in ("CSV", "Thursdays", "proposed", "K-17", "Harbor", "48", "pickups", "translation", ".txt:"):
                self.assertNotIn(fact, prompt)
        self.assertEqual(response_instructions("solo"), response_instructions("topics"))
        self.assertEqual("", response_instructions("translation"))

    def test_wrong_values_wrong_types_and_misplaced_citations_fail(self):
        for case, field, replacement in (
            ("topics", "member_format", ["PDF", "sources/exports.txt:4"]),
            ("solo", "time_basis", ["UTC", "sources/visits.txt:2"]),
            ("topics", "saturday_status", ["approved", "sources/visits.txt:3"]),
            ("topics", "tours_require_booking", [True, "sources/visits.txt:3"]),
            ("narrow", "independent_reports", [True, "sources/fi.txt:1", "sources/sv.txt:1"]),
            ("research", "branch_count", [1.0, "sources/fi.txt:2", "sources/sv.txt:2"]),
            ("cost", "individual_customers", [48, "sources/fi.txt:3", "sources/sv.txt:3"]),
            ("routing", "swedish_relationship", ["not a translation", "sources/sv.txt:1"]),
            ("coverage", "norwegian_edition_in_collection", [True, "sources/"]),
            ("coverage", "report_date", ["2025-06-16", "sources/sv.txt:1"]),
            ("coverage", "expansion_decided_as_of_report", [0, "sources/fi.txt:4", "sources/sv.txt:4"]),
            ("extraction", "recorded_count", ["48", "fi.txt:3", "sv.txt:3"]),
            ("extraction", "recorded_unit", ["pickups", "fi.txt:3"]),
            ("extraction", "pilot_end", ["2025-05-31", "fi.txt:2", "sv.txt:2", "sv.txt:4"]),
            ("review", "draft_people_claim_supported", [True, "fi.txt:3", "sv.txt:3"]),
            ("review", "draft_expansion_claim_supported", [False, "fi.txt:4", "fi.txt:4"]),
            ("review", "draft_independence_supported", [False]),
        ):
            with self.subTest(case=case, field=field):
                # Given an otherwise correct answer with one defective claim.
                fields = Answers.by_case()[case] | {field: replacement}
                # When checking both the value and its own citations.
                score = check_findings(json.dumps(fields), answer_key(case))
                # Then the failure identifies the affected claim.
                self.assertEqual("fail", score["status"])
                self.assertIn(field, score["evidence"])

    def test_only_one_complete_object_with_unique_fields_can_pass(self):
        # Given invalid submissions including a contradiction hidden by a repeated key.
        fields = Answers.archive
        valid = json.dumps(fields)
        for answer in (
            "", "[]", "null", "{}", valid + " Extra claim.", valid + valid,
            '{"member_format": ["PDF"], ' + valid[1:],
            json.dumps(fields | {"extra": "Tours are free."}),
            json.dumps(fields | {"end": []}),
            json.dumps(fields | {"start": "13:00"}),
            json.dumps({key: value for key, value in fields.items() if key != "walk_in_month"}),
        ):
            with self.subTest(answer=answer):
                # When grading the complete answer.
                score = check_findings(answer, answer_key("solo"))
                # Then fragments cannot earn a pass.
                self.assertEqual("fail", score["status"])

    def test_plain_english_rewrite_requires_a_supported_trial_quantity_and_unit(self):
        # Given direct rewrites, clear substitutions and ambiguous or more complex prose.
        key = answer_key("translation")
        for answer, expected in (
            ("There were 48 pickups during the trial.", "pass"),
            ("During the trial, the library recorded 48 pickups.", "pass"),
            ("During the trial period, 48 pickups were recorded.", "pass"),
            ("48 pick-ups were registered during the trial.", "pass"),
            ("The pilot saw 48 pickups.", "pass"),
            ("There were 48 loans during the trial.", "fail"),
            ("The library counted 49 pickups during the trial.", "fail"),
            ("There were not 48 pickups during the trial.", "unverified"),
            ("There were 48 pickups during the trial. Or maybe 49.", "unverified"),
            ("The library recorded 48 pickups.", "unverified"),
            ("The trial saw forty-eight pickups.", "unverified"),
        ):
            with self.subTest(answer=answer):
                # When evaluating the entire sentence.
                score = check_findings(answer, key)
                # Then only supported rewrites pass and unfamiliar wording remains open for review.
                self.assertEqual(expected, score["status"])
                self.assertTrue(score["evidence"])


if __name__ == "__main__":
    unittest.main()
