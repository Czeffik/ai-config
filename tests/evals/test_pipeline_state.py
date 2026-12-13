import importlib.util
import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).parents[2] / "skills" / "deliver-task" / "state.py"
SPEC = importlib.util.spec_from_file_location("pipeline_state", SCRIPT)
state = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(state)


def context(**changes):
    values = dict(id="R1", root="root-a", head="h0", parents="", head_tree="t0",
                  staged_tree="t0", plan_blob="-", path_ok="no")
    values.update(changes)
    return values


class PipelineStateTests(unittest.TestCase):
    def test_pure_flow_enforces_plan_review_and_approval_tree(self):
        # Given a new delivery and an unstaged plan.
        run = state.transition(None, "init", ["brief"], context())
        with self.assertRaisesRegex(state.Rejected, "staged plan"):
            state.transition(run, "plan-review", ["pt", "reviewer", "looks good"], context())

        # When only the plan is staged and reviewed.
        staged = context(staged_tree="pt", plan_blob="pb", path_ok="yes")
        run = state.transition(run, "plan-review", ["pt", "reviewer", "reviewed"], staged)
        # Then only the approved tree in one direct child may advance the run.
        with self.assertRaisesRegex(state.Rejected, "differs"):
            state.transition(run, "approve", ["other", "approved"], staged)
        run = state.transition(run, "approve", ["pt", "approved"], staged)
        commit = context(head="h1", parents="h0", head_tree="pt", staged_tree="pt", plan_blob="pb")
        for mismatch in (dict(parents="h0 other"), dict(parents="older"),
                         dict(staged_tree="extra", head_tree="extra")):
            with self.subTest(mismatch=mismatch), self.assertRaisesRegex(state.Rejected, "one direct child"):
                state.transition(run, "record", [], {**commit, **mismatch})
        run = state.transition(run, "record", [], commit)
        self.assertEqual("IMPLEMENTING", run["state"])

    def test_check_review_fix_and_verification_gates(self):
        # Given a worker assigned to a recorded plan.
        run = state.transition(None, "init", ["brief"], context())
        run.update(state="IMPLEMENTING", plan_blob="pb", head="h1", workers=[{"name": "worker-a"}])
        with self.assertRaisesRegex(state.Rejected, "nonempty staged"):
            state.transition(run, "check", ["-", "passed"], context(head="h1", plan_blob="pb"))
        # When a staged change passes the checks.
        current = context(head="h1", staged_tree="ct", plan_blob="pb")
        checked = state.transition(run, "check", ["ct", "tests pass"], current)
        # Then revision and reviewer evidence are mandatory for the next checkpoint.
        with self.assertRaisesRegex(state.Rejected, "worker"):
            state.transition(checked, "review", ["ct", "worker-a", "ok"], current)
        with self.assertRaisesRegex(state.Rejected, "Plan changed"):
            state.transition(checked, "review", ["ct", "independent", "ok"], dict(current, plan_blob="p2"))
        reviewed = state.transition(checked, "review", ["ct", "independent", "reviewed"], current)
        with self.assertRaisesRegex(state.Rejected, "must not be blank"):
            state.transition(reviewed, "fix", ["  "], current)
        fixing = state.transition(reviewed, "fix", ["review finding"], current)
        self.assertEqual("FIXING", fixing["state"])
        with self.assertRaisesRegex(state.Rejected, "Stale HEAD"):
            state.transition(fixing, "verify", ["h1", "verified"], context(head="h2", plan_blob="pb"))

    def test_human_feedback_invalidates_handoff_and_requires_a_new_reviewed_change(self):
        # Given a verified implementation awaiting human review.
        current = context(head="h2", head_tree="ct", staged_tree="ct", plan_blob="pb")
        run = state.transition(None, "init", ["brief"], context())
        run.update(state="VERIFIED", head="h2", plan_blob="pb", implemented=True)
        ready = state.transition(run, "ready", ["h2", "Walkthrough"], current)
        # When a human requests a correction.
        fixing = state.transition(ready, "fix", ["Missing boundary case"], current)
        # Then the earlier walkthrough and verification cannot be reused.
        self.assertIsNone(fixing["walkthrough"])
        for action in ("accept", "ready", "verify"):
            with self.subTest(action=action), self.assertRaises(state.Rejected):
                state.transition(fixing, action, ["h2", "Evidence"], current)
        with self.assertRaisesRegex(state.Rejected, "Register a worker"):
            state.transition(fixing, "check", ["edit", "Checks"], dict(current, staged_tree="edit"))

    def test_cli_persists_only_successful_events_across_connections(self):
        # Given a private test database.
        with tempfile.TemporaryDirectory() as temp:
            self.enterContext(patch.object(state, "STATE_PATH", Path(temp) / "runs.sqlite3"))
            self.enterContext(patch.dict(os.environ, AI_DELIVERY_FORMAT="json"))

            def invoke(action, ident="R1", *args):
                output = io.StringIO()
                argv = [action, ident, "root-a", "h0", "-", "t0", "t0", "-", "no", *args]
                with redirect_stdout(output):
                    code = state.main(argv)
                return code, json.loads(output.getvalue())

            # When a second question is rejected while a decision is open.
            code, payload = invoke("init", "R1", "brief")
            self.assertEqual(0, code)
            self.assertEqual("PLANNING", payload["state"])
            code, payload = invoke("ask", "R1", "Should this wait?")
            self.assertEqual(0, code)
            self.assertEqual("WAITING_FOR_DECISION", payload["state"])
            self.assertEqual(1, invoke("ask", "R1", "Overwrite?")[0])
            # Then the original decision and its history survive reopening.
            code, payload = invoke("status", "R1")
            self.assertEqual(0, code)
            self.assertEqual("Should this wait?", payload["question"])
            self.assertEqual(2, len(payload["events"]))
            self.assertEqual("h0", payload["head"])
            code, payload = invoke("list", "-")
            self.assertEqual("R1", payload["runs"][0]["id"])
            code, payload = invoke("decide", "R1", "Proceed")
            self.assertEqual("PLANNING", payload["state"])


if __name__ == "__main__":
    unittest.main()
