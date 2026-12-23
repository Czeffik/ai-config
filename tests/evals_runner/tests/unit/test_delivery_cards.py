import copy
import importlib.util
import unittest
from pathlib import Path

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


if __name__ == "__main__":
    unittest.main()
