"""Exercise chart evidence rules independently of client, grading and publication I/O."""

from datetime import date
import unittest
from xml.etree import ElementTree

from domain.java_checks import SCENARIOS
from domain.wallet_trends import ARMS, behavior_score, extend_history
from interfaces.wallet_charts import chart


def graded(passed):
    checks = {name: "pass" if i < passed else "fail" for i, name in enumerate(SCENARIOS)}
    hidden = {"status": "pass" if passed == 9 else "fail", "passed": passed, "total": 9, "scenarios": checks}
    return {"product": {"checks": {"hidden": hidden}}, "release": {"status": "fail"}}


def block(names, rounds=1):
    variants = {}
    for name in names:
        task = name not in ("plain", "rules", "skills")
        model = {"sol": "gpt-6.2-sol", "astra": "gpt-6.3-astra"}.get(name, "gpt-6.1-terra")
        variants[name] = {"adapter": "task" if task else name, "parallelism": (1 if name == "serial" else 2) if task else None,
                          "requested": dict(provider="openai", model=model, effort="low", service_tier="default")}
    plan = {"variants": variants, "task_runtime": {"revision": "a" * 40}, "config": {"rounds": rounds},
            "shared": {"budgets": {"task_calls": 20}, "approval": {"skills_plan": "delegated"}},
            "grader_sha256": "b" * 64, "price_sha256": "c" * 64}
    attempts = [{**graded(8), "variant": name, "round": n, "usage": {"cost_usd": "0.12"}}
                for n in range(1, rounds + 1) for name in names]
    return {"plan": plan, "mode": "live", "run": names[0], "attempts": attempts, "planned_attempts": len(attempts)}


class WalletTrends(unittest.TestCase):
    def setUp(self):
        names = list(ARMS)
        self.workflows, self.models = block(names[:5], 2), block(names[5:], 2)
        self.day = date(2026, 12, 31)

    def test_only_complete_behavior_grades_count_including_zero_and_rejected_releases(self):
        # Given real zero and maximum grades, a failed build, an uncertain scenario and a stopped attempt.
        build = {"product": {"checks": {"hidden": {"status": "fail", "passed": 0, "total": 9, "exit_code": 10}}}}
        incomplete = graded(8)
        incomplete["product"]["checks"]["hidden"]["scenarios"]["impossible_refund"] = "unverified"
        # When scoring, then no product or release outcome can supply a missing result.
        self.assertEqual([0, 9, None, None, None],
                         [behavior_score(a) for a in (graded(0), graded(9), build, incomplete, {"product": None})])
        inconsistent = graded(7)
        inconsistent["product"]["checks"]["hidden"]["passed"] = 8
        with self.assertRaisesRegex(ValueError, "disagree"):
            behavior_score(inconsistent)

    def test_each_round_is_preserved_once_with_stopped_costs_and_unknown_totals(self):
        # Given a stopped but priced original and a partial price in the next round.
        self.models["attempts"][0]["product"] = None
        self.models["attempts"][2]["usage"] = {"cost_usd": None, "known_cost_usd": "0.03"}
        # When the same report is drafted twice, then the second draft is identical.
        history = extend_history({"rounds": []}, self.workflows, self.models, self.day)
        self.assertEqual(history, extend_history(history, self.workflows, self.models, self.day))
        self.assertEqual([(1, None, "0.12"), (2, 8, None)],
                         [(r["round"], r["scores"]["sol"], r["usd"]["sol"]) for r in history["rounds"]])
        # And changed evidence or a stale measurement cannot silently append a duplicate.
        self.models["attempts"][0]["product"] = graded(9)["product"]
        with self.assertRaisesRegex(ValueError, "conflicting"):
            extend_history(history, self.workflows, self.models, self.day)
        self.models["run"] = "different"
        with self.assertRaisesRegex(ValueError, "stale"):
            extend_history(history, self.workflows, self.models, date(2026, 12, 30))

    def test_incompatible_or_incomplete_blocks_cannot_refresh_the_comparison(self):
        # Given a valid workflow block, when any matching requirement fails, then reject the pair.
        for change in ("offline", "setting", "revision", "incomplete", "retry"):
            with self.subTest(change=change):
                models = block(["sol", "astra"], 2)
                if change == "offline":
                    models["mode"] = "offline"
                elif change == "setting":
                    models["plan"]["variants"]["sol"]["requested"]["effort"] = "high"
                elif change == "revision":
                    models["plan"]["task_runtime"]["revision"] = "b" * 40
                elif change == "incomplete":
                    models["attempts"].pop()
                else:
                    models["attempts"][1]["retry_of"] = "original"
                with self.assertRaises(ValueError):
                    extend_history({"rounds": []}, self.workflows, models, self.day)

    def test_only_adjacent_observed_points_are_connected_for_both_metrics(self):
        # Given a zero, a gap and two adjacent observations for each arm.
        history = {"rounds": [{"date": self.day.isoformat(), "revision": "a" * 40, "round": i,
                               "scores": dict.fromkeys(ARMS, v), "usd": dict.fromkeys(ARMS, v)}
                              for i, v in enumerate([0, None, 7, 9], 1)]}
        for metric in ("scores", "usd"):
            # When rendering, then each lane has three dots and one line segment.
            svg = ElementTree.fromstring(chart(history, metric))
            self.assertEqual(21, len(svg.findall("{*}circle")))
            self.assertEqual(7, len(svg.findall("{*}path[@stroke-width]")))
            self.assertIn("0/9" if metric == "scores" else "$0.0000", list(svg.itertext()))
