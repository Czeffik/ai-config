"""Eligibility for Wallet operator decisions, plan review and authorization."""

from dataclasses import dataclass
import json

from domain.parsing import parse_answer


@dataclass(frozen=True)
class Draft:
    state: str
    plan: str = ""
    questions: tuple[str, ...] = ()


@dataclass(frozen=True)
class Decision:
    answer: str
    source: str

    def instruction(self, questions):
        # Native role inputs retain instructions after the next draft replaces the question plan.
        text = "Business decision: " + json.dumps({"questions": questions, "answer": self.answer, "source": self.source})
        return text if len(text) <= 16000 else None


def business_decision(reply, ref):
    if (not isinstance(reply, dict) or set(reply) != {"ref", "kind", "answer", "source"}
            or reply["ref"] != ref or reply["kind"] != "business"):
        return None
    for key, limit in (("answer", 4000), ("source", 512)):
        text = reply[key]
        if not isinstance(text, str) or not text.strip() or len(text) > limit or not text.isprintable():
            return None
    return Decision(reply["answer"], reply["source"])


def valid_questions(questions):
    return (isinstance(questions, list) and 0 < len(questions) <= 20
            and all(isinstance(q, str) and q.strip() and len(q) <= 4000 for q in questions))


def planning_state(answer):
    try:
        draft = parse_answer(answer)
    except ValueError:
        return Draft("blocked")
    if set(draft) != {"status", "plan", "questions", "blocking"} or not isinstance(draft["plan"], str):
        return Draft("blocked")
    if draft["status"] == "review_failed":
        return Draft("review_failed")
    if draft["blocking"] != []:
        return Draft("blocked")
    if draft["status"] == "needs_decision" and valid_questions(draft["questions"]):
        return Draft("needs_decision", questions=tuple(draft["questions"]))
    if draft["status"] == "candidate" and draft["questions"] == [] and draft["plan"].strip():
        return Draft("candidate", plan=draft["plan"])
    return Draft("blocked")


def reviewed_state(answer, reference, reviewer, authors):
    try:
        review = parse_answer(answer)
    except ValueError:
        return "review_failed"
    if (not reviewer or not authors or reviewer in authors
            or set(review) != {"ref", "verdict", "blocking", "summary"}
            or review["ref"] != reference or review["verdict"] != "pass" or review["blocking"] != []
            or not isinstance(review["summary"], str) or not review["summary"].strip()):
        return "review_failed"
    return "ready_for_approval"
