"""Check that team costs and missing measurements survive collection."""

import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from infrastructure.account_usage import reconciled_tokens, summarize


class TeamAccounting(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        self.db = self.directory / "sessions.sqlite"
        self.meta = {"case": "routing", "requested_model": "gpt-6-luna", "provider": "other"}
        (self.directory / "run.json").write_text(json.dumps(self.meta))
        self.usage = {"input_tokens": 30, "cached_input_tokens": 20, "output_tokens": 5,
                      "cache_write_input_tokens": 0}
        self.trace = [{"type": "thread.started", "thread_id": "root-id"},
                      {"type": "turn.completed", "usage": self.usage}]
        self.write_trace()
        with sqlite3.connect(self.db) as db:
            db.execute("CREATE TABLE threads (id, agent_path, model, reasoning_effort, rollout_path, model_provider, created_at_ms)")
            db.execute("CREATE TABLE thread_spawn_edges (parent_thread_id, child_thread_id)")
            db.execute("INSERT INTO thread_spawn_edges VALUES ('root-id', 'child-id')")
            for i, (thread, role) in enumerate((("root-id", None), ("child-id", "/root/reviewer"))):
                path = self.directory / thread
                model = self.meta["requested_model"]
                records = [
                    {"type": "turn_context", "payload": {"turn_id": thread, "model": model}},
                    {"type": "token_usage_record", "payload": {
                        "thread_id": thread, "session_id": "root-id", "response_id": thread,
                        "turn_id": thread, "usage": self.usage, "thread_token_usage": self.usage}},
                ]
                path.write_text("".join(json.dumps(record) + "\n" for record in records))
                db.execute("INSERT INTO threads VALUES (?, ?, ?, 'low', ?, 'other', ?)",
                           (thread, role, model, str(path), i))

    def write_trace(self):
        (self.directory / "trace.jsonl").write_text("".join(json.dumps(e) + "\n" for e in self.trace))

    def test_partial_or_absent_team_counters_do_not_become_a_saving(self):
        # Given two verified sessions.
        roles = summarize(self.directory, self.db)["roles"]
        # When summing a whole team, then cached input is counted exactly once.
        self.assertEqual(70, reconciled_tokens(roles))
        # When any session is incomplete or there is no session, then totals are unavailable.
        self.assertIsNone(reconciled_tokens([*roles, {"output": 0}]))
        self.assertIsNone(reconciled_tokens([]))

    def test_other_provider_needs_its_own_rates_even_for_a_known_model_id(self):
        # Given a different provider using a familiar OpenAI model identifier.
        # When its rate card is unavailable.
        unpriced = summarize(self.directory, self.db)
        # Then keep the actual team, effort and usage without guessing its cost.
        self.assertIsNone(unpriced["cost_usd"])
        self.assertTrue(unpriced["accounting_error"])
        self.assertEqual([(row["actual_provider"], row["effort"], row["cached_input"])
                          for row in unpriced["roles"]], [("other", "low", 20)] * 2)

        # When the rate card for this provider is supplied.
        rates = self.directory / "prices.json"
        rates.write_text(json.dumps({"other": {"basis": "fixture rates", "rates": {
            "gpt-6-luna": {"uncached_input": "1", "cached_input": "0.1", "output": "2"}}}}))
        priced = summarize(self.directory, self.db, rates)
        # Then both roles contribute to the total and the applied rates remain auditable.
        self.assertIsNone(priced["accounting_error"])
        self.assertEqual(float(priced["cost_usd"]), 44 / 1_000_000)
        self.assertEqual(priced["price_basis"], "fixture rates")
        self.assertEqual(priced["rates_usd_per_million"]["gpt-6-luna"]["output"], "2")

    def test_missing_child_cannot_be_priced_as_a_complete_team(self):
        # Given a trace that references an additional child outside the database tree.
        self.trace.insert(1, {"item": {"receiver_thread_ids": ["missing"]}})
        self.write_trace()
        # When the receipt is collected.
        result = summarize(self.directory, self.db)
        # Then the error survives along with the observed model and effort.
        self.assertIsNone(result["cost_usd"])
        self.assertIn("child", result["accounting_error"])
        self.assertEqual(len(result["roles"]), 2)

    def record_spawn(self, output):
        path = self.directory / "root-id"
        launch = {"type": "function_call", "name": "spawn_agent", "call_id": "spawn"}
        receipt = {"type": "function_call_output", "call_id": "spawn", "output": output}
        with path.open("a") as stream:
            for entry in (launch, receipt):
                stream.write(json.dumps({"type": "response_item", "payload": entry}) + "\n")

    def test_child_launch_confirmed_only_in_the_parent_rollout(self):
        # Given an unlinked child whose launch is missing from the short CLI trace.
        self.record_spawn(json.dumps({"task_name": "/root/missing"}))
        # When the parent usage is reconciled.
        result = summarize(self.directory, self.db)
        # Then a missing child receipt prevents reporting the known subtotal as the full cost.
        self.assertIsNone(result["cost_usd"])
        self.assertIn("launched child", result["accounting_error"])

    def test_rejected_launch_does_not_count_as_a_running_child(self):
        # Given an attempted launch that the client declined.
        self.record_spawn("agent thread limit reached")
        rates = self.directory / "rates.json"
        rates.write_text(json.dumps({"other": {"basis": "fixture", "rates": {
            "gpt-6-luna": {"uncached_input": 1, "cached_input": 1, "output": 1}}}}))
        # When accounting runs for the two actual participants.
        result = summarize(self.directory, self.db, rates)
        # Then the complete measured usage can still be priced.
        self.assertIsNone(result["accounting_error"])
        self.assertEqual("0.000070", result["cost_usd"])
