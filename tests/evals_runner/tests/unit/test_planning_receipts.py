"""Verify the mapping from final Wallet plan steps to accepted detail calls."""

from copy import deepcopy
import unittest

from fixtures.experiment_task_stub import REFINEMENT, call
from infrastructure.experiment_task import _planning_receipts


class PlanningReceiptTest(unittest.TestCase):
    def setUp(self):
        self.steps = [
            {"id": "wallet", "scope": [{"files": ["README.md"], "subjects": ["documents"]}]},
            {"id": "balance", "scope": [{"files": ["src/main/java/Wallet.java"], "subjects": ["code"]}]},
        ]
        self.team = {
            "planner": {"model": "planner", "effort": "medium"},
            "detailPlanner": {"model": "detail", "effort": "low"},
            "planReviewer": {"model": "reviewer", "effort": "high"},
        }

    def receipt(self, role, index, step=None, error=None):
        result = deepcopy(call(role, index, error))
        phase = {"planner": "planning", "detailPlanner": "detailing", "planReviewer": "plan-review"}[role]
        result.update(step=step["id"] if step else None, requested=self.team[role].copy())
        result["guidance"].update(
            role="planner" if step else role, phase=phase, scope=deepcopy(step["scope"]) if step else [],
        )
        return result

    def report(self, calls, *, steps=None, **fields):
        plan = {"steps": self.steps if steps is None else steps, "questions": []}
        review = {"blocking": [], "questions": []}
        if fields.get("phase") == "questions":
            plan["questions"] = ["Can the opening balance be zero?"]
            review = None
        role = "planner" if plan["questions"] else "planReviewer"
        history = [{"event": entry["role"], "sessionId": entry["sessionId"]}
                   for entry in calls if entry["role"] in ("planner", "planReviewer")]
        history[-1].update(event=role, evidence=[deepcopy(plan if plan["questions"] else review)])
        return {
            "project": {"maxCalls": 14},
            "phase": "reviewed",
            "plan": plan,
            "review": review,
            "history": history,
            "launcher": {"revision": "a" * 40},
            "base": "b" * 40,
            "team": self.team,
            "calls": calls,
            "callCount": len(calls),
            "reservedCalls": len(calls),
            **fields,
        }

    def test_selective_redetail_reuses_a_step_from_before_the_latest_planner(self):
        # Given a revised plan that retains wallet detail and repairs balance detail.
        calls = [
            self.receipt("planner", 1),
            self.receipt("detailPlanner", 2, self.steps[0]),
            self.receipt("detailPlanner", 3, self.steps[1]),
            self.receipt("planReviewer", 4),
            self.receipt("planner", 5),
            self.receipt("detailPlanner", 6, self.steps[1], error="Incomplete output"),
            self.receipt("detailPlanner", 7, self.steps[1]),
            self.receipt("planReviewer", 8),
        ]
        mapping = {"wallet": "local-session-2", "balance": "local-session-7"}

        # When verifying the report, then both accepted details resolve before the final review.
        report = self.report(calls, detailSessions=mapping)
        self.assertTrue(_planning_receipts(report, None))

        # A reviewer question still needs the exact settled answer and all detail receipts.
        question = deepcopy(report)
        question["phase"] = "questions"
        question["review"]["questions"] = ["Can the opening balance be zero?"]
        self.assertFalse(_planning_receipts(question, None))
        question["history"][-1]["evidence"] = [deepcopy(question["review"])]
        self.assertTrue(_planning_receipts(question, None))
        question["detailSessions"].pop("wallet")
        self.assertFalse(_planning_receipts(question, None))

        # An owner instruction between rounds invalidates the first round's detail.
        self.assertFalse(_planning_receipts(report, self.report(calls[:4])))

        # And an older report needs the complete contiguous suffix.
        self.assertFalse(_planning_receipts(self.report(calls), None))

    def test_owner_reply_needs_new_receipts_after_the_question(self):
        # Given a planner question and a fresh round after the owner answered.
        question = self.report([self.receipt("planner", 1)], steps=[], phase="questions", detailSessions={})
        calls = [
            *question["calls"], self.receipt("planner", 2),
            self.receipt("detailPlanner", 3, self.steps[0]), self.receipt("detailPlanner", 4, self.steps[1]),
            self.receipt("planReviewer", 5),
        ]
        report = self.report(calls, detailSessions={"wallet": "local-session-3", "balance": "local-session-4"})

        # Then the question is valid once, and the complete new round can proceed.
        self.assertTrue(_planning_receipts(question, None))
        self.assertFalse(_planning_receipts(question, question))
        self.assertTrue(_planning_receipts(report, question))

    def test_only_absent_maps_allow_the_legacy_suffix_check(self):
        # Given a contiguous report and a valid detail map.
        calls = [
            self.receipt("planner", 1),
            self.receipt("detailPlanner", 2, self.steps[0]),
            self.receipt("detailPlanner", 3, self.steps[1]),
            self.receipt("planReviewer", 4),
        ]
        mapping = {"wallet": "local-session-2", "balance": "local-session-3"}

        # When verifying the receipts, then both versions of the contract succeed.
        self.assertTrue(_planning_receipts(self.report(calls), None))
        self.assertTrue(_planning_receipts(self.report(calls, detailSessions=mapping), None))

        # And a supplied map must contain exactly the final steps and unique nonempty session IDs.
        for invalid in (
            None, [], {}, {"wallet": "local-session-2"}, dict(mapping, extra="local-session-4"),
            dict(mapping, balance="local-session-2"), dict(mapping, balance=""),
            dict(mapping, balance=["local-session-3"]), dict(mapping, balance="missing"),
        ):
            with self.subTest(mapping=invalid):
                self.assertFalse(_planning_receipts(self.report(calls, detailSessions=invalid), None))

    def test_one_step_requires_an_empty_map_when_present(self):
        # Given a single-step plan with no detail calls.
        calls = [self.receipt("planner", 1), self.receipt("planReviewer", 2)]

        # When verifying the receipts, then an empty map is valid.
        self.assertTrue(_planning_receipts(self.report(calls, steps=self.steps[:1], detailSessions={}), None))
        self.assertFalse(_planning_receipts(self.report(
            calls, steps=self.steps[:1], detailSessions={"wallet": "local-session-1"},
        ), None))

    def test_single_planner_requires_explicit_mode_and_an_empty_map_without_detail_calls(self):
        # Given a two-step plan reviewed after one planning call.
        calls = [self.receipt("planner", 1), self.receipt("planReviewer", 2)]
        for role_call in calls:
            guidance = role_call["guidance"]
            guidance["completePlan"] = True
            guidance["selected"].append({**guidance["selected"][0], "source": REFINEMENT})
        calls[-1]["guidance"]["scope"] = [group for step in self.steps for group in step["scope"]]
        project = {"maxCalls": 14, "planningMode": "single"}

        # When verifying the mode-pinned report, then only an empty detail map is valid.
        self.assertTrue(_planning_receipts(self.report(calls, project=project, detailSessions={}), None))
        for index in (0, 1):
            stale = deepcopy(self.report(calls, project=project, detailSessions={}))
            stale["calls"][index]["sessionId"] = "unrelated-session"
            self.assertFalse(_planning_receipts(stale, None))
        for stale_scope in ([], self.steps[0]["scope"]):
            stale = deepcopy(self.report(calls, project=project, detailSessions={}))
            stale["calls"][-1]["guidance"]["scope"] = stale_scope
            self.assertFalse(_planning_receipts(stale, None))
        for invalid in (
            self.report(calls, project=project),
            self.report(calls, project=project, detailSessions=None),
            self.report(calls, project=project, detailSessions={"wallet": "local-session-1"}),
            self.report(calls, detailSessions={}),
            self.report(calls, project={"maxCalls": 14, "planningMode": "unknown"}, detailSessions={}),
            self.report([calls[0], self.receipt("detailPlanner", 3, self.steps[0]), calls[1]],
                        project=project, detailSessions={}),
        ):
            with self.subTest(project=invalid["project"], mapping=invalid.get("detailSessions")):
                self.assertFalse(_planning_receipts(invalid, None))

    def test_receipt_guidance_must_identify_the_selected_planning_mode(self):
        # Given a single planner with normal detailed guidance.
        planner, review = self.receipt("planner", 1), self.receipt("planReviewer", 2)
        project = {"maxCalls": 14, "planningMode": "single"}
        self.assertFalse(_planning_receipts(self.report([planner, review], project=project, detailSessions={}), None))

        # And a detailed plan with a receipt claiming complete-plan treatment.
        planner["guidance"]["completePlan"] = True
        self.assertFalse(_planning_receipts(self.report([planner, review], steps=self.steps[:1], detailSessions={}),
                                            None))

    def test_mapped_detail_must_prove_the_requested_role_step_and_pinned_scope(self):
        # Given a genuine mapped detail receipt.
        planner, reviewer = self.receipt("planner", 1), self.receipt("planReviewer", 4)
        wallet = self.receipt("detailPlanner", 2, self.steps[0])
        balance = self.receipt("detailPlanner", 3, self.steps[1])
        mapping = {"wallet": "local-session-2", "balance": "local-session-3"}
        guidance = wallet["guidance"]

        # When verifying a changed field, then that receipt cannot prove the final detail.
        for changes in (
            {"role": "planner"}, {"step": "balance"}, {"error": "Incomplete output"},
            {"requested": self.team["planner"]}, {"guidance": None},
            {"guidance": dict(guidance, role="planReviewer")}, {"guidance": dict(guidance, phase="planning")},
            {"guidance": dict(guidance, scope=balance["guidance"]["scope"])},
            {"guidance": dict(guidance, selected=[dict(guidance["selected"][0], revision="c" * 40)])},
            {"guidance": dict(guidance, selected=[
                *guidance["selected"], dict(guidance["selected"][0], source="project:AGENTS.md", revision="c" * 40),
            ])},
        ):
            with self.subTest(changes=changes):
                calls = [planner, dict(wallet, **changes), balance, reviewer]
                self.assertFalse(_planning_receipts(self.report(calls, detailSessions=mapping), None))

    def test_final_review_requires_the_latest_successful_planner_and_unambiguous_prior_details(self):
        # Given two pinned detail receipts and the final review.
        planner, reviewer = self.receipt("planner", 1), self.receipt("planReviewer", 4)
        wallet = self.receipt("detailPlanner", 2, self.steps[0])
        balance = self.receipt("detailPlanner", 3, self.steps[1])
        mapping = {"wallet": "local-session-2", "balance": "local-session-3"}

        # When reviewing ambiguous, out-of-order, or unsuccessful evidence, then approval is blocked.
        for calls in (
            [wallet, planner, balance, reviewer],
            [dict(planner, guidance=reviewer["guidance"]), wallet, balance, reviewer],
            [planner, wallet, balance, dict(reviewer, guidance=planner["guidance"])],
            [planner, wallet, balance, self.receipt("detailPlanner", 5, self.steps[0]), reviewer],
            [planner, wallet, balance, dict(reviewer, sessionId=planner["sessionId"])],
            [planner, wallet, balance, self.receipt("planner", 5, error="Incomplete output"), reviewer],
            [planner, wallet, balance, self.receipt("planReviewer", 5), reviewer],
            [planner, wallet, balance, dict(reviewer, error="Incomplete output")],
            [planner, wallet, balance, dict(reviewer, requested=self.team["planner"])],
            [planner, wallet, balance, dict(reviewer, guidance=None)],
            [planner, wallet, reviewer, balance],
            [wallet, planner, wallet, balance, reviewer],
            [planner, wallet, balance, dict(reviewer, sessionId=wallet["sessionId"])],
        ):
            with self.subTest(calls=calls):
                self.assertFalse(_planning_receipts(self.report(calls, detailSessions=mapping), None))
