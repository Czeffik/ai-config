import unittest

from domain.parsing import parse_answer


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
