import copy
import importlib.util
import io
import json
import sqlite3
import unittest
from pathlib import Path
from contextlib import redirect_stdout

SCRIPT = Path(__file__).parents[4] / "skills" / "deliver-task" / "state.py"
SPEC = importlib.util.spec_from_file_location("delivery_state", SCRIPT)
state = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(state)


def plan():
    return {
        "repository": "/repo", "base": "abc123", "goal": "Deliver a result",
        "constraints": [], "acceptance": ["Result is visible"],
        "tasks": [{"id": "C11", "outcome": "A validated plan",
                   "allowed_paths": ["src/"], "depends_on": [],
                   "checks": [{"command": "run checks", "expected": "pass"}]}],
    }


class DeliveryCardTests(unittest.TestCase):
    def test_accepts_matching_single_card_and_treats_commands_as_data(self):
        # Given a card with a command that must never be executed.
        candidate = plan()
        candidate["tasks"][0]["checks"][0]["command"] = "exit 1"
        original = copy.deepcopy(candidate)
        # When the plan is validated against its registered context.
        state.validate_plan(candidate, "/repo", "abc123")
        # Then it is accepted without changing the input.
        self.assertEqual(original, candidate)

    def test_rejects_invalid_plans(self):
        # Given malformed or mismatched plans.
        cases = []
        for field, value in [("repository", "/other"), ("base", "other"),
                             ("goal", " "), ("constraints", "none"),
                             ("acceptance", []), ("tasks", []),
                             ("tasks", [plan()["tasks"][0]] * 2)]:
            candidate = plan()
            candidate[field] = value
            cases.append((field, candidate))
        for field, value in [("id", "bad id"), ("id", "../C11"), ("id", ""), ("outcome", "  "),
                             ("allowed_paths", []), ("allowed_paths", "src"),
                             ("depends_on", ["C10"]), ("depends_on", None),
                             ("checks", []), ("checks", ["run"]),
                             ("checks", [{"command": "run", "expected": " "}]),
                             ("checks", [{"command": "run"}]),
                             ("checks", [{"expected": "pass"}])]:
            candidate = plan()
            candidate["tasks"][0][field] = value
            cases.append((field, candidate))
        cases.extend([("plan type", []), ("task type", {**plan(), "tasks": [None]})])
        # When each plan is validated, then it is rejected.
        for label, candidate in cases:
            with self.subTest(field=label, candidate=candidate), self.assertRaises(state.Rejected):
                state.validate_plan(candidate, "/repo", "abc123")


    def test_accepts_graph_with_later_predecessor_and_independent_card(self):
        # Given history depends on refunds, listed later, and reporting is independent.
        candidate = plan()
        template = candidate["tasks"][0]
        candidate["tasks"] = [
            {**template, "id": "B", "outcome": "Record history", "depends_on": ["A"]},
            {**template, "id": "A", "outcome": "Implement refunds", "depends_on": []},
            {**template, "id": "C", "outcome": "Independent work", "depends_on": []},
        ]
        # When validated, then the graph is accepted without mutation.
        original = copy.deepcopy(candidate)
        state.validate_plan(candidate, "/repo", "abc123")
        self.assertEqual(candidate, original)

    def test_rejects_graph_errors_before_persisting_plan_or_approval(self):
        # Given invalid dependency graphs and an empty planning run.
        template = plan()["tasks"][0]
        cases = [
            ([('A', ['B']), ('B', ['A'])], ('A', 'B')),
            ([('A', ['B']), ('B', ['C']), ('C', ['A'])], ('A', 'B', 'C')),
            ([('A', ['missing'])], ('A', 'missing')),
            ([('A', ['A'])], ('A',)),
            ([('A', ['B', 'B']), ('B', [])], ('A', 'B')),
            ([('A', []), ('A', [])], ('A',)),
        ]
        for graph, identifiers in cases:
            with self.subTest(graph=graph), sqlite3.connect(":memory:") as db:
                db.execute("CREATE TABLE runs (id TEXT PRIMARY KEY, payload TEXT NOT NULL)")
                db.execute("CREATE TABLE events (id TEXT, payload TEXT NOT NULL)")
                run = dict(id="R", root="/repo", base="abc123", head="abc123", state="PLANNING",
                           snapshot_version=1, plan_revision=0, active_plan_ref=None)
                db.execute("INSERT INTO runs VALUES (?, ?)", ("R", json.dumps(run)))
                candidate = plan()
                candidate["tasks"] = [{**template, "id": ident, "depends_on": deps} for ident, deps in graph]
                # When saving, then the error names the affected tasks and no state is stored.
                with self.assertRaises(state.Rejected) as rejected:
                    state.save_snapshot(db, "R", "/repo", "abc123", candidate)
                for ident in identifiers:
                    self.assertIn(ident, str(rejected.exception))
                self.assertEqual(state.saved_run(db, "R"), run)
                self.assertEqual(state.history(db, "R"), [])
                self.assertIsNone(db.execute("SELECT name FROM sqlite_master WHERE name='plan_snapshots'").fetchone())


class ReadinessTests(unittest.TestCase):
    def graph(self):
        candidate = plan()
        template = candidate["tasks"][0]
        candidate["tasks"] = [
            {**template, "id": "A", "outcome": "Implement refunds", "depends_on": []},
            {**template, "id": "B", "outcome": "Record history", "depends_on": ["A"]},
            {**template, "id": "C", "outcome": "Independent work", "depends_on": []},
        ]
        return candidate

    def test_receipt_releases_successor_while_independent_work_is_active(self):
        graph = self.graph()
        self.assertEqual(state.ready_tasks(graph, active=[], blocked=[], verified_receipts=[])["ready"], ["A", "C"])
        self.assertEqual(state.ready_tasks(graph, active=["A"], blocked=[], verified_receipts=[])["ready"], ["C"])
        self.assertEqual(state.ready_tasks(graph, active=["C"], blocked=[], verified_receipts=["A"])["ready"], ["B"])

    def test_blocks_exclude_descendants_and_differ_from_completion(self):
        graph = self.graph()
        result = state.ready_tasks(graph, active=[], blocked=["A"], verified_receipts=[])
        self.assertEqual(result["ready"], ["C"])
        result = state.ready_tasks(graph, active=[], blocked=["A", "C"], verified_receipts=[])
        self.assertEqual(result, {"ready": [], "complete": False, "blocked": True})
        result = state.ready_tasks(graph, active=[], blocked=[], verified_receipts=["A", "B", "C"])
        self.assertEqual(result, {"ready": [], "complete": True, "blocked": False})

    def test_explicit_conflicts_and_contract_priority(self):
        graph = self.graph()
        graph["tasks"][0]["edit_conflicts"] = ["C"]
        graph["tasks"][2]["defines_contract"] = True
        state.validate_plan(graph, "/repo", "abc123")
        self.assertEqual(state.ready_tasks(graph, active=[], blocked=[], verified_receipts=[])["ready"], ["C", "A"])
        self.assertEqual(state.ready_tasks(graph, active=["A"], blocked=[], verified_receipts=[])["ready"], [])
        self.assertEqual(state.ready_tasks(graph, active=["C"], blocked=[], verified_receipts=[])["ready"], [])


class ResumeBoundaryTests(unittest.TestCase):
    def resume(self, candidate, *, workers, implemented, run_state="IMPLEMENTING", action="resume", args=None, prior_action=None):
        with sqlite3.connect(":memory:") as db:
            db.execute("CREATE TABLE runs (id TEXT PRIMARY KEY, payload TEXT NOT NULL)")
            db.execute("CREATE TABLE events (id TEXT, payload TEXT NOT NULL)")
            run = dict(id="R", root="/repo", base="abc123", head="abc123", state="PLANNING",
                       snapshot_version=1, workflow_version=1, plan_revision=0, active_plan_ref=None,
                       workers=workers, implemented=implemented)
            db.execute("INSERT INTO runs VALUES (?, ?)", ("R", json.dumps(run)))
            ref = state.save_snapshot(db, "R", "/repo", "abc123", candidate)
            run = state.saved_run(db, "R")
            run.update(state=run_state, plan_ref=ref, reviewed_plan_ref=ref)
            db.execute("UPDATE runs SET payload=? WHERE id=?", (json.dumps(run), "R"))
            if prior_action:
                db.execute("INSERT INTO events VALUES (?, ?)", ("R", json.dumps({"action": prior_action})))
            db.commit()
            return state.execute(db, action, args or [], {"id": "R", "root": "/repo", "head": "abc123",
                                                     "head_tree": "tree", "staged_tree": "tree",
                                                     "plan_blob": "-"})

    def test_single_card_resume_preserves_persisted_worker_and_recorded_state(self):
        worker = {"name": "worker", "path": "/worktree"}
        result = self.resume(plan(), workers=[worker], implemented=False)
        self.assertEqual(result["task"], "C11")
        self.assertEqual(result["workers"], [worker])
        self.assertFalse(result["implemented"])
        result = self.resume(plan(), workers=[], implemented=True)
        self.assertTrue(result["implemented"])
        self.assertEqual(result["workers"], [])

    def test_fresh_multi_card_resume_and_single_card_projection(self):
        candidate = ReadinessTests().graph()
        result = self.resume(candidate, workers=[], implemented=False)
        self.assertEqual(result["ready"], ["A", "C"])
        self.assertFalse(result["blocked"])
        self.assertFalse(result["complete"])
        for as_json in (False, True):
            output = io.StringIO()
            with redirect_stdout(output):
                state.display(result, as_json)
            if as_json:
                self.assertEqual(json.loads(output.getvalue())["ready"], ["A", "C"])
            else:
                self.assertIn("Ready     A, C", output.getvalue())
                self.assertIn("Blocked   no", output.getvalue())
                self.assertIn("Complete  no", output.getvalue())
        card = self.resume(candidate, workers=[], implemented=False, action="plan", args=["B"])
        self.assertEqual(card["id"], "B")
        self.assertEqual(card["depends_on"], ["A"])
        self.assertNotIn("tasks", card)

    def test_ambiguous_multi_card_resume_and_unbound_claims_are_rejected(self):
        candidate = ReadinessTests().graph()
        cases = [([{"name": "worker", "path": "/worktree"}], False, "IMPLEMENTING"),
                 ([], True, "IMPLEMENTING"), ([], False, "FIXING")]
        for workers, implemented, run_state in cases:
            with self.subTest(workers=workers, implemented=implemented, run_state=run_state):
                with self.assertRaisesRegex(state.Rejected, "existing work is ambiguous"):
                    self.resume(candidate, workers=workers, implemented=implemented, run_state=run_state)
        with self.assertRaisesRegex(state.Rejected, "existing work is ambiguous"):
            self.resume(candidate, workers=[], implemented=False, prior_action="record")
        for action, args in [("eligible", ["worker"]), ("worker", ["worker", "/worktree"])]:
            with self.subTest(action=action), self.assertRaises(state.Rejected):
                self.resume(candidate, workers=[], implemented=False, action=action, args=args)


if __name__ == "__main__":
    unittest.main()
