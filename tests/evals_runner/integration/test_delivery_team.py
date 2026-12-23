"""Check actual assignment evidence and accounting in an isolated Codex session tree."""

from decimal import Decimal
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from infrastructure.delivery_team import observe


SOLO = {"coordinator": "solo-model"}
TEAM = {**SOLO, "implementer": "worker-model", "reviewer": "review-model"}
USAGE = {"input_tokens": 30, "cached_input_tokens": 10, "output_tokens": 10, "cache_write_input_tokens": 0}
BODY = "A complete implementation skill."


def save(path, records):
    path.write_text("".join(json.dumps(record) + "\n" for record in records))


class Session:
    def __init__(self, path):
        self.home = path / "home"
        self.run = path / "run"
        self.home.mkdir()
        self.run.mkdir()
        self.db = self.home / "state_5.sqlite"
        self.rates = path / "rates.json"
        self.trace = self.run / "trace.jsonl"
        (self.run / "run.json").write_text(json.dumps({"provider": "openai"}))
        save(self.trace, [{"type": "thread.started", "thread_id": "root"},
                          {"type": "turn.completed", "usage": USAGE}])
        self.prices(TEAM)
        with sqlite3.connect(self.db) as db:
            db.execute("CREATE TABLE threads (id, agent_path, model, reasoning_effort, rollout_path, model_provider, created_at_ms)")
            db.execute("CREATE TABLE thread_spawn_edges (parent_thread_id, child_thread_id)")
        self.add("root", SOLO["coordinator"])

    def prices(self, team):
        price = {"uncached_input": 1, "cached_input": 0.5, "output": 2}
        self.rates.write_text(json.dumps({"openai": {"basis": "Fixture", "rates": dict.fromkeys(team.values(), price)}}))

    def event(self, actor, payload):
        path = self.home / f"{actor}.jsonl"
        with path.open("a") as out:
            out.write(json.dumps({"type": "response_item", "timestamp": 1, "payload": payload}) + "\n")

    def skill(self, loaded=True):
        skill = self.run / "project/skills/implement-change/SKILL.md"
        skill.parent.mkdir(parents=True)
        skill.write_text("---\nname: implement-change\n---\n" + BODY)
        self.event("root", {"type": "message", "role": "user", "content": BODY if loaded else "$implement-change"})

    def add(self, name, model, effort="medium", provider="openai", fork="none"):
        path = self.home / f"{name}.jsonl"
        role = f"/root/{name}" if name != "root" else None
        with sqlite3.connect(self.db) as db:
            db.execute("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?)",
                       (name, role, model, effort, str(path), provider, int(role is not None)))
            if role:
                db.execute("INSERT INTO thread_spawn_edges VALUES ('root', ?)", (name,))
        save(path, [{"type": "turn_context", "payload": {"turn_id": name, "model": model, "effort": effort}},
                    {"type": "token_usage_record", "payload": {
                        "thread_id": name, "session_id": "root", "turn_id": name,
                        "response_id": name, "usage": USAGE, "thread_token_usage": USAGE}}])
        if role:
            args = {"task_name": name, "model": model, "reasoning_effort": effort, "fork_turns": fork,
                    "message": f"Assignment for {name}"}
            self.event("root", {"type": "function_call", "name": "spawn_agent", "call_id": name,
                                "arguments": json.dumps(args)})
            self.event("root", {"type": "function_call_output", "call_id": name, "output": json.dumps({"task_name": role})})

    def observe(self, team=TEAM):
        return observe(self.run, self.home, team, "medium", self.rates)


class DeliveryTeam(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.session = Session(Path(temporary.name))

    def test_solo_must_remain_alone_even_if_the_child_uses_the_same_model(self):
        # Given an isolated coordinator and a complete turn.
        # When accounting for the solo setting.
        solo = self.session.observe(SOLO)
        # Then all input and output tokens count once.
        self.assertEqual("pass", solo["routing"])
        self.assertEqual(40, solo["tokens"])
        self.assertFalse(solo["skill_loaded"])
        # When a worker joins using the coordinator model.
        self.session.add("implementer", SOLO["coordinator"])
        extra = self.session.observe(SOLO)
        # Then routing fails while both participants' usage remains visible.
        self.assertEqual("fail", extra["routing"])
        self.assertEqual(80, extra["tokens"])

    def test_fresh_workers_and_reviewer_keep_assignments_and_charge_repeated_work(self):
        # Given two workers, a reviewer and private data unrelated to the visible handoff.
        s = self.session
        s.skill()
        for name in ("implementer", "implementer-2", "reviewer"):
            s.add(name, TEAM[name.split("-")[0]])
        s.event("root", {"type": "reasoning", "content": "private reasoning"})
        s.event("root", {"type": "function_call_output", "call_id": "local", "output": "private tool output"})
        s.event("reviewer", {"type": "message", "role": "assistant", "phase": "final_answer",
                             "content": "Reviewed revision 24."})
        # When extracting just the observed team.
        result = s.observe()
        # Then all four threads count, including cached input and both worker assignments.
        self.assertEqual("pass", result["routing"], result["gaps"])
        self.assertEqual(160, result["tokens"])
        self.assertEqual(Decimal("0.000180"), Decimal(result["cost_usd"]))
        self.assertEqual("Fixture", result["price_basis"])
        self.assertEqual(4, len(result["roles"]))
        self.assertTrue(result["skill_loaded"])
        evidence = json.dumps(result["observations"])
        self.assertIn("Assignment for implementer-2", evidence)
        self.assertIn("Reviewed revision 24.", evidence)
        self.assertNotIn("private", evidence)

    def test_only_confirmed_invalid_names_are_excluded_from_session_matching(self):
        # Given a rejected launch followed by two successful workers with CLI-supported names.
        s = self.session
        s.skill()
        s.add("reviewer", TEAM["reviewer"])
        s.add("implementer2", TEAM["implementer"])
        s.add("implementer_3", TEAM["implementer"])
        s.event("root", {"type": "function_call", "name": "spawn_agent", "call_id": "bad",
                         "arguments": json.dumps({"task_name": "implementer-2"})})
        # When the response is missing, then routing is still open.
        self.assertEqual("unverified", s.observe()["routing"])
        # When the same call is explicitly rejected, retain that evidence without charging a phantom child.
        s.event("root", {"type": "function_call_output", "call_id": "bad",
                         "output": "agent_name must use only lowercase letters, digits, and underscores"})
        result = s.observe()
        self.assertEqual("pass", result["routing"], result["gaps"])
        self.assertEqual(4, len(result["roles"]))
        self.assertIn("rejected", json.dumps(result["observations"]))

    def test_missing_price_does_not_discard_verified_tokens_or_effective_roles(self):
        # Given a complete team and prices for the coordinator only.
        self.session.skill()
        self.session.add("implementer", TEAM["implementer"])
        self.session.add("reviewer", TEAM["reviewer"])
        self.session.prices(SOLO)
        # When pricing that team.
        observed = self.session.observe()
        # Then routing and token totals remain known without treating a subtotal as the total.
        self.assertEqual("pass", observed["routing"])
        self.assertEqual(120, observed["tokens"])
        self.assertIsNone(observed["cost_usd"])
        self.assertTrue(observed["accounting_error"])

    def test_wrong_model_provider_effort_and_shared_context_are_reported(self):
        # Given both required roles but several unintended launch settings.
        self.session.skill()
        self.session.add("implementer", "other-model", provider="other")
        self.session.add("reviewer", TEAM["reviewer"], effort="low", fork="all")
        # When comparing actual sessions with the request.
        observed = self.session.observe()
        # Then each confirmed discrepancy survives.
        self.assertEqual("fail", observed["routing"])
        for term in ("model", "provider", "effort", "context"):
            self.assertIn(term, " ".join(observed["gaps"]))

    def test_omitted_reviewer_cannot_pass_even_after_a_confirmed_skill_read(self):
        # Given a worker and a complete coordinator record without review.
        self.session.skill()
        self.session.add("implementer", TEAM["implementer"])
        # When checking the required team.
        observed = self.session.observe()
        # Then the missing role fails the team requirement.
        self.assertEqual("fail", observed["routing"])
        self.assertIn("reviewer", " ".join(observed["gaps"]))

    def test_conflicting_turn_effort_disqualifies_an_otherwise_matching_session(self):
        # Given a coordinator whose first turn used a different effort from the final database row.
        path = self.session.home / "root.jsonl"
        path.write_text(path.read_text().replace('"effort": "medium"', '"effort": "low"'))
        # When checking the whole assignment.
        observed = self.session.observe(SOLO)
        # Then the discrepancy remains visible even though the token counters reconcile.
        self.assertEqual("fail", observed["routing"])
        self.assertEqual(40, observed["tokens"])
        self.assertIn("effort", " ".join(observed["gaps"]))

    def test_rollout_must_belong_to_the_isolated_home(self):
        # Given a database row pointing outside the participant session.
        path = self.session.run / "outside.jsonl"
        path.write_text((self.session.home / "root.jsonl").read_text())
        with sqlite3.connect(self.session.db) as db:
            db.execute("UPDATE threads SET rollout_path = ?", (str(path),))
        # When gathering evidence.
        result = self.session.observe(SOLO)
        # Then an external transcript cannot establish routing or usage.
        self.assertEqual("unverified", result["routing"])
        self.assertIsNone(result["tokens"])
        self.assertEqual([], result["observations"])

    def test_mention_and_missing_context_do_not_establish_skill_or_isolation(self):
        # Given a mention with no skill body and one launch missing its context policy.
        self.session.skill(loaded=False)
        self.session.add("implementer", TEAM["implementer"], fork=None)
        self.session.add("reviewer", TEAM["reviewer"])
        # When matching the linked participants.
        observed = self.session.observe()
        # Then both gaps remain visible.
        self.assertEqual("unverified", observed["routing"])
        self.assertFalse(observed["skill_loaded"])
        self.assertEqual(2, len(observed["gaps"]))

    def test_unlinked_worker_and_missing_database_leave_the_total_unverified(self):
        # Given a worker receipt outside the recorded tree.
        self.session.add("implementer", TEAM["implementer"])
        with sqlite3.connect(self.session.db) as db:
            db.execute("DELETE FROM thread_spawn_edges")
        # When measuring the incomplete tree and then a home with no database.
        missing_edge = self.session.observe(SOLO)
        self.session.db.unlink()
        missing_db = self.session.observe(SOLO)
        # Then neither measurement falls back to the personal database or a partial total.
        for result in (missing_edge, missing_db):
            self.assertEqual("unverified", result["routing"])
            self.assertIsNone(result["tokens"])
            self.assertIsNone(result["cost_usd"])
            self.assertTrue(result["accounting_error"])
