import unittest

from domain.pricing import cost_usd
from tests.fixtures.wallet_definition import wallet_definition


class ExperimentPricing(unittest.TestCase):
    def test_astra_frontier_uses_separate_cached_and_generated_token_rates(self):
        # Given one million tokens in each pricing category.
        tokens = dict(uncached_input=1_000_000, cached_input=1_000_000, output=1_000_000)
        # When pricing a set of short-context responses at standard rates.
        total = cost_usd(tokens, wallet_definition()["execution"]["price"]["rates"]["gpt-6.3-astra"])
        # Then all three categories contribute to the estimate.
        self.assertEqual(48.40, float(total))
