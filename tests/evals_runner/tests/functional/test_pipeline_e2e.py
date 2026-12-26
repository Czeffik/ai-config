"""Exercise the delivery CLI against disposable Git worktrees and offline actors."""

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
import uuid


if __package__ is None:
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src"))

from infrastructure.legacy_runtime import FIXTURE, verified_file


RUNNER = verified_file("bin/ai-runner")
DOCKER_STUB = r'''import csv
import os
import sys

args = sys.argv[1:]
assert "--pull=never" in args and "--read-only" in args
assert args[args.index("--network") + 1] == "none"
for index, option in enumerate(args):
    if option == "-e":
        key, value = args[index + 1].split("=", 1)
        os.environ[key] = value
mount = next(value for value in args if value.startswith("type=bind,"))
fields = next(csv.reader([mount]))
source = next(field.removeprefix("src=") for field in fields if field.startswith("src="))
sys.argv = args[args.index("/runner/state.py"):]
program = open(source).read()
assert '"/state/runs.sqlite3"' in program
exec(program.replace('"/state/runs.sqlite3"', repr(os.environ["AI_DELIVERY_E2E_STATE"])))
'''


class DeliveryPipelineEndToEnd(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="delivery-e2e-")
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name).resolve()
        self.primary = self.base / "primary"
        self.primary.mkdir()
        self.git(self.primary, "init", "-q", "-b", "main")
        self.git(self.primary, "config", "user.name", "E2E Fixture")
        self.git(self.primary, "config", "user.email", "e2e@example.invalid")
        (self.primary / "README.md").write_text("Fixture repository\n")
        self.git(self.primary, "add", "README.md")
        self.git(self.primary, "commit", "-qm", "Initial fixture")

        self.ids = ("pipeline-one", "pipeline-two")
        self.checkouts = {i: self.base / "work trees" / ("delivery-" + i) / "primary" for i in self.ids}

        # A dirty primary checkout must not influence the linked delivery worktrees.
        (self.primary / "unrelated.txt").write_text("Keep this primary-only change.\n")
        self.state_root = self.base / "runs.sqlite3"
        self.docker_dir = self.base / "bin"
        self.docker_dir.mkdir()
        docker = self.docker_dir / "docker"
        codex = self.docker_dir / "codex"
        codex.write_text(f"#!{sys.executable}\nimport sys, json\nprint(json.dumps(sys.argv[1:]))\n")
        codex.chmod(0o755)
        self.environment = os.environ.copy()
        self.environment["PATH"] = str(self.docker_dir) + os.pathsep + self.environment["PATH"]
        self.environment["AI_RUNNER_WORKTREES"] = str(self.base / "work trees")
        self.environment["AI_DELIVERY_VOLUME"] = "test-runner"
        self.volume = None
        if os.environ.get("AI_DELIVERY_E2E_DOCKER") != "1":
            docker.write_text(f"#!{sys.executable}\n" + DOCKER_STUB)
            docker.chmod(0o755)
            self.environment["AI_DELIVERY_E2E_STATE"] = str(self.state_root)
        else:
            self.configure_real_docker()

    def configure_real_docker(self):
        self.assertTrue(shutil.which("docker"), "AI_DELIVERY_E2E_DOCKER=1 but Docker is unavailable")
        self.assertEqual(0, subprocess.run(["docker", "info"], capture_output=True).returncode,
                         "AI_DELIVERY_E2E_DOCKER=1 but the Docker daemon is unavailable")
        self.volume = "ai-config-delivery-e2e-" + uuid.uuid4().hex
        created = subprocess.run(["docker", "volume", "create", self.volume], capture_output=True, text=True)
        self.assertEqual(0, created.returncode, created.stderr)
        self.addCleanup(self.remove_test_volume)
        self.environment["AI_DELIVERY_VOLUME"] = self.volume

    def remove_test_volume(self):
        if self.volume:
            removed = subprocess.run(["docker", "volume", "rm", self.volume], capture_output=True, text=True)
            self.assertEqual(0, removed.returncode, removed.stderr)

    @staticmethod
    def git(directory, *args):
        return subprocess.run(["git", *map(str, args)], cwd=directory, check=True,
                              capture_output=True, text=True).stdout.strip()

    def command(self, ident, action, *args, succeeds=True, input_text=None):
        location = self.primary if action in ("list", "start", "status", "resume", "compare") else self.checkouts[ident]
        result = subprocess.run([str(RUNNER), "--json", action, *([] if action == "list" else [ident]),
                                 *map(str, args)], cwd=location,
                                env=self.environment, capture_output=True, text=True, timeout=30, input=input_text)
        if succeeds:
            self.assertEqual(0, result.returncode, f"{action} failed:\n{result.stdout}\n{result.stderr}")
            if action == "save-plan":
                return result.stdout.strip()
            try:
                return json.loads(result.stdout)
            except json.JSONDecodeError as error:
                self.fail(f"{action} did not return JSON: {error}\n{result.stdout}\n{result.stderr}")
        self.assertNotEqual(0, result.returncode, f"{action} unexpectedly succeeded: {result.stdout}")
        return result

    def stage_plan(self, ident, suffix=""):
        checkout = self.checkouts[ident]
        plan = dict(repository=str(checkout), base=self.git(checkout, "rev-parse", "HEAD"),
                    goal="Refunds with quotes: 'yes' and \"no\"\nSecond line" + suffix,
                    constraints=["Preserve refund records"], acceptance=["Accept valid refunds"],
                    tasks=[dict(id="refund", depends_on=[], outcome="Implement refunds",
                                allowed_paths=["refund.py"],
                                checks=[dict(command="python test_refund.py", expected="Pass")])])
        return self.command(ident, "save-plan", input_text=json.dumps(plan))

    def test_registration_fingerprints_relocated_launcher_but_not_future_package(self):
        # Given a committed disposable configuration and a future application package.
        config = self.base / "config checkout"
        (config / "bin").mkdir(parents=True)
        shutil.copy2(RUNNER, config / "bin/ai-runner")
        shutil.copytree(FIXTURE / "skills/deliver-task", config / "skills/deliver-task")
        (config / "ai-runner").mkdir()
        (config / "ai-runner/package.json").write_text("{}\n")
        self.git(config, "init", "-q", "-b", "main")
        self.git(config, "config", "user.name", "E2E Fixture")
        self.git(config, "config", "user.email", "e2e@example.invalid")
        self.git(config, "add", ".")
        self.git(config, "commit", "-qm", "Configuration")
        revision = self.git(config, "rev-parse", "HEAD")
        runner = config / "bin/ai-runner"
        launcher = runner.read_text()

        for index, (entry, change, expected) in enumerate((
                ("start", "clean", revision),
                ("init", "unstaged launcher", revision + "+unverified"),
                ("start", "staged launcher", revision + "+unverified"),
                ("init", "future package", revision),
                ("start", "future untracked", revision),
                ("adapter", "dirty skill", revision + "+unverified"))):
            with self.subTest(entry=entry, change=change):
                self.git(config, "reset", "--hard", "-q", "HEAD")
                untracked = config / "ai-runner/new.txt"
                if untracked.exists():
                    untracked.unlink()
                # When registering through either public entry with a changed input.
                if "launcher" in change:
                    runner.write_text(launcher + "\n# modified\n")
                    if change.startswith("staged"):
                        self.git(config, "add", "bin/ai-runner")
                elif change == "future package":
                    (config / "ai-runner/package.json").write_text("changed\n")
                elif change == "future untracked":
                    (config / "ai-runner/new.txt").write_text("future\n")
                elif change == "dirty skill":
                    (config / "skills/deliver-task/state.py").write_text(
                        (config / "skills/deliver-task/state.py").read_text() + "\n# changed\n")
                ident = f"fingerprint-{index}"
                if entry == "start":
                    cwd = self.primary
                    args = ["start", ident, "Fixture"]
                else:
                    cwd = self.base / f"integration-{index}"
                    self.git(self.primary, "worktree", "add", "-qb", f"codex/delivery-{ident}", cwd)
                    args = ["init", ident, "Fixture"]
                command = ([str(config / "skills/deliver-task/run.sh"), *args] if entry == "adapter"
                           else [str(runner), "--json", *args])
                result = subprocess.run(command, cwd=cwd,
                                        env=self.environment, capture_output=True, text=True, timeout=30)
                self.assertEqual(0, result.returncode, result.stderr)
                # Then registration records the correct configuration revision.
                self.assertEqual(expected, json.loads(result.stdout)["config_revision"])

    def test_check_uses_text_mode_and_rejects_changed_worker_identity(self):
        # Given a registered worker and the same changes staged for integration.
        ident = self.ids[0]
        self.command(ident, "start", "Refunds")
        ref = self.stage_plan(ident)
        self.command(ident, "plan-review", ref, "reviewer", "reviewed")
        self.command(ident, "approve", ref, "approved")
        checkout = self.checkouts[ident]
        worker = Path(self.command(ident, "assign", "alice", "refund")["claims"][0]["path"])
        for path in (worker, checkout):
            (path / "refund.py").write_text("refund = True\n")
        self.git(checkout, "add", "refund.py")
        tree = self.git(checkout, "write-tree")

        # When HEAD is detached or on a different branch at the same base, checking fails.
        self.git(worker, "checkout", "--detach", "-q")
        rejected = self.command(ident, "check", "refund", tree, "passed", succeeds=False)
        self.assertIn("Detached worker", rejected.stderr)
        self.git(worker, "checkout", "-qb", "wrong-worker")
        rejected = self.command(ident, "check", "refund", tree, "passed", succeeds=False)
        self.assertIn("Wrong worker branch", rejected.stderr)

        # A worker commit also changes the claim base.
        self.git(worker, "checkout", "-q", f"codex/worker-{ident}-alice")
        self.git(worker, "commit", "--allow-empty", "-qm", "Unexpected worker commit")
        rejected = self.command(ident, "check", "refund", tree, "passed", succeeds=False)
        self.assertIn("Worker claim base changed", rejected.stderr)
        self.git(worker, "reset", "--hard", "-q", "HEAD~1")

        # Then the default text interface succeeds with the original identity.
        result = subprocess.run([str(RUNNER), "check", ident, "refund", tree, "passed"],
                                cwd=checkout, env=self.environment, capture_output=True, text=True)
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertNotIn("JSONDecodeError", result.stderr)
        # And checked evidence must be invalidated before a claim is released.
        self.git(checkout, "reset", "-q", "HEAD", "--", "refund.py")
        (checkout / "refund.py").unlink()
        rejected = self.command(ident, "release-claim", "alice", "stopped", succeeds=False)
        self.assertIn("Fix checked or reviewed work", rejected.stdout + rejected.stderr)
        (checkout / "refund.py").write_text("refund = True\n")
        self.git(checkout, "add", "refund.py")
        self.command(ident, "review", "refund", tree, "reviewer", "reviewed")
        self.git(checkout, "reset", "-q", "HEAD", "--", "refund.py")
        (checkout / "refund.py").unlink()
        rejected = self.command(ident, "release-claim", "alice", "stopped", succeeds=False)
        self.assertIn("Fix checked or reviewed work", rejected.stdout + rejected.stderr)

    def test_task_ids_match_cli_length_and_status_guides_card_assignment(self):
        # Given a plan whose task ID exceeds the CLI identifier limit.
        ident = self.ids[0]
        self.command(ident, "start", "Refunds")
        checkout = self.checkouts[ident]
        card = dict(id="a" * 65, depends_on=[], outcome="Refunds", allowed_paths=["refund.py"],
                    checks=[dict(command="test", expected="pass")])
        plan = dict(repository=str(checkout), base=self.git(checkout, "rev-parse", "HEAD"),
                    goal="Refunds", constraints=[], acceptance=["Works"], tasks=[card])
        rejected = self.command(ident, "save-plan", input_text=json.dumps(plan), succeeds=False)
        self.assertIn("Invalid task ID", rejected.stdout + rejected.stderr)
        card["id"] = "a" * 64
        ref = self.command(ident, "save-plan", input_text=json.dumps(plan))
        self.command(ident, "plan-review", ref, "reviewer", "reviewed")
        result = self.command(ident, "approve", ref, "approved")
        self.assertIn("NAME CARD", result["next"])

    def test_multi_card_claims_are_atomic_and_interrupted_creation_is_recoverable(self):
        # Given an approved plan with a dependency and an independent card.
        ident = self.ids[0]
        self.command(ident, "start", "Refunds")
        checkout = self.checkouts[ident]
        card = lambda ident, deps: dict(id=ident, depends_on=deps, outcome=ident,
                                       allowed_paths=["shared.py"],
                                       checks=[dict(command="test", expected="pass")])
        plan = dict(repository=str(checkout), base=self.git(checkout, "rev-parse", "HEAD"),
                    goal="Refunds", constraints=[], acceptance=["Works"],
                    tasks=[card("A", []), card("B", ["A"]), card("C", [])])
        ref = self.command(ident, "save-plan", input_text=json.dumps(plan))
        self.command(ident, "plan-review", ref, "reviewer", "reviewed")
        self.command(ident, "approve", ref, "approved")
        rejected = self.command(ident, "assign", "early", "B", succeeds=False)
        self.assertIn("Card is unknown or not ready", rejected.stderr)
        self.assertFalse((self.base / "work trees" / ("worker-" + ident + "-early")).exists())
        def assign(name):
            return subprocess.run([str(RUNNER), "--json", "assign", ident, name, "A"],
                                  cwd=checkout, env=self.environment, capture_output=True, text=True)
        with ThreadPoolExecutor(max_workers=2) as pool:
            attempts = list(pool.map(assign, ["one", "two"]))
        self.assertEqual(1, sum(result.returncode == 0 for result in attempts))
        self.command(ident, "assign", "independent", "C")
        status = self.command(ident, "status")
        self.assertEqual({"A", "C"}, {claim["card"] for claim in status["claims"]})
        self.command(ident, "register-claim", "unknown", "A", checkout, succeeds=False)
        winner = next(claim for claim in status["claims"] if claim["card"] == "A")
        self.command(ident, "register-claim", winner["name"], "A", winner["path"], succeeds=False)

    def test_each_parallel_claim_requires_fresh_check_and_own_review(self):
        # Given two workers started from the same integration commit.
        (self.primary / "README.md").write_text("first\nsecond\nthird\nfourth\nfifth\n")
        self.git(self.primary, "add", "README.md")
        self.git(self.primary, "commit", "--amend", "-qm", "Initial fixture")
        ident = self.ids[0]
        self.command(ident, "start", "Refunds and independent work")
        checkout = self.checkouts[ident]
        base = self.git(checkout, "rev-parse", "HEAD")
        def card(name, deps):
            return dict(id=name, depends_on=deps, outcome=name, allowed_paths=[name],
                        checks=[dict(command="test", expected="pass")])
        plan = dict(repository=str(checkout), base=base, goal="Refunds", constraints=[],
                    acceptance=["Works"], tasks=[card("A", []), card("B", ["A"]), card("C", [])])
        ref = self.command(ident, "save-plan", input_text=json.dumps(plan))
        self.command(ident, "plan-review", ref, "planner", "reviewed")
        self.command(ident, "approve", ref, "approved")
        alice = self.command(ident, "assign", "alice", "A")
        chris = self.command(ident, "assign", "chris", "C")
        alice_path = Path(next(c["path"] for c in alice["claims"] if c["card"] == "A"))
        chris_path = Path(next(c["path"] for c in chris["claims"] if c["card"] == "C"))
        self.command(ident, "block", "A", "Refund decision pending")
        blocked = self.command(ident, "resume")
        self.assertTrue(blocked["blocked"])
        self.assertNotIn("B", blocked["ready"])
        self.assertEqual({"A", "C"}, {claim["card"] for claim in blocked["claims"]})
        (alice_path / "A").write_text("def refund(balance, amount):\n    return balance - amount\n")
        resumed = self.command(ident, "resume")
        self.assertEqual("diff present; writer status unknown", next(c for c in resumed["claims"] if c["card"] == "A")["recovery"])
        self.assertEqual({"A", "C"}, {c["card"] for c in resumed["claims"]})
        (checkout / "A").write_text("def refund(balance, amount):\n    return balance - amount\n")
        self.git(checkout, "add", "A")
        self.command(ident, "check", "A", self.git(checkout, "write-tree"), "blocked", succeeds=False)
        self.git(checkout, "reset", "--hard", "-q", "HEAD")
        self.command(ident, "unblock", "A", "Refund decision settled")
        # When A is checked and reviewed, evidence for C and self-review are rejected.
        (chris_path / "C").write_text("def independent():\n    return True\n")
        (checkout / "C").write_text("def independent():\n    return True\n")
        self.git(checkout, "add", "C")
        wrong_tree = self.git(checkout, "write-tree")
        self.command(ident, "check", "A", wrong_tree, "wrong worker", succeeds=False)
        self.git(checkout, "reset", "--hard", "-q", "HEAD")
        (alice_path / "A").write_text("def refund(balance, amount):\n    return balance - amount\n")
        (checkout / "A").write_text("def refund(balance, amount):\n    return balance - amount\n")
        (alice_path / "README.md").write_text("Alice\nsecond\nthird\nfourth\nfifth\n")
        (checkout / "README.md").write_text("Alice\nsecond\nthird\nfourth\nfifth\n")
        self.git(checkout, "add", "A", "README.md")
        tree_a = self.git(checkout, "write-tree")
        self.command(ident, "check", "A", tree_a, "refund tests passed")
        self.command(ident, "review", "C", tree_a, "reviewer", "wrong card", succeeds=False)
        self.command(ident, "review", "A", tree_a, "alice", "self review", succeeds=False)
        self.command(ident, "review", "A", tree_a, "reviewer", "reviewed")
        self.command(ident, "assign", "bob", "B", succeeds=False)
        self.git(checkout, "commit", "-qm", "Refunds")
        resumed = self.command(ident, "resume")
        self.assertEqual("record reviewed commit", resumed["recovery"]["next"])
        self.assertNotIn("B", resumed["ready"])
        self.assertEqual({"A", "C"}, {c["card"] for c in resumed["claims"]})
        (checkout / "untracked").write_text("interrupt record")
        self.command(ident, "record", succeeds=False)
        self.command(ident, "assign", "bob", "B", succeeds=False)
        (checkout / "untracked").unlink()
        self.command(ident, "record")
        first = self.command(ident, "resume")
        self.assertEqual(["A"], first["recorded"])
        self.assertIn("B", first["ready"])
        self.assertEqual(first, self.command(ident, "resume"))
        if self.volume is None:
            with sqlite3.connect(self.state_root) as db:
                original = db.execute("SELECT payload FROM runs WHERE id=?", (ident,)).fetchone()[0]
                damaged = json.loads(original)
                damaged["receipts"][0]["tree"] = "forged"
                db.execute("UPDATE runs SET payload=? WHERE id=?", (json.dumps(damaged), ident))
            self.command(ident, "resume", succeeds=False)
            with sqlite3.connect(self.state_root) as db:
                damaged = json.loads(original)
                damaged["receipts"] = []
                db.execute("UPDATE runs SET payload=? WHERE id=?", (json.dumps(damaged), ident))
            self.command(ident, "resume", succeeds=False)
            with sqlite3.connect(self.state_root) as db:
                db.execute("UPDATE runs SET payload=? WHERE id=?", (original, ident))
        bob = self.command(ident, "assign", "bob", "B")
        claim_b = next(c for c in bob["claims"] if c["card"] == "B")
        self.assertEqual(self.git(checkout, "rev-parse", "HEAD"), claim_b["head"])
        self.command(ident, "release-claim", "bob", "Stopped before work")
        status = self.command(ident, "status")
        self.assertEqual(["C"], [claim["card"] for claim in status["claims"]])
        self.assertEqual(base, status["claims"][0]["head"])
        receipt = [event for event in status["events"] if event["action"] == "record"][-1]
        self.assertEqual(("A", base, tree_a, ref, "reviewer"),
                         (receipt["claim"]["card"], receipt["previous_head"], receipt["tree"],
                          receipt["ref"], receipt["review"]["reviewer"]))
        self.assertEqual(("A", ref, 1, self.git(checkout, "rev-parse", "HEAD"),
                          "refund tests passed", "reviewed"),
                         (receipt["receipt"]["card"], receipt["receipt"]["ref"],
                          receipt["receipt"]["plan_revision"], receipt["receipt"]["commit"],
                          receipt["receipt"]["check"], receipt["receipt"]["review"]["evidence"]))
        self.command(ident, "record", succeeds=False)
        # Then C must be tested on the combined tree and reviewed under its own claim.
        (chris_path / "README.md").write_text("Conflict\nsecond\nthird\nfourth\nfifth\n")
        (checkout / "C").write_text("def independent():\n    return True\n")
        self.git(checkout, "add", "C")
        conflict = self.command(ident, "check", "C", self.git(checkout, "write-tree"), "conflict", succeeds=False)
        self.assertIn("Cannot compute a clean worker merge", conflict.stderr)
        (chris_path / "README.md").write_text("first\nsecond\nthird\nfourth\nChris\n")
        (checkout / "unrelated").write_text("unrelated\n")
        self.git(checkout, "add", "unrelated")
        unrelated = self.command(ident, "check", "C", self.git(checkout, "write-tree"), "unrelated", succeeds=False)
        self.assertIn("differs from the clean merge", unrelated.stdout + unrelated.stderr)
        self.git(checkout, "reset", "-q", "HEAD", "unrelated")
        (checkout / "unrelated").unlink()
        (chris_path / "C").write_text("def independent():\n    return True\n")
        (checkout / "C").write_text("def independent():\n    return True\n")
        (checkout / "README.md").write_text("Alice\nsecond\nthird\nfourth\nChris\n")
        self.git(checkout, "add", "C", "README.md")
        tree_c = self.git(checkout, "write-tree")
        self.command(ident, "check", "C", tree_a, "stale", succeeds=False)
        self.command(ident, "review", "C", tree_c, "reviewer", "unchecked", succeeds=False)
        self.command(ident, "check", "C", tree_c, "combined tests passed")
        self.command(ident, "review", "C", tree_c, "reviewer", "reviewed combined tree")
        self.git(checkout, "commit", "-qm", "Independent work")
        self.command(ident, "record")
        self.assertEqual([], self.command(ident, "status")["claims"])
        self.command(ident, "record", succeeds=False)
        head_c = self.git(checkout, "rev-parse", "HEAD")
        rejected = self.command(ident, "verify", head_c, "incomplete", succeeds=False)
        self.assertIn("B", rejected.stdout + rejected.stderr)
        self.command(ident, "ready", head_c, "partial delivery", succeeds=False)
        self.command(ident, "accept", head_c, "partial delivery", succeeds=False)
        bob = self.command(ident, "assign", "bob2", "B")
        bob_path = Path(next(c["path"] for c in bob["claims"] if c["card"] == "B"))
        (bob_path / "B").write_text("def record(history, amount):\n    history.append(amount)\n")
        (checkout / "B").write_text("def record(history, amount):\n    history.append(amount)\n")
        self.git(checkout, "add", "B")
        tree_b = self.git(checkout, "write-tree")
        self.command(ident, "check", "B", tree_b, "history tests passed")
        self.command(ident, "review", "B", tree_b, "reviewer", "history reviewed")
        self.git(checkout, "commit", "-qm", "History")
        self.command(ident, "record")
        head_b = self.git(checkout, "rev-parse", "HEAD")
        self.assertTrue(self.command(ident, "resume")["complete"])
        # Exercise the integrated refund, history and independent outputs together.
        subprocess.run([sys.executable, "-B", "-c",
                        "import runpy; "
                        "refund = runpy.run_path('A')['refund']; "
                        "record = runpy.run_path('B')['record']; "
                        "independent = runpy.run_path('C')['independent']; "
                        "history = []; balance = refund(10, 4); record(history, 4); "
                        "assert (balance, history, independent()) == (6, [4], True)"],
                       cwd=checkout, check=True)
        if self.volume is None:
            with sqlite3.connect(self.state_root) as db:
                original = db.execute("SELECT payload FROM runs WHERE id=?", (ident,)).fetchone()[0]
                damaged = json.loads(original)
                damaged["receipts"][0]["ref"] = "another-plan"
                db.execute("UPDATE runs SET payload=? WHERE id=?", (json.dumps(damaged), ident))
            self.command(ident, "verify", head_b, "other plan", succeeds=False)
            with sqlite3.connect(self.state_root) as db:
                damaged = json.loads(original)
                damaged["receipts"][0]["commit"] = head_c
                db.execute("UPDATE runs SET payload=? WHERE id=?", (json.dumps(damaged), ident))
            self.command(ident, "verify", head_b, "other commit", succeeds=False)
            with sqlite3.connect(self.state_root) as db:
                db.execute("UPDATE runs SET payload=? WHERE id=?", (original, ident))
        self.command(ident, "verify", head_c, "stale commit", succeeds=False)
        self.command(ident, "verify", head_b, "all tests passed")
        if self.volume is None:
            with sqlite3.connect(self.state_root) as db:
                rows = db.execute("SELECT rowid, payload FROM events WHERE id=?", (ident,)).fetchall()
                rowid, original_event = next((rowid, payload) for rowid, payload in reversed(rows)
                                             if json.loads(payload)["action"] == "verify")
                damaged = json.loads(original_event)
                damaged["ref"] = "another-plan"
                db.execute("UPDATE events SET payload=? WHERE rowid=?", (json.dumps(damaged), rowid))
            self.command(ident, "ready", head_b, "wrong plan", succeeds=False)
            with sqlite3.connect(self.state_root) as db:
                legacy = json.loads(original_event)
                legacy.pop("ref")
                db.execute("UPDATE events SET payload=? WHERE rowid=?", (json.dumps(legacy), rowid))
            self.command(ident, "ready", head_b, "legacy verification", succeeds=False)
            self.command(ident, "verify", head_b, "integrated checks rerun")
        self.command(ident, "ready", head_c, "stale commit", succeeds=False)
        self.command(ident, "ready", head_b, "Review all changes")
        if self.volume is None:
            with sqlite3.connect(self.state_root) as db:
                rows = db.execute("SELECT rowid, payload FROM events WHERE id=?", (ident,)).fetchall()
                rowid, payload = next((rowid, payload) for rowid, payload in reversed(rows)
                                      if json.loads(payload)["action"] == "ready")
                legacy = json.loads(payload)
                legacy.pop("ref")
                db.execute("UPDATE events SET payload=? WHERE rowid=?", (json.dumps(legacy), rowid))
            self.command(ident, "accept", head_b, "legacy handoff", succeeds=False)
            self.command(ident, "verify", head_b, "integrated checks rerun again")
            self.command(ident, "ready", head_b, "Review refreshed handoff")
        self.command(ident, "accept", head_c, "stale commit", succeeds=False)
        self.command(ident, "fix", "Correct refunds")
        self.command(ident, "block", "A", "Waiting for decision")
        blocked = self.command(ident, "resume")
        self.assertTrue(blocked["blocked"])
        self.assertNotIn("B", blocked["ready"])
        self.command(ident, "unblock", "A", "Decision made")
        correction = self.command(ident, "assign", "alice2", "A")
        self.assertEqual(head_b, next(c["head"] for c in correction["claims"] if c["card"] == "A"))
        self.assertFalse(self.command(ident, "resume")["complete"])
        self.command(ident, "block", "A", "Correction paused")
        self.assertTrue(self.command(ident, "resume")["blocked"])
        self.command(ident, "unblock", "A", "Correction resumed")
        self.command(ident, "release-claim", "alice2", "Stopped correction")
        self.assertFalse(self.command(ident, "resume")["complete"])
        retry = self.command(ident, "assign", "alice3", "A")
        retry_path = Path(next(c["path"] for c in retry["claims"] if c["card"] == "A"))
        (retry_path / "A").write_text("corrected refunds\n")
        (checkout / "A").write_text("corrected refunds\n")
        self.git(checkout, "add", "A")
        correction_tree = self.git(checkout, "write-tree")
        self.command(ident, "check", "A", correction_tree, "corrected tests passed")
        self.command(ident, "review", "A", correction_tree, "reviewer", "correction reviewed")
        self.git(checkout, "commit", "-qm", "Correct refunds")
        self.command(ident, "record")
        final_head = self.git(checkout, "rev-parse", "HEAD")
        self.command(ident, "verify", final_head, "all tests passed")
        self.command(ident, "ready", final_head, "Review corrected changes")
        accepted = self.command(ident, "accept", final_head, "Accepted")
        self.assertEqual(final_head, accepted["head"])

    def test_correction_respects_ancestor_blocks_and_declared_conflicts(self):
        ident = self.ids[0]
        self.command(ident, "start", "Correct dependent work")
        checkout = self.checkouts[ident]
        def card(name, deps, conflicts=()):
            return dict(id=name, depends_on=deps, outcome=name, allowed_paths=["shared"],
                        edit_conflicts=list(conflicts), checks=[dict(command="test", expected="pass")])
        plan = dict(repository=str(checkout), base=self.git(checkout, "rev-parse", "HEAD"),
                    goal="Work", constraints=[], acceptance=["Works"],
                    tasks=[card("X", []), card("A", ["X"], ["C"]), card("C", [])])
        ref = self.command(ident, "save-plan", input_text=json.dumps(plan))
        self.command(ident, "plan-review", ref, "reviewer", "Reviewed")
        self.command(ident, "approve", ref, "Approved")
        for name in ("X", "A"):
            claim = self.command(ident, "assign", "worker" + name, name)["claims"][0]
            (Path(claim["path"]) / name).write_text(name)
            (checkout / name).write_text(name)
            self.git(checkout, "add", name)
            tree = self.git(checkout, "write-tree")
            self.command(ident, "check", name, tree, "Checked")
            self.command(ident, "review", name, tree, "reviewer", "Reviewed")
            self.git(checkout, "commit", "-qm", name)
            self.command(ident, "record")
        self.command(ident, "assign", "chris", "C")
        self.command(ident, "fix", "Correct A")
        self.command(ident, "assign", "conflict", "A", succeeds=False)
        self.command(ident, "release-claim", "chris", "Stopped and preserved")
        self.command(ident, "block", "X", "Pending decision")
        self.command(ident, "assign", "ancestor", "A", succeeds=False)
        self.command(ident, "unblock", "X", "Resolved")
        self.command(ident, "assign", "correction", "A")
        self.command(ident, "assign", "conflict_again", "C", succeeds=False)

    def test_successor_claim_waits_for_predecessor_correction(self):
        ident = self.ids[0]
        self.command(ident, "start", "Refunds and history")
        checkout = self.checkouts[ident]
        def card(name, deps):
            return dict(id=name, depends_on=deps, outcome=name, allowed_paths=["shared"],
                        checks=[dict(command="test", expected="pass")])
        plan = dict(repository=str(checkout), base=self.git(checkout, "rev-parse", "HEAD"),
                    goal="Work", constraints=[], acceptance=["Works"],
                    tasks=[card("A", []), card("B", ["A"]), card("C", ["B"])])
        ref = self.command(ident, "save-plan", input_text=json.dumps(plan))
        self.command(ident, "plan-review", ref, "reviewer", "Reviewed")
        self.command(ident, "approve", ref, "Approved")
        alice = Path(self.command(ident, "assign", "alice", "A")["claims"][0]["path"])
        for path in (alice, checkout):
            (path / "A").write_text("refunds")
        self.git(checkout, "add", "A")
        tree = self.git(checkout, "write-tree")
        self.command(ident, "check", "A", tree, "Checked")
        self.command(ident, "review", "A", tree, "reviewer", "Reviewed")
        self.git(checkout, "commit", "-qm", "A")
        self.command(ident, "record")
        bob = Path(self.command(ident, "assign", "bob", "B")["claims"][0]["path"])
        self.command(ident, "fix", "Correct A")
        claims = self.command(ident, "assign", "alice2", "A")["claims"]
        correction = Path(next(c["path"] for c in claims if c["card"] == "A"))
        for path in (bob, checkout):
            (path / "B").write_text("history")
        self.git(checkout, "add", "B")
        self.command(ident, "check", "B", self.git(checkout, "write-tree"), "Blocked", succeeds=False)
        self.git(checkout, "reset", "--hard", "-q", "HEAD")
        for path in (correction, checkout):
            (path / "A").write_text("corrected refunds")
        self.git(checkout, "add", "A")
        tree = self.git(checkout, "write-tree")
        self.command(ident, "check", "A", tree, "Checked correction")
        self.command(ident, "review", "A", tree, "reviewer", "Reviewed correction")
        self.git(checkout, "commit", "-qm", "Correct A")
        self.command(ident, "record")
        (checkout / "B").write_text("history")
        self.git(checkout, "add", "B")
        tree = self.git(checkout, "write-tree")
        self.command(ident, "check", "B", tree, "Checked history")
        self.command(ident, "review", "B", tree, "reviewer", "Reviewed history")
        self.git(checkout, "commit", "-qm", "History")
        self.command(ident, "record")
        chris = self.command(ident, "assign", "chris", "C")
        chris_path = Path(next(c["path"] for c in chris["claims"] if c["card"] == "C"))
        self.command(ident, "fix", "Correct A again")
        self.command(ident, "assign", "alice3", "A")
        for path in (chris_path, checkout):
            (path / "C").write_text("downstream")
        self.git(checkout, "add", "C")
        self.command(ident, "check", "C", self.git(checkout, "write-tree"), "Blocked", succeeds=False)
        self.git(checkout, "reset", "--hard", "-q", "HEAD")
        self.assertFalse(self.command(ident, "resume")["complete"])

    def test_conflicting_worker_can_restart_after_recorded_card(self):
        # Given two workers modify the same tracked file from one base.
        ident = self.ids[0]
        self.command(ident, "start", "Conflicting work")
        checkout = self.checkouts[ident]
        base = self.git(checkout, "rev-parse", "HEAD")
        def card(name):
            return dict(id=name, depends_on=[], outcome=name, allowed_paths=["README.md"],
                        checks=[dict(command="test", expected="pass")])
        plan = dict(repository=str(checkout), base=base, goal="Work", constraints=[],
                    acceptance=["Works"], tasks=[card("A"), card("C")])
        ref = self.command(ident, "save-plan", input_text=json.dumps(plan))
        self.command(ident, "plan-review", ref, "planner", "reviewed")
        self.command(ident, "approve", ref, "approved")
        alice = Path(self.command(ident, "assign", "alice", "A")["claims"][0]["path"])
        claims = self.command(ident, "assign", "chris", "C")["claims"]
        chris = Path(next(c["path"] for c in claims if c["card"] == "C"))
        (alice / "README.md").write_text("A\n")
        (chris / "README.md").write_text("C\n")
        (checkout / "README.md").write_text("A\n")
        self.git(checkout, "add", "README.md")
        tree = self.git(checkout, "write-tree")
        self.command(ident, "check", "A", tree, "passed")
        self.command(ident, "review", "A", tree, "reviewer", "reviewed")
        self.git(checkout, "commit", "-qm", "Record A")
        self.command(ident, "record")
        # When C conflicts, preserve its work, unstage and release its claim.
        (checkout / "README.md").write_text("combined\n")
        self.git(checkout, "add", "README.md")
        tree = self.git(checkout, "write-tree")
        self.command(ident, "check", "C", tree, "passed", succeeds=False)
        self.command(ident, "release-claim", "chris", "preserved", succeeds=False)
        self.git(checkout, "reset", "-q", "HEAD", "--", "README.md")
        self.command(ident, "release-claim", "chris", "preserved", succeeds=False)
        self.git(checkout, "stash", "push", "-qm", "Preserve attempted integration")
        self.command(ident, "release-claim", "chris", "Stopped and preserved worktree")
        replacement = self.command(ident, "assign", "replacement", "C")
        claim = replacement["claims"][0]
        self.assertEqual(self.git(checkout, "rev-parse", "HEAD"), claim["head"])
        self.assertEqual("C\n", (chris / "README.md").read_text())

    def test_restart_preserves_unregistered_worktree_while_independent_card_completes(self):
        # Given A's claim and worktree survived an interruption before registration.
        ident = self.ids[0]
        self.command(ident, "start", "Refunds and history")
        checkout = self.checkouts[ident]
        base = self.git(checkout, "rev-parse", "HEAD")
        def card(name, deps):
            return dict(id=name, depends_on=deps, outcome=name, allowed_paths=[name],
                        checks=[dict(command="test", expected="pass")])
        plan = dict(repository=str(checkout), base=base, goal="Refunds", constraints=[],
                    acceptance=["Works"], tasks=[card("A", []), card("B", ["A"]), card("C", [])])
        ref = self.command(ident, "save-plan", input_text=json.dumps(plan))
        self.command(ident, "plan-review", ref, "reviewer", "reviewed")
        self.command(ident, "approve", ref, "approved")
        path = self.base / "work trees" / ("worker-" + ident + "-alice") / "primary"
        branch = f"codex/worker-{ident}-alice"
        adapter = FIXTURE / "skills/deliver-task/run.sh"
        claim = subprocess.run([str(adapter), "claim", ident, "alice", "A", str(path)], cwd=checkout,
                               env=self.environment, capture_output=True, text=True)
        self.assertEqual(0, claim.returncode, claim.stderr)
        self.git(checkout, "worktree", "add", "-qb", branch, path, base)
        (path / "A").write_text("preserved refunds")

        # When the coordinator resumes, it preserves A and continues independent C.
        resumed = self.command(ident, "resume")
        self.assertEqual("interrupted preparation", resumed["claims"][0]["recovery"])
        self.assertTrue(resumed["recovery"]["workers"][0]["exists"])
        self.command(ident, "assign", "alice", "A", succeeds=False)
        self.command(ident, "register-claim", "alice", "A", path, succeeds=False)
        chris = self.command(ident, "assign", "chris", "C")
        worker = Path(next(c["path"] for c in chris["claims"] if c["card"] == "C"))
        (worker / "C").write_text("independent")
        (checkout / "C").write_text("independent")
        self.git(checkout, "add", "C")
        tree = self.git(checkout, "write-tree")
        self.command(ident, "check", "C", tree, "passed")
        self.command(ident, "review", "C", tree, "reviewer", "reviewed")
        self.git(checkout, "commit", "-qm", "Independent work")
        self.command(ident, "record")
        self.command(ident, "record", succeeds=False)

        # Then there is one A branch, one new commit, and one C receipt.
        self.assertEqual("preserved refunds", (path / "A").read_text())
        self.assertEqual(base, self.git(path, "rev-parse", "HEAD"))
        self.assertEqual([branch], self.git(checkout, "branch", "--list", branch, "--format=%(refname:short)").splitlines())
        self.assertEqual("1", self.git(checkout, "rev-list", "--count", f"{base}..HEAD"))
        status = self.command(ident, "status")
        self.assertEqual(["C"], [receipt["card"] for receipt in status["receipts"]])
        self.assertEqual(["A"], [claim["card"] for claim in status["claims"]])
        self.assertNotIn("B", self.command(ident, "resume")["ready"])

    def test_resume_marks_failed_worker_status_as_uncertain_and_bounds_changes(self):
        # Given a registered worker with many untracked files.
        ident = self.ids[0]
        self.command(ident, "start", "Refunds")
        ref = self.stage_plan(ident)
        self.command(ident, "plan-review", ref, "reviewer", "reviewed")
        self.command(ident, "approve", ref, "approved")
        claim = self.command(ident, "assign", "alice", "refund")["claims"][0]
        worker = Path(claim["path"])
        for number in range(800):
            (worker / (str(number) + "x" * 180)).touch()
        resumed = self.command(ident, "resume")
        self.assertEqual("diff present; writer status unknown", resumed["claims"][0]["recovery"])
        self.assertIs(resumed["recovery"]["workers"][0]["changes"], True)

        # A failed status observation cannot establish an active clean worker.
        git = shutil.which("git")
        wrapper = self.docker_dir / "git"
        wrapper.write_text(f"#!{sys.executable}\nimport os, sys\n"
                           "if len(sys.argv) > 3 and sys.argv[1] == '-C' and sys.argv[2] == os.environ.get('FAIL_WORKER_STATUS') and sys.argv[3] == 'status': sys.exit(1)\n"
                           f"os.execv({git!r}, [{git!r}, *sys.argv[1:]])\n")
        wrapper.chmod(0o755)
        self.environment["FAIL_WORKER_STATUS"] = str(worker)
        resumed = self.command(ident, "resume")
        self.assertEqual("ownership uncertain", resumed["claims"][0]["recovery"])
        self.assertIsNone(resumed["recovery"]["workers"][0]["changes"])

    def test_interrupted_claim_remains_visible_and_can_be_registered(self):
        # Given a claim persisted before a disposable Git worktree is created.
        ident = self.ids[0]
        self.command(ident, "start", "Refunds")
        checkout = self.checkouts[ident]
        card = dict(id="A", depends_on=[], outcome="Refunds", allowed_paths=["refund.py"],
                    checks=[dict(command="test", expected="pass")])
        plan = dict(repository=str(checkout), base=self.git(checkout, "rev-parse", "HEAD"),
                    goal="Refunds", constraints=[], acceptance=["Works"], tasks=[card])
        ref = self.command(ident, "save-plan", input_text=json.dumps(plan))
        self.command(ident, "plan-review", ref, "reviewer", "reviewed")
        self.command(ident, "approve", ref, "approved")
        path = self.base / "work trees" / ("worker-" + ident + "-recover") / "primary"
        branch = f"codex/worker-{ident}-recover"
        self.git(checkout, "branch", branch)
        self.command(ident, "assign", "recover", "A", succeeds=False)
        self.assertFalse(self.command(ident, "status")["claims"][0]["registered"])
        self.assertFalse(path.exists())
        # The disposable branch is known to have no work; follow the documented recovery.
        self.git(checkout, "branch", "-D", branch)
        self.git(checkout, "worktree", "add", "-qb", branch, path,
                 self.git(checkout, "rev-parse", "HEAD"))
        self.git(checkout, "commit", "--allow-empty", "-qm", "Unrecorded change")
        self.command(ident, "register-claim", "recover", "A", path, succeeds=False)
        self.git(checkout, "reset", "--hard", "HEAD^")
        self.command(ident, "register-claim", "recover", "A", path)
        self.assertTrue(self.command(ident, "status")["claims"][0]["registered"])

    def test_pending_claim_registers_at_original_base_after_another_card_records(self):
        # Given A is assigned and C has a persisted claim without a worktree.
        ident = self.ids[0]
        self.command(ident, "start", "Parallel work")
        checkout = self.checkouts[ident]
        base = self.git(checkout, "rev-parse", "HEAD")
        def card(name):
            return dict(id=name, depends_on=[], outcome=name, allowed_paths=[name],
                        checks=[dict(command="test", expected="pass")])
        plan = dict(repository=str(checkout), base=base, goal="Parallel work", constraints=[],
                    acceptance=["Works"], tasks=[card("A"), card("C")])
        ref = self.command(ident, "save-plan", input_text=json.dumps(plan))
        self.command(ident, "plan-review", ref, "planner", "reviewed")
        self.command(ident, "approve", ref, "approved")
        assigned = self.command(ident, "assign", "alice", "A")
        alice = Path(assigned["claims"][0]["path"])
        pending = self.base / "pending-worker"
        adapter = FIXTURE / "skills" / "deliver-task" / "run.sh"
        result = subprocess.run([str(adapter), "claim", ident, "chris", "C", str(pending)],
                                cwd=checkout, env=self.environment, capture_output=True, text=True)
        self.assertEqual(0, result.returncode, result.stdout + result.stderr)

        # When A is checked, reviewed and recorded, C still prevents verification.
        (alice / "A").write_text("refunds\n")
        (checkout / "A").write_text("refunds\n")
        self.git(checkout, "add", "A")
        tree = self.git(checkout, "write-tree")
        self.command(ident, "check", "A", tree, "passed")
        self.command(ident, "review", "A", tree, "reviewer", "reviewed")
        self.git(checkout, "commit", "-qm", "Record A")
        self.command(ident, "record")
        self.command(ident, "verify", self.git(checkout, "rev-parse", "HEAD"), "passed", succeeds=False)

        # Then the original base is accepted, but a worker at the new HEAD is rejected.
        branch = f"codex/worker-{ident}-chris"
        self.git(checkout, "worktree", "add", "-qb", branch, pending, "HEAD")
        self.command(ident, "register-claim", "chris", "C", pending, succeeds=False)
        self.git(pending, "reset", "--hard", base)
        registered = self.command(ident, "register-claim", "chris", "C", pending)
        self.assertEqual((base, True), (registered["claims"][0]["head"], registered["claims"][0]["registered"]))
        self.command(ident, "verify", self.git(checkout, "rev-parse", "HEAD"), "passed", succeeds=False)

    def test_legacy_single_card_worker_is_recovered_from_persisted_assignment(self):
        # Given a persisted worker event predating claim storage.
        if self.volume:
            self.skipTest("Legacy fixture requires direct access to the disposable state database")
        ident = self.ids[0]
        self.command(ident, "start", "Legacy worker")
        checkout = self.checkouts[ident]
        ref = self.stage_plan(ident)
        self.command(ident, "plan-review", ref, "planner", "reviewed")
        self.command(ident, "approve", ref, "approved")
        worker = self.base / "legacy-worker"
        self.git(checkout, "worktree", "add", "-qb", f"codex/worker-{ident}-legacy", worker, "HEAD")
        self.command(ident, "worker", "legacy", worker)
        with sqlite3.connect(self.state_root) as db:
            run = json.loads(db.execute("SELECT payload FROM runs WHERE id=?", (ident,)).fetchone()[0])
            run.pop("claims")
            db.execute("UPDATE runs SET payload=? WHERE id=?", (json.dumps(run), ident))

        # When its work is checked, the assignment becomes a registered claim.
        (worker / "refund.py").write_text("refund = True\n")
        (checkout / "refund.py").write_text("refund = True\n")
        self.git(checkout, "add", "refund.py")
        tree = self.git(checkout, "write-tree")
        # Both older checked and reviewed checkpoints can restart evidence collection.
        for state in ("CHECKED", "REVIEWED"):
            with sqlite3.connect(self.state_root) as db:
                run = json.loads(db.execute("SELECT payload FROM runs WHERE id=?", (ident,)).fetchone()[0])
                run["state"] = state
                db.execute("UPDATE runs SET payload=? WHERE id=?", (json.dumps(run), ident))
            self.command(ident, "fix", "Refresh legacy check and review")
        checked = self.command(ident, "check", tree, "passed")
        self.assertEqual(("refund", "legacy", True),
                         (checked["claims"][0]["card"], checked["claims"][0]["name"],
                          checked["claims"][0]["registered"]))
        self.command(ident, "review", tree, "reviewer", "reviewed")
        self.git(checkout, "commit", "-qm", "Legacy work")
        self.command(ident, "record")
        self.assertEqual([], self.command(ident, "status")["claims"])

    def test_replan_requires_explicit_release_of_pending_and_registered_claims(self):
        # Given an approved two-card plan with one registered and one pending claim.
        ident = self.ids[0]
        self.command(ident, "start", "Refunds")
        checkout = self.checkouts[ident]
        def card(name):
            return dict(id=name, depends_on=[], outcome=name, allowed_paths=[name],
                        checks=[dict(command="test", expected="pass")])
        plan = dict(repository=str(checkout), base=self.git(checkout, "rev-parse", "HEAD"),
                    goal="Refunds", constraints=[], acceptance=["Works"], tasks=[card("A"), card("C")])
        ref = self.command(ident, "save-plan", input_text=json.dumps(plan))
        self.command(ident, "plan-review", ref, "reviewer", "reviewed")
        self.command(ident, "approve", ref, "approved")
        self.command(ident, "assign", "registered", "A")
        adapter = FIXTURE / "skills" / "deliver-task" / "run.sh"
        pending = self.base / "pending"
        result = subprocess.run([str(adapter), "claim", ident, "pending", "C", str(pending)],
                                cwd=checkout, env=self.environment, capture_output=True, text=True)
        self.assertEqual(0, result.returncode, result.stdout + result.stderr)
        self.command(ident, "replan", "changed scope", succeeds=False)
        self.command(ident, "release-claim", "pending", "Stopped and inspected pending path")
        self.command(ident, "replan", "changed scope", succeeds=False)
        self.command(ident, "release-claim", "registered", "Stopped and inspected worker")
        self.command(ident, "replan", "changed scope")
        status = self.command(ident, "status")
        self.assertEqual([], status["claims"])
        self.assertEqual([], status["workers"])
        self.assertEqual(2, sum(event["action"] == "release-claim" for event in status["events"]))
        self.assertTrue((self.base / "work trees" / ("worker-" + ident + "-registered") / "primary").exists())
        plan["tasks"] = [card("new")]
        ref = self.command(ident, "save-plan", input_text=json.dumps(plan))
        self.command(ident, "plan-review", ref, "reviewer", "reviewed")
        self.command(ident, "approve", ref, "approved")
        self.command(ident, "assign", "new-worker", "new")

    def test_assignment_resolves_symlinked_worktree_base(self):
        # Given a configured worktree root that is a symlink.
        real = self.base / "real-worktrees"
        real.mkdir()
        link = self.base / "linked-worktrees"
        link.symlink_to(real, target_is_directory=True)
        self.environment["AI_RUNNER_WORKTREES"] = str(link)
        ident = self.ids[0]
        self.checkouts[ident] = real / ("delivery-" + ident) / "primary"
        self.command(ident, "start", "Refunds")
        ref = self.stage_plan(ident)
        self.command(ident, "plan-review", ref, "reviewer", "reviewed")
        self.command(ident, "approve", ref, "approved")
        outside = self.base / "outside"
        outside.mkdir()
        (real / ("worker-" + ident + "-redirected")).symlink_to(outside, target_is_directory=True)
        rejected = self.command(ident, "assign", "redirected", succeeds=False)
        self.assertIn("Worker parent is a symlink", rejected.stderr)
        self.assertEqual([], self.command(ident, "status").get("claims", []))
        self.assertFalse((outside / "primary").exists())
        self.command(ident, "assign", "worker")
        claim = self.command(ident, "status")["claims"][0]
        self.assertTrue(claim["registered"])
        self.assertTrue(claim["path"].startswith(str(real) + "/"))

    def test_runner_source_path_with_comma_is_encoded_as_one_mount_field(self):
        # Given the adapter is installed under a path containing a comma and a quote.
        copy = self.base / 'runtime, "quoted"'
        copy.mkdir()
        (copy / "bin").mkdir()
        shutil.copy2(RUNNER, copy / "bin/ai-runner")
        shutil.copytree(FIXTURE / "skills" / "deliver-task", copy / "skills" / "deliver-task")
        # When the real CLI starts a disposable run, the Docker double parses CSV mount fields.
        result = subprocess.run([str(copy / "bin/ai-runner"), "--json", "start", self.ids[0], "Fixture"],
                                cwd=self.primary, env=self.environment, capture_output=True, text=True, timeout=30)
        # Then the bound source is found and the run is initialized.
        self.assertEqual(0, result.returncode, result.stderr + result.stdout)
        self.assertEqual("PLANNING", json.loads(result.stdout)["state"])

    def test_interactive_launch_requires_opt_in_and_passes_only_the_literal_resume_prompt(self):
        # Given a local CLI double, without model access.
        one, two = self.ids
        # When only the second invocation, on a newer base, opts into the interactive client.
        created = self.command(one, "start", "Ordinary chat")
        self.assertEqual(str(self.checkouts[one]), created["root"])
        self.git(self.primary, "commit", "-qm", "New base for the second task", "--allow-empty")
        launch = subprocess.run([str(RUNNER), "--codex", "start", two, "Do not expand $(false)"],
                                cwd=self.primary, env=self.environment, capture_output=True, text=True, timeout=30)
        # Then the second invocation receives an isolated root and fixed prompt.
        self.assertEqual(0, launch.returncode, launch.stderr)
        self.assertEqual(["-C", str(self.checkouts[two]), "$deliver-task Resume " + two],
                         json.loads(launch.stdout.splitlines()[-1]))
        self.assertEqual("Do not expand $(false)", self.command(two, "status")["brief"])
        # And both output modes flag the different base commits.
        self.assertFalse(self.command(one, "compare", two)["same_base"])
        comparison = subprocess.run([str(RUNNER), "compare", one, two], check=True, cwd=self.base,
                                    env=self.environment, capture_output=True, text=True, timeout=30)
        self.assertIn("Different bases", comparison.stdout)
        self.assertIn("Event counts only", comparison.stdout)

    def test_recover_orphan_worktrees_and_refuse_overlapping_or_stale_writes(self):
        # Given Git created the worktree but the coordinator exited before registration.
        one = self.ids[0]
        checkout = self.checkouts[one]
        self.command("../bad", "start", "Invalid ID", succeeds=False)
        self.git(self.primary, "worktree", "add", "-qb", "codex/delivery-" + one, checkout, "HEAD")
        self.command(one, "start", "Collision", succeeds=False)
        base = self.command(one, "init", "Recover refunds")["base"]

        # When a command finds another writer's lock, it must leave the lock and history alone.
        lock = Path(self.git(checkout, "rev-parse", "--absolute-git-dir")) / "deliver-task.lock"
        lock.mkdir()
        self.assertIn("lock", self.command(one, "ask", "Overlap", succeeds=False).stderr)
        self.assertTrue(lock.is_dir())
        self.assertEqual(["init"], [e["action"] for e in self.command(one, "status")["events"]])
        lock.rmdir()

        # When the user requests changes, the first review cannot authorize implementation.
        before = self.git(checkout, "status", "--porcelain")
        self.command(one, "save-plan", input_text="", succeeds=False)
        self.assertEqual(["init"], [e["action"] for e in self.command(one, "status")["events"]])
        tree = self.stage_plan(one)
        self.assertIn("quotes: 'yes'", self.command(one, "plan")["goal"])
        self.command(one, "plan-review", tree, "reviewer", "First review")
        self.command(one, "replan", "Explain the zero case")
        self.command(one, "approve", tree, "Expired", succeeds=False)
        revised = self.stage_plan(one, " Reject zero.")
        self.command(one, "plan-review", revised, "reviewer", "Zero case confirmed")
        self.command(one, "approve", tree, "Stale", succeeds=False)
        self.command(one, "approve", revised, "Confirmed")
        self.assertEqual("refund", self.command(one, "plan", "refund")["id"])
        self.assertEqual(before, self.git(checkout, "status", "--porcelain"))
        self.assertEqual(base, self.git(checkout, "rev-parse", "HEAD"))

        # Then only a clean worker starting at the new checkpoint can be recovered.
        worker = self.base / "orphan worker"
        self.git(checkout, "worktree", "add", "-qb", f"codex/worker-{one}-refund", worker, base)
        registered = self.command(one, "worker", "refund", worker)
        self.assertEqual([{"name": "refund", "path": str(worker)}], registered["workers"])

    def test_resume_approved_checkpoint_and_reject_invalid_dispatch(self):
        # Given a saved plan, execution cannot start before approval or for an unknown run.
        one = self.ids[0]
        self.command(one, "start", "Resume fixture")
        self.command(one, "resume", succeeds=False)
        self.command("unknown", "resume", succeeds=False)
        ref = self.stage_plan(one)
        self.command(one, "plan-review", ref, "reviewer", "Reviewed")
        self.command(one, "assign", "early", succeeds=False)
        self.command(one, "approve", ref, "Approved")

        # When a fresh session reads its checkpoint and selected projection.
        checkpoint = self.command(one, "resume")
        card = self.command(one, "plan", checkpoint["task"])
        # Then it gets only the checkpoint and the approved selected task.
        self.assertEqual(ref, checkpoint["ref"])
        self.assertEqual("refund", card["id"])
        self.assertEqual("Refunds with quotes: 'yes' and \"no\"\nSecond line", card["goal"])
        self.assertEqual(["Preserve refund records"], card["constraints"])
        self.assertEqual(["Accept valid refunds"], card["acceptance"])
        self.assertNotIn("events", checkpoint)
        self.assertNotIn("brief", checkpoint)
        self.assertEqual(checkpoint["head"], card["head"])

        # And neither a different worktree nor a stale HEAD can assign a worker.
        wrong = subprocess.run([str(RUNNER), "--json", "assign", one, "wrong"],
                               cwd=self.primary, env=self.environment, capture_output=True, text=True)
        self.assertNotEqual(0, wrong.returncode)
        checkout = self.checkouts[one]
        self.git(checkout, "commit", "-qm", "Unrecorded commit", "--allow-empty")
        self.command(one, "assign", "stale", succeeds=False)

    def test_separate_actors_deliver_one_approved_card_to_human_acceptance(self):
        # Given a new project and a private delivery run.
        one = self.ids[0]
        created = self.command(one, "start", "Implement a greeting")
        checkout = self.checkouts[one]
        base = created["base"]
        actor = r'''import json
import pathlib
import shutil
import subprocess
import sys

runner, ident, phase = sys.argv[1:4]
root = pathlib.Path.cwd()
def command(action, *args, input_text=None):
    result = subprocess.run([runner, "--json", action, ident, *args], input=input_text,
                            text=True, capture_output=True, check=True)
    return result.stdout.strip()
def git(*args):
    return subprocess.run(["git", *args], text=True, capture_output=True, check=True).stdout.strip()
if phase == "plan":
    plan = dict(repository=str(root), base=git("rev-parse", "HEAD"), goal="Implement a greeting",
                constraints=["Keep the greeting deterministic"], acceptance=["Greeting names its recipient"],
                tasks=[dict(id="greeting", depends_on=[], outcome="Implement greeting",
                            allowed_paths=["greeting.py"], checks=[dict(
                                command="python -c 'from greeting import greet; assert greet(\"Ada\") == \"Hello, Ada!\"'",
                                expected="Pass")])])
    print(command("save-plan", input_text=json.dumps(plan)))
elif phase == "plan-review":
    plan = json.loads(command("plan"))
    assert plan["goal"] == "Implement a greeting"
    assert plan["constraints"] == ["Keep the greeting deterministic"]
    assert plan["acceptance"] == ["Greeting names its recipient"]
    assert plan["tasks"][0]["id"] == "greeting"
    assert plan["tasks"][0]["allowed_paths"] == ["greeting.py"]
    status = json.loads(command("status"))
    assert status["active_plan_ref"] == sys.argv[4]
    command("plan-review", sys.argv[4], "plan-reviewer", "Reviewed greeting acceptance")
elif phase == "execute":
    checkpoint = json.loads(command("resume"))
    card = json.loads(command("plan", checkpoint["task"]))
    assert card["id"] == "greeting" and card["head"] == git("rev-parse", "HEAD")
    worker = pathlib.Path(json.loads(command("assign", "implementer"))["workers"][0]["path"])
    (worker / "greeting.py").write_text("def greet(name):\n    return f'Hello, {name}!'\n")
    shutil.copyfile(worker / "greeting.py", root / "greeting.py")
    subprocess.run([sys.executable, "-B", "-c", "from greeting import greet; assert greet('Ada') == 'Hello, Ada!'"], check=True)
    git("add", "greeting.py")
    tree = git("write-tree")
    command("check", tree, "Greeting check passed on staged tree")
    print(tree)
elif phase == "code-review":
    tree, ref = sys.argv[4:6]
    card = json.loads(command("plan", "greeting"))
    assert card["ref"] == ref
    assert card["acceptance"] == ["Greeting names its recipient"]
    assert card["constraints"] == ["Keep the greeting deterministic"]
    assert card["allowed_paths"] == ["greeting.py"]
    status = json.loads(command("status"))
    assert status["active_plan_ref"] == ref and status["tree"] == tree
    check = [event for event in status["events"] if event["action"] == "check"][-1]
    assert check["args"] == ["greeting", tree, "Greeting check passed on staged tree"]
    assert git("write-tree") == tree
    assert git("show", ":greeting.py") == "def greet(name):\n    return f'Hello, {name}!'"
    command("review", tree, "independent-reviewer", "Reviewed staged greeting and check evidence")
elif phase == "finish":
    git("commit", "-qm", "Implement greeting")
    command("record")
    head = git("rev-parse", "HEAD")
    subprocess.run([sys.executable, "-B", "-c", "from greeting import greet; assert greet('Ada') == 'Hello, Ada!'"], check=True)
    command("verify", head, "Greeting check passed on final HEAD")
    command("ready", head, "Run the greeting check")
    print(head)
'''

        def run_actor(phase, *args):
            result = subprocess.run([sys.executable, "-c", actor, str(RUNNER), one, phase, *args],
                                    cwd=checkout, env=self.environment, capture_output=True, text=True, timeout=30)
            self.assertEqual(0, result.returncode, result.stderr + result.stdout)
            return result.stdout.strip()

        # When planning and its independent review run in separate processes.
        ref = run_actor("plan")
        run_actor("plan-review", ref)
        self.command(one, "approve", ref, "Human approved the greeting plan")
        # Then authorization leaves the planning tree and HEAD unchanged.
        self.assertEqual("", self.git(checkout, "status", "--porcelain"))
        self.assertEqual(base, self.git(checkout, "rev-parse", "HEAD"))

        # When execution and independent review run in fresh processes.
        tree = run_actor("execute")
        run_actor("code-review", tree, ref)
        head = run_actor("finish")
        self.assertEqual(base, self.git(checkout, "rev-parse", "HEAD^"))
        self.assertEqual("1", self.git(checkout, "rev-list", "--count", f"{base}..{head}"))
        self.assertEqual(tree, self.git(checkout, "rev-parse", "HEAD^{tree}"))
        self.assertEqual("", self.git(checkout, "status", "--porcelain"))
        self.command(one, "accept", head, "Human accepted the greeting at final HEAD")

        # Then the recorded evidence identifies both reviewers and the accepted HEAD.
        status = self.command(one, "status")
        self.assertEqual("ACCEPTED", status["state"])
        self.assertEqual(head, status["head"])
        events = {event["action"]: event for event in status["events"]}
        self.assertEqual("plan-reviewer", events["plan-review"]["args"][1])
        self.assertEqual("independent-reviewer", events["review"]["args"][2])
        for action in ("verify", "ready", "accept"):
            self.assertEqual(head, events[action]["args"][0])

    def test_isolated_runs_complete_review_correction_and_acceptance(self):
        # Given concurrent deliveries sharing one private state store and a dirty primary checkout.
        one, two = self.ids
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(self.command, one, "start", "Support partial refunds")
            second = pool.submit(self.command, two, "start", "Preserve audit history")
            self.assertNotEqual(first.result()["root"], second.result()["root"])
        self.command(one, "start", "Duplicate", succeeds=False)
        self.command(one, "assign", "early", succeeds=False)
        self.assertFalse((self.base / "work trees" / "worker-pipeline-one-early").exists())
        self.command(one, "ask", "Can the refund equal the remaining balance?")
        resumed = self.command(one, "resume")
        self.assertEqual("Can the refund equal the remaining balance?", resumed["question"])
        self.command(one, "decide", "Allow every positive amount up to the remaining balance inclusive")
        self.assertEqual("PLANNING", self.command(two, "status")["state"])

        # When the plan is reviewed and approved, then an interrupted record can recover.
        plan_tree = self.stage_plan(one)
        self.command(one, "approve", plan_tree, "Premature", succeeds=False)
        self.command(one, "plan-review", plan_tree, "planner-reviewer", "Plan covers fixture behavior")
        self.command(one, "approve", plan_tree, "Approved fixture plan")
        checkout = self.checkouts[one]
        (checkout / "temporary-dirty.txt").write_text("make record precondition fail\n")
        failed_record = self.command(one, "record", succeeds=False)
        self.assertIn("untracked", failed_record.stderr.lower())
        (checkout / "temporary-dirty.txt").unlink()

        # And a registered actor misses the inclusive boundary in its own linked worktree.
        self.command(one, "verify", self.git(checkout, "rev-parse", "HEAD"), "Plan only", succeeds=False)
        worker = Path(self.command(one, "assign", "sample")["workers"][0]["path"])
        self.assertEqual(self.git(worker, "rev-parse", "HEAD"), self.git(checkout, "rev-parse", "HEAD"))
        (worker / "refund.py").write_text("def allowed(amount, remaining):\n    return 0 < amount < remaining\n")
        test_file = worker / "test_refund.py"
        test_file.write_text("from refund import allowed\nassert allowed(5, 10)\n"
                             "assert not allowed(0, 10)\nassert not allowed(11, 10)\n")
        for name in ("refund.py", "test_refund.py"):
            shutil.copyfile(worker / name, checkout / name)
        self.git(checkout, "add", "refund.py", "test_refund.py")
        test = [sys.executable, "-B", "test_refund.py"]
        subprocess.run(test, cwd=checkout, check=True)

        # When the integration is checked, stale evidence and self-review are rejected.
        checked_tree = self.git(checkout, "write-tree")
        self.command(one, "check", checked_tree, "python -B test_refund.py passes")
        (checkout / test_file.name).write_text("raise SystemExit('unreviewed edit')\n")
        self.git(checkout, "add", test_file.name)
        self.command(one, "review", checked_tree, "reviewer", "Stale checked tree", succeeds=False)
        shutil.copyfile(test_file, checkout / test_file.name)
        self.git(checkout, "add", test_file.name)
        self.command(one, "review", checked_tree, "sample", "Self-review", succeeds=False)
        self.command(one, "fix", "Reviewer found that an exact refund was rejected")

        # When the worker reproduces and fixes the defect, the coordinator repeats checks and review.
        test_file.write_text(test_file.read_text() + "assert allowed(10, 10)\n")
        failure = subprocess.run(test, cwd=worker, capture_output=True, text=True)
        self.assertNotEqual(0, failure.returncode)
        self.assertIn("AssertionError", failure.stderr)
        (worker / "refund.py").write_text("def allowed(amount, remaining):\n    return 0 < amount <= remaining\n")
        for name in ("refund.py", "test_refund.py"):
            shutil.copyfile(worker / name, checkout / name)
        self.git(checkout, "add", "refund.py", "test_refund.py")
        subprocess.run(test, cwd=checkout, check=True)
        corrected_tree = self.git(checkout, "write-tree")
        self.command(one, "review", corrected_tree, "reviewer", "No new check", succeeds=False)
        self.command(one, "check", corrected_tree, "python -B test_refund.py passes including the exact balance")
        self.command(one, "review", corrected_tree, "independent-reviewer", "Correction verified")
        # A change after review cannot be recorded as the reviewed tree.
        (checkout / "refund.py").write_text("# changed after review\n")
        self.git(checkout, "add", "refund.py")
        self.git(checkout, "commit", "-qm", "Unreviewed change")
        # Resume detects that the reviewed tree does not match the commit.
        self.assertEqual("inspect integration history and ownership", self.command(one, "resume")["recovery"]["next"])
        checkpoint = self.command(one, "status")
        self.assertEqual("REVIEWED", checkpoint["state"])
        self.assertNotEqual(checkpoint["tree"], self.git(checkout, "rev-parse", "HEAD^{tree}"))
        self.command(one, "record", succeeds=False)
        self.git(checkout, "reset", "--soft", "HEAD^")
        shutil.copyfile(worker / "refund.py", checkout / "refund.py")
        self.git(checkout, "add", "refund.py")
        self.git(checkout, "commit", "-qm", "Allow refunds up to the remaining balance")
        # An interrupted coordinator can record the matching commit once.
        self.assertEqual("record reviewed commit", self.command(one, "resume")["recovery"]["next"])
        checkpoint = self.command(one, "status")
        self.assertEqual(checkpoint["head"], self.git(checkout, "rev-parse", "HEAD^"))
        self.assertEqual(checkpoint["tree"], self.git(checkout, "rev-parse", "HEAD^{tree}"))
        self.assertEqual(checkpoint["active_plan_ref"], checkpoint["reviewed_plan_ref"])
        self.assertEqual(checkpoint["plan_ref"], checkpoint["reviewed_plan_ref"])
        self.command(one, "record")
        self.command(one, "record", succeeds=False)
        self.assertEqual("IMPLEMENTING", self.command(one, "resume")["state"])
        head = self.git(checkout, "rev-parse", "HEAD")
        subprocess.run(test, cwd=checkout, check=True)
        self.command(one, "ready", head, "Too early", succeeds=False)
        self.command(one, "verify", head, "python -B test_refund.py passed at HEAD")
        self.command(one, "ready", head, "Run python -B test_refund.py to verify the inclusive balance in refund.py")
        self.command(one, "accept", head, "User accepted the fixture delivery")

        # Then status/history distinguish both IDs and preserve the primary checkout's dirt.
        status = self.command(one, "status")
        self.assertEqual("ACCEPTED", status["state"])
        self.assertEqual(["init", "ask", "decide", "save-plan", "plan-review", "approve", "claim", "register-claim",
                          "check", "fix", "check", "review", "record", "verify", "ready", "accept"],
                         [event["action"] for event in status["events"]])
        runs = self.command(two, "list")["runs"]
        self.assertEqual({one, two}, {run["id"] for run in runs})
        self.assertEqual("PLANNING", next(run["state"] for run in runs if run["id"] == two))
        report = self.command(one, "compare", two)
        self.assertTrue(report["same_base"])
        completed, pending = report["comparison"]
        self.assertEqual((head, 1, 1, 1), (completed["head"], completed["fixes"],
                                         completed["code_reviews"], completed["questions"]))
        self.assertEqual(status["config_revision"], completed["config_revision"])
        self.assertEqual("unknown", completed["config_revision"])
        self.assertEqual(("PLANNING", 0), (pending["state"], pending["code_reviews"]))
        self.command(one, "compare", "missing", succeeds=False)
        self.assertEqual("Keep this primary-only change.\n", (self.primary / "unrelated.txt").read_text())
        self.assertEqual("?? unrelated.txt", self.git(self.primary, "status", "--short"))


if __name__ == "__main__":
    unittest.main()
