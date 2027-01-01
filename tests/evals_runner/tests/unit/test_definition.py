import unittest

from domain.definition import resolve
from domain.experiment import expand_block
from fixtures.definition import example


class DefinitionTest(unittest.TestCase):
    def test_one_original_by_default_and_independent_rotations_per_task_and_block(self):
        # Given one task and executor.
        definition = example()
        # When expanding the single block, then it owns one original without retries.
        config, = resolve(definition)
        self.assertEqual(1, expand_block(config)["max_attempts"])
        self.assertEqual("check", config["graders"][0]["name"])
        # Given a second task and block with overlapping names, two rounds and explicit retries.
        definition["tasks"].append(dict(definition["tasks"][0], name="other"))
        block = definition["executors"][0]
        block["tasks"].append("other")
        block["variants"].append({"name": "second", "adapter": "rules"})
        definition["executors"].append(dict(block, name="another", start=1))
        definition["graders"][0]["tasks"].append("other")
        definition["execution"].update(rounds=2, retry={"limit": 1, "on": ["timeout"]})
        # When expanding, then the same local names never share an identity or denominator.
        plans = [expand_block(config) for config in resolve(definition)]
        entries = [e for plan in plans for e in plan["matrix"]]
        self.assertEqual(16, len({(e["task"], e["block"], e["id"]) for e in entries}))
        self.assertEqual(32, sum(p["max_attempts"] for p in plans))
        self.assertEqual(["one", "second", "second", "one"], [e["variant"] for e in plans[0]["matrix"]])
        self.assertEqual({"project"}, {e["input"] for e in entries})

    def test_invalid_or_unsupported_definitions_are_rejected_before_resolution(self):
        # Given an otherwise supported definition.
        for change in (
            lambda d: d.update(version=True), lambda d: d.update(tasks=[]),
            lambda d: d["tasks"].append(d["tasks"][0]), lambda d: d["tasks"][0].update(prompt=" "),
            lambda d: d["execution"].update(rounds=False), lambda d: d["execution"].update(rounds=0),
            lambda d: d["executors"][0].update(tasks=["missing"]),
            lambda d: d["graders"][0].update(tasks=["missing"]),
            lambda d: d["graders"].append(d["graders"][0]),
            lambda d: d["graders"][0].update(builtin="wallet"),
            lambda d: d["graders"][0].update(range=[1, 1]),
            lambda d: d["reporting"].update(baseline={"work": "missing"}),
            lambda d: d["tasks"][0]["environment"].update(network=True),
            lambda d: d["executors"][0]["variants"][0].update(adapter="task", parallelism=1),
        ):
            definition = example()
            change(definition)
            # When validating the entire definition, then no partial plan is returned.
            with self.subTest(definition=definition), self.assertRaises(ValueError):
                resolve(definition)

    def test_unsupported_named_inputs_are_never_silently_discarded(self):
        # Given one task requiring an unsupported source or a second repository.
        for kind in ("git", "website"):
            definition = example()
            inputs = definition["tasks"][0]["inputs"]
            extra = dict(inputs[0], type=kind, name="extra")
            if kind == "git":
                inputs.append(extra)
            else:
                inputs[:] = [extra]
            # When validating, then identify the rejected input without opening it.
            with self.assertRaisesRegex(ValueError, f"extra.*{kind}"):
                resolve(definition)
