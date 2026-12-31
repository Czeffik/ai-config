"""Eligibility for Wallet skills plan review and authorization."""

from dataclasses import dataclass

from domain.parsing import parse_answer


@dataclass(frozen=True)
class Draft:
    state: str
    plan: str = ""
    questions: tuple[str, ...] = ()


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
