from dataclasses import replace
from decimal import Decimal
import fcntl
import json
from pathlib import Path
from select import select
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from domain.measurements import Delta, Snapshot, update
from domain.report_data import decode, encode
from interfaces.report_pages import pages
from functools import partial
from infrastructure.report_store import publish as store_publish, render as store_render, save_advice as store_save_advice, show

publish = partial(store_publish, pages=pages)
render = partial(store_render, pages=pages)
save_advice = partial(store_save_advice, pages=pages)
from unit.test_measurements import by_uid, observation


SCOPE = "decision/deliver-task/review-recovery"
OTHER_SCOPE = "decision/rules/architecture"


class ReportStoreTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.directory = self.root / "tests" / "evals"
        self.latest = self.directory / "latest.json"
        self.advice = self.root / "advice.json"

    def git(self, *args):
        return subprocess.run(
            ["git", "-C", str(self.root), *args], check=True, capture_output=True, text=True,
        ).stdout.strip()

    def commit(self, message):
        self.git("add", "tests/evals/latest.json")
        self.git("-c", "user.name=Report Test", "-c", "user.email=report@example.test",
                 "-c", "commit.gpgsign=false", "commit", "-m", message)

    def reports(self):
        return {name: (self.directory / name).read_bytes() for name in ("latest.json", "README.md", "skills.md")}

    def write_advice(self, entries):
        self.advice.write_text(json.dumps(entries), encoding="utf-8")
        return save_advice(self.advice, self.directory)

    def entry(self, scope, text):
        digest = show(scope, self.directory)[scope]["digest"]
        return {"digest": digest, "text": text}

    def test_selective_refresh_replay_and_rejection_without_git(self):
        # given: independent task results in a checkout with no Git history
        unrelated = observation("rule", condition="rules", task="rules/architecture", usd=None)
        original = publish([observation(), unrelated], self.directory)
        improved = replace(observation("new", second=2), score=Decimal("91.25"))

        # when: only the measured task is published
        refreshed = publish([improved], self.directory)
        artifacts = self.reports()

        # then: the repeat compares with the old result and the rule is retained
        self.assertEqual(by_uid(refreshed)["new"].previous_run, Delta("run-a", Decimal(0), Decimal("1.25")))
        self.assertEqual(by_uid(refreshed)["rule"], by_uid(original)["rule"])
        self.assertEqual(publish([improved], self.directory), refreshed)
        self.assertEqual(self.reports(), artifacts)

        # when / then: replaying superseded evidence without a retained source is rejected
        with self.assertRaisesRegex(ValueError, "stale evidence"):
            publish([observation("obsolete", second=1)], self.directory)
        with self.assertRaisesRegex(ValueError, "identifier"):
            publish([observation("../private")], self.directory)
        self.assertEqual(self.reports(), artifacts)

    def test_git_history_skips_invalid_editions_and_incompatible_observations(self):
        # given: two compatible committed editions, an invalid file and an incompatible HEAD
        self.git("init", "-q")
        with self.assertRaisesRegex(ValueError, "No published results"):
            show(directory=self.directory)
        publish([observation("older", score=Decimal(80))], self.directory)
        self.commit("First results")
        publish([observation("matching", second=2, score=Decimal(85))], self.directory)
        compatible = self.latest.read_bytes()
        self.commit("Second results")
        self.latest.write_text("invalid", encoding="utf-8")
        self.commit("Unverifiable report")
        self.latest.write_bytes(compatible)
        publish([observation("incompatible", second=3, match="c" * 64)], self.directory)
        self.commit("Other rubric")

        # when: the original rubric is measured again, starting from the committed snapshot
        self.latest.unlink()
        new = observation("new", second=4)
        snapshot = publish([new], self.directory)

        # then: use the most recent earlier matching edition and preserve it on replay
        self.assertEqual(by_uid(snapshot)["new"].previous_run, Delta("matching", Decimal(0), Decimal(5)))
        self.assertEqual(publish([new], self.directory), snapshot)
        self.assertEqual(publish([observation("matching", second=2, score=Decimal(85))], self.directory), snapshot)

    def test_prior_results_follow_first_parent_history(self):
        # given: a newer matching observation exists only on the second parent
        self.git("init", "-q")
        main = self.git("branch", "--show-current")
        publish([observation("main", score=Decimal(80))], self.directory)
        self.commit("First parent results")
        self.git("switch", "-c", "alternate")
        publish([observation("alternate", second=2, score=Decimal(85))], self.directory)
        self.commit("Alternate results")
        self.git("switch", main)
        publish([observation("other-rubric", second=3, match="c" * 64)], self.directory)
        self.commit("First parent uses another rubric")
        self.git("-c", "user.name=Report Test", "-c", "user.email=report@example.test",
                 "-c", "commit.gpgsign=false", "merge", "--no-ff", "-s", "ours", "alternate",
                 "-m", "Merge alternate while retaining first parent results")

        # when: the original rubric is measured again
        current = publish([observation("new", second=4)], self.directory)

        # then: the comparison uses retained first-parent history
        self.assertEqual(by_uid(current)["new"].previous_run, Delta("main", Decimal(0), Decimal(10)))

    def test_advice_invalidates_dependent_rows_and_preserves_groups(self):
        # given: validated advice for two scopes and an original measurement group
        a = observation()
        b = observation("b", variant="B", order=1, model="model-b", score=Decimal(94))
        other = observation("rule", task="rules/architecture", condition="rules")
        snapshot = update(Snapshot(), [a, b, other])
        group = {"batch": {"source_revision": "a" * 40, "members": ["run-a"], "metrics": {}}}
        self.directory.mkdir(parents=True)
        self.latest.write_text(encode(snapshot, {}, group), encoding="utf-8")
        stale = self.entry(SCOPE, "Both observations used the same conditions.")
        current = self.entry(OTHER_SCOPE, "One rule observation is available.")
        self.write_advice({SCOPE: stale})
        self.write_advice({OTHER_SCOPE: current})
        self.assertEqual(decode(self.latest.read_text())[1], {SCOPE: stale, OTHER_SCOPE: current})

        # when: the earlier team is refreshed
        newest = replace(a, at="2026-12-24T12:00:00Z", uid="new", score=Decimal(95))
        refreshed = publish([newest], self.directory)
        artifacts = self.reports()

        # then: the dependent delta and digest change, and unrelated advice and history survive
        self.assertEqual(by_uid(refreshed)["b"].previous_team, Delta("new", Decimal(0), Decimal(-1)))
        self.assertEqual(decode(self.latest.read_text()), (refreshed, {OTHER_SCOPE: current}, group))
        self.assertIn("Advice pending.", artifacts["skills.md"].decode())
        self.assertIn(current["text"], artifacts["skills.md"].decode())
        self.assertEqual(set(show(directory=self.directory)), {SCOPE, OTHER_SCOPE})
        self.assertNotEqual(show(SCOPE, self.directory)[SCOPE]["digest"], stale["digest"])
        self.assertEqual(self.entry(OTHER_SCOPE, current["text"]), current)

        # when / then: stale or unsafe advice rejects the entire write
        with self.assertRaisesRegex(ValueError, "current results"):
            self.write_advice({SCOPE: stale, OTHER_SCOPE: current | {"text": "Replacement advice."}})
        with self.assertRaisesRegex(ValueError, "plain English"):
            self.write_advice({OTHER_SCOPE: current | {"text": "[secret](file:///tmp/raw.log)"}})
        self.assertEqual(self.reports(), artifacts)

    def test_canonical_json_can_recover_an_interrupted_page_write(self):
        # given: the second Markdown replacement cannot complete
        blocked = self.directory / "skills.md"
        blocked.mkdir(parents=True)

        # when: a complete grade and an interrupted observation are collected
        partial = observation("partial", status="interrupted", verified=False, score=None,
                              critical=None, usd=Decimal("0.12"), second=2)
        with self.assertRaises(OSError):
            publish([observation(), partial], self.directory)

        # then: JSON retained both observations and rerender restores both pages
        canonical = self.latest.read_bytes()
        snapshot, advice, groups = decode(canonical.decode())
        self.assertEqual(snapshot.partials[0].usd, Decimal("0.12"))
        self.assertEqual(set(by_uid(snapshot)), {"run-a"})
        blocked.rmdir()
        self.assertEqual(render(self.directory), snapshot)
        self.assertEqual(self.latest.read_bytes(), canonical)
        for name, content in pages(snapshot, advice, groups).items():
            self.assertEqual((self.directory / name).read_text(), content)

    def test_separate_publishers_hold_one_lock_and_retain_both_updates(self):
        # given: one process is held during collection under its publication lock
        command = [
            sys.executable, "-c",
            "from infrastructure.report_store import publish as store_publish\n"
            "from interfaces.report_pages import pages\n"
            "from functools import partial\n"
            "publish = partial(store_publish, pages=pages)\n"
            f"import sys; sys.path.insert(0, {str(Path(__file__).resolve().parents[1])!r})\n"
            "from unit.test_measurements import observation\n"
            "import sys\n"
            "def observations():\n"
            "    print('ready', flush=True)\n"
            "    if sys.argv[2] == 'first':\n"
            "        input()\n"
            "    yield observation(sys.argv[2], task=f'deliver-task/{sys.argv[2]}')\n"
            "publish(observations(), sys.argv[1])",
            str(self.directory),
        ]
        options = {"cwd": Path(__file__).resolve().parents[2] / "src", "stdin": subprocess.PIPE, "stdout": subprocess.PIPE,
                   "stderr": subprocess.PIPE, "text": True}
        first = subprocess.Popen([*command, "first"], **options)
        self.addCleanup(self.finish_process, first)
        self.assertTrue(select([first.stdout], [], [], 10)[0], "publisher did not acquire the lock")
        self.assertEqual(first.stdout.readline().strip(), "ready")
        with (self.directory / "results" / ".publication.lock").open("a") as lock:
            with self.assertRaises(BlockingIOError):
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)

        # when: the first process finishes while another process also publishes
        second = subprocess.Popen([*command, "second"], **options)
        self.addCleanup(self.finish_process, second)
        _, first_error = first.communicate("\n", timeout=10)
        _, second_error = second.communicate(timeout=10)

        # then: both successful operations contribute to the final report
        self.assertEqual(first.returncode, 0, first_error)
        self.assertEqual(second.returncode, 0, second_error)
        snapshot, _, _ = decode(self.latest.read_text())
        self.assertEqual(set(by_uid(snapshot)), {"first", "second"})

    @staticmethod
    def finish_process(process):
        if process.poll() is None:
            process.kill()
        process.communicate(timeout=10)
