"""Keep operator decisions private and durable before starting each revision."""

import time

from domain.experiment_planning import business_decision, valid_questions
from infrastructure.artifacts import file_digest
from infrastructure.experiment_store import atomic, encode


class Dialogue:
    def __init__(self, directory, policy, respond, answers, started):
        self.path = directory / "decisions.json"
        self.policy = policy
        self.respond = respond
        self.answers = answers
        self.started = started
        self.events = []
        self.wait = 0.0
        self.revisions = 0

    def record(self, state, ref, **facts):
        self.events.append({"state": state, "ref": ref, "elapsed_seconds": time.monotonic() - self.started, **facts})
        ledger = {"version": 1, "responder": self.policy["responder"], "events": self.events}
        atomic(self.path, encode(ledger))

    def clarify(self, ref, questions, deadline, *, starts=None):
        if not valid_questions(questions):
            return None
        self.record("needs_decision", ref, questions=questions, starts=starts)
        if self.revisions >= self.policy["max_revisions"] or time.monotonic() >= deadline:
            return None
        key = tuple(questions)
        reused = key in self.answers
        elapsed = 0.0
        decision = self.answers.get(key)
        if not reused:
            before = time.monotonic()
            reply = self.respond(ref, questions, deadline)
            elapsed = time.monotonic() - before
            self.wait += elapsed
            decision = business_decision(reply, ref)
        instruction = decision.instruction(questions) if decision else None
        if not instruction or time.monotonic() >= deadline:
            self.record("unanswered", ref, wait_seconds=elapsed)
            return None
        self.record("answered", ref, kind="business", answer=decision.answer, source=decision.source,
                    wait_seconds=elapsed, reused=reused)
        self.answers[key] = decision
        self.revisions += 1
        return instruction

    def summary(self):
        # The report can be inspected without reproducing participant or operator text.
        fields = ("state", "ref", "elapsed_seconds", "reviewer", "actor", "reused", "wait_seconds", "starts")
        return {"sha256": file_digest(self.path), "revisions": self.revisions,
                "events": [{key: event[key] for key in fields if key in event}
                           for event in self.events]}
