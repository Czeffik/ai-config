"""Check paired costs across repeated attempts, missing measurements and different inputs."""

import unittest

from interfaces.research_report import recommendation_comparison


def trial(condition, usd, grade, seconds, model="sample", prompt="same"):
    row = {"case": "routing", "provider": "test", "client": "test-cli", "requested_model": model,
           "requested_effort": "low", "recommendation": condition, "cost_usd": usd, "price_basis": "test rate",
           "task_status": grade, "seconds": seconds}
    return {"summary": row, "paired_config_sha256": "common settings",
            "input_sha256": {"prompt.txt": prompt, "sources/test.txt": "source", "config/models.json": condition}}


class RecommendationReport(unittest.TestCase):
    def test_repeats_compare_per_attempt_including_failures(self):
        rows = [trial("present", "1", "pass", 9), trial("present", "2", "fail", 11),
                trial("absent", "2", "unverified", 30)]
        self.assertIn("| sample | low | — | 1.50000000 / 10.00 / 1 pass, 1 fail | "
                      "2.00000000 / 30.00 / 1 unverified | -25.0% |", recommendation_comparison(rows))

    def test_missing_arm_price_or_comparable_baseline_keeps_delta_unknown(self):
        known = trial("present", "1", "pass", 10)
        for reason, others in {
            "missing arm": [],
            "zero baseline": [trial("absent", "0", "pass", 10)],
            "partial accounting": [trial("absent", "2", "pass", 10), trial("absent", None, "fail", 15)],
            "different prompt": [trial("absent", "2", "pass", 10, prompt="revised")],
        }.items():
            with self.subTest(reason=reason):
                line = recommendation_comparison([known, *others])[-1]
                self.assertTrue(line.endswith("| — |"), line)
                if reason == "partial accounting":
                    self.assertIn("— / 12.50 / 1 pass, 1 fail", line)

    def test_different_clients_and_child_settings_are_separate(self):
        present = trial("present", "1", "pass", 10)
        absent = trial("absent", "1", "pass", 10)
        other = trial("absent", "2", "fail", 10)
        present["requested_child_effort"] = "high"
        other["summary"]["client"] = "another-cli"
        section = recommendation_comparison([present, absent, other])
        self.assertEqual(3, sum(line.startswith("| sample | low |") for line in section))
        self.assertNotIn("+0.0%", "\n".join(section))

    def test_missing_mixed_or_different_config_provenance_suppresses_the_percentage(self):
        for present_hash, absent_hash in [(None, None), ("shared", None), ("one", "two")]:
            with self.subTest(present_hash=present_hash, absent_hash=absent_hash):
                present = trial("present", "1", "pass", 10)
                absent = trial("absent", "2", "pass", 10)
                present["paired_config_sha256"] = present_hash
                absent["paired_config_sha256"] = absent_hash
                self.assertTrue(recommendation_comparison([present, absent])[-1].endswith("| — |"))

    def test_repetitions_of_different_recommendations_do_not_establish_a_percentage(self):
        present = trial("present", "1", "pass", 10)
        revised = trial("present", "3", "fail", 20)
        revised["input_sha256"]["config/models.json"] = "second recommendation"
        absent = trial("absent", "4", "pass", 15)
        self.assertTrue(recommendation_comparison([present, revised, absent])[-1].endswith("| — |"))
