import unittest

from domain.pricing import STANDARD_PRICES, attempt_cost, cost_usd


class MatrixResults(unittest.TestCase):
    def test_billing_withholds_nonstandard_or_incomplete_usage(self):
        # Given a standard short-context price card.
        rates = {"uncached_input": 2, "cached_input": 0.1, "output": 10}
        usage = {"input_tokens": 90, "cached_input_tokens": 20, "output_tokens": 10}
        # When usage includes unsupported cache writes, missing counts, long input or invalid data.
        for changes in ({"cache_write_input_tokens": 1}, {"cached_input_tokens": None}, {"input_tokens": 100_001},
                        {"output_tokens": -1}, {"cached_input_tokens": 91}, {"output_tokens": True}):
            with self.subTest(changes=changes):
                event = {"type": "turn.completed", "usage": {**usage, **changes}}
                # Then no total is priced.
                self.assertIsNone(attempt_cost([event], rates))


    def test_astra_frontier_uses_separate_cached_and_generated_token_rates(self):
        # Given one million tokens in each pricing category.
        tokens = dict(uncached_input=1_000_000, cached_input=1_000_000, output=1_000_000)
        # When pricing a set of short-context responses at standard rates.
        total = cost_usd(tokens, STANDARD_PRICES["openai"]["rates"]["gpt-6.3-astra"])
        # Then all three categories contribute to the estimate.
        self.assertEqual(48.40, float(total))
