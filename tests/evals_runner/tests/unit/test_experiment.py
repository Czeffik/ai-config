"""Exercise the closed, versioned experiment contract with the editable Wallet example."""

import json
import unittest

from domain.experiment import expand_block as expand
from domain.definition import resolve
from fixtures.wallet_definition import wallet_definition
from fixtures.wallet_definition import workflow_config
from infrastructure.artifacts import SUITE


class ExperimentTest(unittest.TestCase):
    def setUp(self):
        self.config = workflow_config()

    def test_rotate_five_and_alternate_two_with_a_known_maximum(self):
        # Given the complete example and a subset starting with parallel.
        pair = dict(self.config, variants=self.config["variants"][3:], start=1, factor="parallelism",
                    retry={"limit": 1, "on": ["timeout"]})
        # When expanding without launching anything.
        plan, subset = expand(self.config), expand(pair)
        # Then all 15 originals are distinct, and the pair includes bounded retries.
        self.assertEqual(15, len({r["id"] for r in plan["matrix"]}))
        self.assertEqual(["plain", "rules", "skills"], [r["variant"] for r in plan["matrix"][::5]])
        self.assertIsNone(plan["max_session_calls_including_retries"])
        self.assertEqual(["parallel", "serial", "serial", "parallel", "parallel", "serial"],
                         [r["variant"] for r in subset["matrix"]])
        self.assertEqual({"parallelism": {"serial": 1, "parallel": 2}}, subset["differences"])
        self.assertEqual(12 * 20, subset["max_session_calls_including_retries"])
        self.assertIsNone(subset["max_model_responses"])

    def test_planning_mode_example_funds_the_same_repair_budget_in_both_modes(self):
        # Given the distributed planning comparison.
        config = dict(self.config, factor="planning_mode", variants=[
            dict(self.config["variants"][-1], name=mode, planning_mode=mode) for mode in ("detailed", "single")])
        # When expanding the two modes, then neither arm has a smaller role budget.
        self.assertEqual({"single": 20, "detailed": 20}, expand(config)["max_session_calls_per_attempt"])

    def test_one_setting_at_a_time(self):
        # Given the same named task adapter with two levels of one setting.
        for factor, other in [("model", "gpt-6.2-sol"), ("effort", "high"), ("service_tier", "priority")]:
            base = self.config["variants"][0 if factor == "service_tier" else -1]
            variants = [dict(base, value=self.config["settings"][factor]), dict(base, name="other", value=other)]
            config = dict(self.config, variants=variants, factor=factor)
            # When expanding, then the comparison rejects an extra change in parallelism.
            self.assertEqual([factor], list(expand(config)["differences"]))
            if factor == "service_tier":
                variants[1]["adapter"] = "rules"
            else:
                variants[1]["parallelism"] = 1
            with self.assertRaisesRegex(ValueError, "workflow fixed"):
                expand(config)

    def test_planning_mode_comparison_keeps_schedule_and_settings_fixed(self):
        # Given matched task recipes comparing the default with a single planner.
        detailed = self.config["variants"][3]
        single = dict(detailed, name="single", planning_mode="single")
        config = dict(self.config, variants=[detailed, single], factor="planning_mode")

        # When expanding the matrix, then only planning mode varies.
        plan = expand(config)
        self.assertEqual({"planning_mode": {"serial": "detailed", "single": "single"}}, plan["differences"])
        self.assertEqual("single", plan["variants"]["single"]["planning_mode"])
        self.assertNotIn("planning_mode", plan["variants"]["serial"])

        # And standalone adapters and unmatched task schedules or modes are rejected.
        for changes in ({"parallelism": 2}, {"planning_mode": "unknown"}, {"adapter": "plain"}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                expand(dict(config, variants=[detailed, dict(single, **changes)]))
        configs = [
            dict(config, factor="parallelism", variants=[detailed, dict(single, parallelism=2)]),
            dict(config, factor="model", variants=[
                dict(detailed, value="gpt-6.1-terra"), dict(single, value="gpt-6.2-sol"),
            ]),
        ]
        for invalid in configs:
            with self.subTest(factor=invalid["factor"]), self.assertRaises(ValueError):
                expand(invalid)

    def test_different_fixture_scenarios_cannot_be_compared_as_one_factor(self):
        task = dict(self.config, factor="parallelism", variants=self.config["variants"][3:])
        standalone = dict(self.config, factor="model", variants=[
            {"name": "base", "adapter": "plain", "value": "gpt-6.1-terra"},
            {"name": "other", "adapter": "plain", "value": "gpt-6.2-sol"},
        ])
        for config, scenario in ((task, "multi-step"), (standalone, "dirty")):
            with self.subTest(factor=config["factor"]):
                with self.assertRaisesRegex(ValueError, "same offline fixture scenario"):
                    expand(dict(config, fixtures={"r1-2": scenario}))
                expand(dict(config, fixtures={"r1-1": scenario, "r1-2": scenario}))

        workflow = dict(self.config, fixtures={"r1-1": "no-output", "r1-5": "multi-step"})
        self.assertEqual(15, expand(workflow)["planned_attempts"])

    def test_reject_unsupported_settings_unenforceable_budgets_and_untrusted_inputs(self):
        # Given caller overrides that a client or grader may not honor.
        c = self.config
        for changes in ({"version": True}, {"version": 2}, {"live": True}, {"case": "../java"}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                resolve(dict(wallet_definition(), **changes))
        for changes in ({"rounds": False},
                        {"start": 5}, {"settings": dict(c["settings"], model="unknown")},
                        {"settings": dict(c["settings"], effort="auto")},
                        {"settings": dict(c["settings"], service_tier="unknown")},
                        {"settings": dict(c["settings"], service_tier="standard")},
                        {"budgets": dict(c["budgets"], tokens=1)}, {"budgets": dict(c["budgets"], calls=4)},
                        {"budgets": dict(c["budgets"], task_calls=49)}, {"retry": {"limit": 1, "on": ["completed"]}},
                        {"approval": dict(c["approval"], human_release=1)},
                        {"approval": dict(c["approval"], skills_plan="automatic")},
                        {"approval": dict(c["approval"], skills_plan="delegated"), "fixtures": {"r1-3": "denied"}},
                        {"operator": {"responder": " ", "max_revisions": 1}},
                        {"operator": {"responder": "agent", "max_revisions": 0}},
                        {"operator": {"responder": "agent", "max_revisions": 49}},
                        {"operator": {"responder": "agent", "max_revisions": True}},
                        {"operator": {"responder": "agent", "max_revisions": 1, "approve": True}},
                        {"environment": dict(c["environment"], checks=["hidden"])},
                        {"environment": dict(c["environment"], setup=[["make"]])},
                        {"price": {"date": "yesterday", "rates": {}}}, {"variants": [c["variants"][0]] * 2},
                        {"variants": [{"name": "a", "adapter": "task", "parallelism": True}]}):
            # When parsing, then reject before any external operation.
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                expand(dict(c, **changes))
