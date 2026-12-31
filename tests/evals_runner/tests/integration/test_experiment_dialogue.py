"""Use the real terminal protocol and the private decision ledger without live clients."""

from contextlib import redirect_stderr
import io
import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

from infrastructure.experiment_dialogue import Dialogue
from interfaces.experiment import respond


class OperatorDialogue(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.policy = {"responder": "operator", "max_revisions": 1}
        self.started = time.monotonic()
        self.deadline = self.started + 20
        self.questions = ["How should replay behave?"]
        self.reply = {"kind": "business", "ref": "first", "answer": "Return refunded.", "source": "TASK.md"}

    def test_operator_answer_is_saved_before_revision_and_the_cap_stops_new_prompts(self):
        # Given one authorized decision and a terminal controlled by the named responder.
        with tempfile.TemporaryFile(mode="w+") as stream, patch("sys.stdin", stream), redirect_stderr(io.StringIO()) as out:
            stream.write(json.dumps(self.reply) + "\n")
            stream.seek(0)
            dialogue = Dialogue(self.root, self.policy, respond, {}, self.started)
            # When the operator responds, then both the original and the admitted answer are already on disk.
            instruction = dialogue.clarify("first", self.questions, self.deadline)
            self.assertIn(self.questions[0], out.getvalue())
            self.assertIn(self.questions[0], instruction)
            self.assertIn(self.reply["answer"], instruction)
            original, answer = json.loads(dialogue.path.read_text())["events"]
            self.assertEqual(self.questions, original["questions"])
            self.assertEqual(self.reply["source"], answer["source"])
            self.assertEqual(answer["wait_seconds"], dialogue.wait)
            # When another question arrives, then it is retained without another terminal interaction.
            self.assertIsNone(dialogue.clarify("second", ["Another question?"], self.deadline))
            self.assertNotIn("Another question?", out.getvalue())
            self.assertEqual("second", dialogue.summary()["events"][-1]["ref"])

    def test_contextual_answer_keeps_the_exact_question_set_and_respects_the_native_limit(self):
        # Given a short answer whose meaning depends on its original options.
        reply = dict(self.reply, answer="The second option.")
        dialogue = Dialogue(self.root, self.policy, lambda *_: reply, {}, self.started)
        questions = ["Return paid or refunded?", "Change the balance or preserve it?"]
        # When forming owner instructions for later roles, then include the verbatim questions.
        instruction = dialogue.clarify("first", questions, self.deadline)
        self.assertEqual(questions, json.loads(instruction.removeprefix("Business decision: "))["questions"])
        # And a larger set cannot be truncated to fit a revision.
        other = self.root / "other"
        other.mkdir()
        dialogue = Dialogue(other, self.policy, lambda *_: reply, {}, self.started)
        self.assertIsNone(dialogue.clarify("first", ["x" * 4000] * 4, self.deadline))
        self.assertEqual(0, dialogue.revisions)

    def test_missing_evidence_and_unrecognized_answers_never_supply_instructions(self):
        # Given a native guidance issue and an operator declining to classify it as a business decision.
        for reply in ("", "not JSON", json.dumps(dict(self.reply, kind="missing_evidence"))):
            with self.subTest(reply=reply), tempfile.TemporaryFile(mode="w+") as stream:
                stream.write(reply + "\n")
                stream.seek(0)
                dialogue = Dialogue(self.root, self.policy, respond, {}, self.started)
                # When handling the reply, then no revision or reusable decision is authorized.
                with patch("sys.stdin", stream), redirect_stderr(io.StringIO()):
                    self.assertIsNone(dialogue.clarify("first", ["Missing evidence"], self.deadline))
                self.assertEqual("unanswered", dialogue.events[-1]["state"])
                self.assertEqual({}, dialogue.answers)

    def test_expired_attempt_cannot_even_use_a_cached_decision(self):
        # Given an answer already recorded by another arm.
        answers = {}
        first = Dialogue(self.root, self.policy, lambda *_: self.reply, answers, self.started)
        first.clarify("first", self.questions, self.deadline)
        second = self.root / "second"
        second.mkdir()
        # When time has expired, then stop without a prompt or revision.
        dialogue = Dialogue(second, self.policy, self.fail, answers, self.started)
        self.assertIsNone(dialogue.clarify("next", self.questions, self.started))
        self.assertEqual(0, dialogue.revisions)
