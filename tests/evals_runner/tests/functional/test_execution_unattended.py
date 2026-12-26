"""Exercise the local delivery loop across a stopped and resumed coordinator."""
import json
from pathlib import Path
import runpy
import sqlite3
import subprocess
import sys
import tempfile
import unittest

EVALUATOR = Path(__file__).resolve().parents[2]
if __package__ is None:
    sys.path.insert(0, str(EVALUATOR / "src"))

FIXTURE = runpy.run_path(str(EVALUATOR / "tests/unit/test_execution_loop.py"))
FakeGit = FIXTURE["FakeGit"]
initialize = FIXTURE["initialize"]
state = FIXTURE["state"]
drain = FIXTURE["drain"]
answer_question = FIXTURE["answer_question"]
SCRIPT = Path(__file__).resolve()


def actor():
    request = json.load(sys.stdin)
    card, role = request["card"]["id"], request["role"]
    worktree = Path(request["working_directory"])
    if role == "reviewer":
        outcome, result = "review", {"evidence": "independent simulated review"}
    elif card == "A" and not request["required_inputs"]["decisions"]:
        outcome, result = "blocker", {"id": "refund", "question": "Refund policy?",
            "consequence": "A and B wait", "recommendation": "Refund", "attempt": "A-1",
            "output": "preserved A output", "affected_ids": ["A"]}
    else:
        if card == "A":
            assert request["required_inputs"]["decisions"][0]["answer"] == "Refund approved"
            (worktree / "refund.py").write_text(
                "def refund(amount_cents, already_refunded_cents):\n"
                "    return amount_cents - already_refunded_cents\n"
            )
        elif card == "B":
            predecessors = request["required_inputs"]["predecessors"]
            assert len(predecessors) == 1 and predecessors[0]["card"] == "A"
            (worktree / "history.py").write_text(
                "import json\n"
                "from pathlib import Path\n"
                "from refund import refund\n"
                "transaction = {'id': 'txn-42', 'amount_cents': 12500, "
                "'already_refunded_cents': 2500}\n"
                "transaction['refund_cents'] = refund(transaction['amount_cents'], "
                "transaction['already_refunded_cents'])\n"
                "Path('history.json').write_text(json.dumps([transaction]))\n"
            )
            subprocess.run([sys.executable, "-B", "history.py"], cwd=worktree, check=True)
        else:
            (worktree / "independent").write_text("independent work\n")
        outcome, result = "diff", {"evidence": "simulated diff"}
    print(json.dumps({"outcome": outcome, "result": result, "model": None, "cost": None}))


def arguments(git):
    return dict(ident="run", driver=git, client=[sys.executable, str(SCRIPT), "--actor"],
                timeout_seconds=2, max_output_bytes=4096, max_actions=10,
                notification_limit=2, max_corrections=1)


def resume(work):
    """Reconstruct the Git observer and reconnect to durable state in a new process."""
    git = FakeGit.__new__(FakeGit)
    git.path = Path(work)
    git.env = git.isolated_environment()
    git.repo = git.path / "repo"
    git.worker = None
    git.checked = []
    git.reviews = []
    with sqlite3.connect(str(git.path / "run.sqlite")) as db:
        waiting = drain(db=db, **arguments(git))
        questions = state.saved_run(db, "run")["open_questions"]
        answer_question(db=db, ident="run", driver=git, question_id="refund", generation=1,
                        answer="Refund approved", disposition="clarification")
        finished = drain(db=db, **arguments(git))
        run = state.saved_run(db, "run")
        head = git.git("rev-parse", "HEAD")
        with db:
            state.execute(db, "verify", [head, "local simulated final review passed"], git.context())
        with db:
            state.execute(db, "ready", [head, "local simulated walkthrough"], git.context())
        ready = state.saved_run(db, "run")
        final_wait = drain(db=db, **arguments(git))
        print(json.dumps(dict(waiting=waiting, questions=questions, finished=finished,
                              checked=git.checked, reviews=git.reviews, run=run,
                              head=head, ready=ready, final_wait=final_wait)))


class UnattendedDelivery(unittest.TestCase):
    def test_blocked_refund_resumes_after_clarification_and_prepares_one_head(self):
        # Given an approved local A -> B plan and independent C in disposable Git worktrees.
        with tempfile.TemporaryDirectory() as work:
            database = str(Path(work) / "run.sqlite")
            git = FakeGit(work)
            base = git.head
            with sqlite3.connect(database) as db:
                ref = initialize(db, git, {"A": ["refund.py"], "B": ["history.py", "history.json"],
                                           "C": ["independent"]})
                # When A asks a question and independent C finishes.
                first = drain(db=db, **arguments(git))
                saved = state.saved_run(db, "run")
                self.assertEqual(("wait", 3, 0), (first["status"], first["sessions_started"], first["active_sessions"]))
                self.assertEqual(["C"], state.completed_cards(db, saved, ref))
                self.assertEqual(1, len(saved["open_questions"]))
            db.close()

            # When a fresh coordinator process reconstructs the driver and resumes.
            result = subprocess.run([sys.executable, str(SCRIPT), "--resume", work],
                                    check=True, capture_output=True, text=True, timeout=30)
            observed = json.loads(result.stdout)
            self.assertEqual((0, 0), (observed["waiting"]["sessions_started"], observed["waiting"]["active_sessions"]))
            self.assertEqual(["Refund policy?"], [q["question"] for q in observed["questions"]])
            self.assertEqual(("stopped", "final verification requires manual action", 4, 0),
                             tuple(observed["finished"][key] for key in ("status", "reason", "sessions_started", "active_sessions")))
            self.assertEqual(["A", "B"], observed["checked"])
            self.assertEqual(["A", "B"], observed["reviews"])
            self.assertEqual([], observed["run"].get("open_questions", []))
            self.assertEqual([{"id": "txn-42", "amount_cents": 12500,
                               "already_refunded_cents": 2500, "refund_cents": 10000}],
                             json.loads((git.repo / "history.json").read_text()))
            calculation = subprocess.run([sys.executable, "-c",
                "from refund import refund; print(refund(12500, 2500))"],
                cwd=git.repo, check=True, capture_output=True, text=True)
            self.assertEqual("10000", calculation.stdout.strip())
            self.assertEqual("independent work\n", (git.repo / "independent").read_text())
            with sqlite3.connect(database) as db:
                saved = state.saved_run(db, "run")
                self.assertEqual({"A", "B", "C"}, set(state.completed_cards(db, saved, ref)))
                attempts = db.execute("SELECT card, generation, role FROM loop_attempts ORDER BY rowid").fetchall()
                self.assertEqual([("A", 1, "implementer"), ("C", 1, "implementer"), ("C", 1, "reviewer"),
                                  ("A", 2, "implementer"), ("A", 2, "reviewer"),
                                  ("B", 1, "implementer"), ("B", 1, "reviewer")], attempts)
                events = [json.loads(row[0]) for row in db.execute("SELECT payload FROM events ORDER BY rowid")]
                self.assertEqual(1, sum(event["action"] == "report-question" for event in events))
                self.assertEqual(3, len(saved["receipts"]))
            commits = git.git("rev-list", "--reverse", f"{base}..HEAD").splitlines()
            self.assertEqual(3, len(commits))
            self.assertEqual([["independent"], ["refund.py"], ["history.json", "history.py"]],
                             [git.git("diff-tree", "--no-commit-id", "--name-only", "-r", commit).splitlines()
                              for commit in commits])
            self.assertEqual("READY_FOR_HUMAN_REVIEW", observed["ready"]["state"])
            self.assertEqual(observed["head"], observed["ready"]["head"])
            self.assertEqual(observed["head"], git.git("rev-parse", "HEAD"))
            self.assertEqual("human acceptance", observed["final_wait"]["reason"])
            self.assertEqual(0, observed["final_wait"]["active_sessions"])
            # A new commit invalidates the previously prepared handoff.
            (git.repo / "unexpected").write_text("changed\n")
            git.git("add", "unexpected")
            git.git("commit", "-qm", "unrecorded change")
            with sqlite3.connect(database) as db:
                stale = drain(db=db, **arguments(git))
            self.assertEqual("stopped", stale["status"])
            self.assertEqual("inspect changed integration worktree or HEAD", stale["reason"])
            self.assertEqual(0, stale["sessions_started"])


if __name__ == "__main__":
    if sys.argv[1:] == ["--actor"]:
        actor()
    elif len(sys.argv) == 3 and sys.argv[1] == "--resume":
        resume(sys.argv[2])
    else:
        unittest.main()
