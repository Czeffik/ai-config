import unittest


class MatrixParserTest(unittest.TestCase):
    def test_explicit_efforts_replace_the_preset_default(self):
        import interfaces.matrix as matrix
        args = matrix.parse_args(["--live", "--preset", "openai-routing",
                                  "--effort", "low", "--effort", "high"])
        self.assertEqual(["low", "high"], args.effort)
