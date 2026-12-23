"""Validate decision batch and attempt consistency without filesystem access."""

from types import SimpleNamespace
import unittest

from domain.collection import validate_attempt, validate_batch, validate_protocol


class CollectionTests(unittest.TestCase):
    def test_batch_requires_original_protocol_and_complete_records(self):
        # Given a batch with one expected attempt, when validating it, then the record is retained.
        data = {"protocol": "expected", "records": [{"suite": "rules"}]}
        validate_protocol(data, "expected")
        self.assertEqual(data["records"], validate_batch(data["records"], 1))
        self.assertIn("records", data)
        # And a different protocol or missing attempt is rejected.
        with self.assertRaisesRegex(ValueError, "original benchmark"):
            validate_protocol(data, "other")
        for records in ([], [None]):
            with self.subTest(records=records), self.assertRaisesRegex(ValueError, "Incomplete batch"):
                validate_batch(records, 1)

    def test_attempt_must_match_case_and_condition(self):
        # Given a declared case and matching record, when validating, then it is accepted.
        case = SimpleNamespace(suite="rules", name="scope")
        record = {"suite": "rules", "case": "scope", "condition": "plain"}
        validate_attempt(case, "plain", record)
        # And an attempt in a different condition is rejected.
        with self.assertRaisesRegex(ValueError, "Inconsistent attempt"):
            validate_attempt(case, "rules", record)
