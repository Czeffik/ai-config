"""Check whether supplied participant evidence is sufficient for grading."""

import unittest

from domain.submission import submission_tokens, verified_submission


class SubmissionTests(unittest.TestCase):
    def test_requires_matching_thread_model_effort_and_completed_trace(self):
        # Given a complete trace and matching isolated-session observations.
        events = [{"type": "thread.started", "thread_id": "thread"},
                  {"type": "turn.completed", "usage": {"input_tokens": 2, "output_tokens": 3}}]
        observed = {"thread_id": "thread", "model": "model", "effort": "medium"}
        # When matching the evidence, then it is verified and its tokens are summed.
        self.assertTrue(verified_submission(events, observed, "model", "medium", True))
        self.assertEqual(5, submission_tokens(events[-1]))
        # And missing, inconsistent, or incomplete evidence is not verified.
        for trace, seen, model, effort, answer in (
            ([], observed, "model", "medium", True),
            (events[:-1], observed, "model", "medium", True),
            ([*events, {"type": "item.completed"}], observed, "model", "medium", True),
            ([events[0], None, events[-1]], observed, "model", "medium", True),
            (events, {**observed, "thread_id": "other"}, "model", "medium", True),
            (events, observed, "other", "medium", True),
            (events, observed, "model", "high", True),
            (events, observed, "model", "medium", False),
        ):
            with self.subTest(trace=trace, observed=seen, model=model, effort=effort, answer=answer):
                self.assertFalse(verified_submission(trace, seen, model, effort, answer))

    def test_client_default_effort_requires_an_observed_effort(self):
        # Given a complete trace and a request that leaves effort to the client.
        events = [{"type": "thread.started", "thread_id": "thread"}, {"type": "turn.completed"}]
        observed = {"thread_id": "thread", "model": "model"}

        # When verifying the trace, then the session still needs to record its actual effort.
        self.assertFalse(verified_submission(events, observed, "model", None, True))
        self.assertTrue(verified_submission(events, {**observed, "effort": "client-default"}, "model", None, True))

    def test_missing_or_invalid_token_counts_remain_unknown(self):
        # Given incomplete or invalid counts, when reading usage, then no total is inferred.
        for usage in ({}, {"input_tokens": -1, "output_tokens": 1},
                      {"input_tokens": True, "output_tokens": 1}):
            with self.subTest(usage=usage):
                self.assertIsNone(submission_tokens({"usage": usage}))
