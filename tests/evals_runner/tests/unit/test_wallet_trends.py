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
    attempts = [{**graded(8), "variant": name, "round": n,
                 "usage": {"cost_usd": "0.12", "tokens": 0, "partial_fields": ["responses"]}}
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
        self.models["attempts"][2]["usage"] = {"cost_usd": None, "known_cost_usd": "0.03",
                                               "tokens": 12, "partial_fields": ["tokens"]}
        # When the same report is drafted twice, then the second draft is identical.
        history = extend_history({"rounds": []}, self.workflows, self.models, self.day)
        self.assertEqual(history, extend_history(history, self.workflows, self.models, self.day))
        self.assertEqual([(1, None, "0.12"), (2, 8, None)],
                         [(r["round"], r["scores"]["sol"], r["usd"]["sol"]) for r in history["rounds"]])
        self.assertEqual([0, None], [r["tokens"]["sol"] for r in history["rounds"]])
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

    def test_every_metric_uses_one_scale_and_preserves_coincident_observations(self):
        # Given seven lines, two superimposed segments, a gap and different maxima.
        series = {"plain": [0, None, 2, 4], "rules": [4, 6, 2, 4], "skills": [None, None, None, 8]}
        for metric in ("scores", "usd", "tokens"):
            rounds = [{"date": self.day.isoformat(), "revision": "a" * 40, "round": i + 1,
                       metric: {arm: series.get(arm, [None] * 4)[i] for arm in ARMS}} for i in range(4)]
            # When rendered, then equal values always share coordinates and twice the value doubles the height.
            svg = ElementTree.fromstring(chart({"rounds": rounds}, metric))

            def segments(arm):
                lines = svg.findall(f".//{{*}}line[@data-arm='{arm}']")
                return sorted(lines, key=lambda line: float(line.get("x1")))

            plain, = segments("plain")
            rules = segments("rules")
            self.assertEqual(3, len(rules))
            self.assertEqual([], segments("skills"))
            for key in ("x1", "x2", "y1", "y2"):
                self.assertEqual(plain.get(key), rules[-1].get(key))
            self.assertEqual(plain.get("y2"), rules[0].get("y1"))
            self.assertAlmostEqual(float(rules[0].get("y2")) + float(plain.get("y1")),
                                   2 * float(plain.get("y2")), places=1)
            self.assertNotEqual(plain.get("stroke"), rules[-1].get("stroke"))
            self.assertNotEqual(plain.get("stroke-dashoffset"), rules[-1].get("stroke-dashoffset"))
            labels = list(svg.itertext())
            for name in ARMS.values():
                self.assertIn(name, labels)
            self.assertIn({"scores": "0/9", "usd": "$0.0000", "tokens": "0"}[metric], labels)
            self.assertIn("—", labels)

    def test_price_and_tokens_start_at_zero_even_when_all_observations_are_positive(self):
        # Given two positive readings, when the second doubles, then so does the height above the zero tick.
        for metric, zero in (("usd", "$0.00"), ("tokens", "0")):
            rounds = [{"date": self.day.isoformat(), "revision": "b" * 40, "round": i,
                       metric: dict.fromkeys(ARMS, i * 10)} for i in (1, 2)]
            svg = ElementTree.fromstring(chart({"rounds": rounds}, metric))
            self.assertIn(zero, list(svg.itertext()))
            line = svg.find(".//{*}line[@data-arm='plain']")
            baseline = float(svg.find(".//{*}line[@id='baseline']").get("y1"))
            self.assertAlmostEqual(baseline - float(line.get("y2")), 2 * (baseline - float(line.get("y1"))))

    def test_window_drops_old_usage_and_distinguishes_zero_from_missing_tokens(self):
        # Given a window of seven rounds, only an older round has usage above zero.
        for value in (None, 0):
            rounds = [{"date": self.day.isoformat(), "revision": str(i) * 40, "round": 1,
                       "tokens": dict.fromkeys(ARMS, 50 if i == 1 else value)} for i in range(1, 8)]
            # When a chart rolls forward, then only adjacent observations in the last six rounds are connected.
            svg = ElementTree.fromstring(chart({"rounds": rounds}, "tokens"))
            self.assertNotIn("11111111", list(svg.itertext()))
            self.assertEqual(0 if value is None else 35, len(svg.findall(".//{*}line[@data-arm]")))
        for invalid in (-1, 1.5, True):
            rounds[-1]["tokens"]["sol"] = invalid
            with self.assertRaisesRegex(ValueError, "token"):
                chart({"rounds": rounds}, "tokens")
