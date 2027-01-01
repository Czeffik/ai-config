import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from infrastructure import report_files


def files(name, text="Fixture result."):
    return {"readme.md": f"# Experiment · {name}\n\n{text}\n"}


def wallet_files(value):
    return {"readme.md": "# Wallet evaluation · 2027-01-01 UTC\n\n{{Write an observation.}}\n\nMeasured evidence.\n",
            "history.json": json.dumps({"rounds": [value]}) + "\n",
            **{name + ".svg": f"<svg xmlns='http://www.w3.org/2000/svg'>\n<title>{name}</title>\n{value}</svg>\n"
               for name in ("scores", "usd", "tokens")}}


class ReviewedReportFiles(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.checkout = self.root / "checkout"
        self.suite = self.checkout / "tests/evals"
        self.owners = self.suite / "experiments"
        self.owners.mkdir(parents=True)
        (self.checkout / ".git").mkdir()
        (self.suite / "readme.md").write_text("Shared navigation\n")
        self.enterContext(patch.object(report_files, "SUITE", self.suite))

    def owner(self, name, layout="summary", *, parent=None, source="../product", filename="experiment.json"):
        path = (parent or self.owners) / name / filename
        path.parent.mkdir(parents=True)
        definition = {"name": name, "reporting": {"layout": layout},
                      "tasks": [{"inputs": [{"type": "git", "source": source}]}]}
        path.write_text(json.dumps(definition), encoding="utf-8")
        return path, definition

    def wallet(self, name="wallet", parent=None):
        source, definition = self.owner(name, "wallet", parent=parent, source="wallet-starter")
        (source.parent / "report-template.md").write_text("template fixture\n")
        (source.parent / "report").mkdir()
        previous = wallet_files(1)
        previous["readme.md"] = previous["readme.md"].replace("{{Write an observation.}}", "Earlier verified prose.")
        for key, text in previous.items():
            destination = source.parent / key if key == "readme.md" else source.parent / "report" / key
            destination.write_text(text, encoding="utf-8")
        history = sha256(previous["history.json"].encode()).hexdigest()
        return source, definition, previous, history

    def reviewed_wallet(self, source, definition, history):
        generated = wallet_files(2)
        draft = report_files.save_draft(self.root / "draft", source, definition, generated, history_sha256=history)
        (draft / "readme.md").write_text(generated["readme.md"].replace("{{Write an observation.}}", "Reviewed prose."),
                                        encoding="utf-8")
        return draft, generated

    def test_owned_copy_changes_only_the_selected_experiment_report(self):
        # Given two experiment owners and a shared index.
        first, definition = self.owner("first")
        second, _ = self.owner("second")
        (second.parent / "readme.md").write_text("Unrelated page\n")
        protected = {path: path.read_bytes() for path in (first, second, second.parent / "readme.md", self.suite / "readme.md")}
        generated = files("first")
        # When saving and installing the reviewed draft, then only the authorized file is added.
        draft = report_files.save_draft(self.root / "draft", first, definition, generated)
        self.assertEqual({"readme.md", "manifest.json"}, {path.name for path in draft.iterdir()})
        path = report_files.install_reviewed(draft, first, definition, generated)
        self.assertEqual(first.parent / "readme.md", path)
        self.assertEqual(generated["readme.md"], path.read_text())
        self.assertEqual(protected, {path: path.read_bytes() for path in protected})
        self.assertEqual({"experiment.json", "readme.md"}, {path.name for path in first.parent.iterdir()})

    def test_rejects_mismatched_review_draft_and_changed_definition(self):
        # Given one definition's draft, when presenting different generated evidence or a different definition, reject.
        first, definition = self.owner("first")
        second, unrelated = self.owner("second")
        generated = files("first")
        draft = report_files.save_draft(self.root / "draft", first, definition, generated)
        for path, model, intended in ((second, unrelated, files("second")), (first, definition, files("first", "New evidence"))):
            with self.subTest(path=path, intended=intended), self.assertRaises(ValueError):
                report_files.install_reviewed(draft, path, model, intended)
        first.write_text(first.read_text() + "\n")
        with self.assertRaises(ValueError):
            report_files.install_reviewed(draft, first, definition, generated)
        self.assertFalse((first.parent / "readme.md").exists())

    def test_refuses_unrelated_or_aliased_destinations_without_touching_them(self):
        # Given a reviewed first report and unknown files occupying its destination.
        source, definition = self.owner("example")
        generated = files("example")
        draft = report_files.save_draft(self.root / "draft", source, definition, generated)
        target = source.parent / "readme.md"
        protected = self.root / "protected.md"
        protected.write_text("Unrelated source\n")
        for collision in ("unrelated", "symlink", "hardlink", "case alias"):
            with self.subTest(collision=collision):
                if collision == "unrelated":
                    target.write_text(protected.read_text())
                elif collision == "symlink":
                    target.symlink_to(protected)
                elif collision == "hardlink":
                    os.link(protected, target)
                else:
                    target = target.with_name("README.md")
                    target.write_text(protected.read_text())
                # When installing, then collision and all original bytes are preserved.
                with self.assertRaises(ValueError):
                    report_files.install_reviewed(draft, source, definition, generated)
                self.assertEqual("Unrelated source\n", target.read_text())
                target.unlink()
        self.assertEqual("Unrelated source\n", protected.read_text())

    def test_private_drafts_can_precede_owning_publication_paths(self):
        # Given an external definition with a custom filename, draft it privately.
        source, definition = self.owner("copy", parent=self.root, filename="my-definition.json")
        draft = report_files.save_draft(self.root / "draft", source, definition, files("copy"))
        # When attempting installation without the owning filename, then reject it.
        with self.assertRaises(ValueError):
            report_files.install_reviewed(draft, source, definition, files("copy"))
        # Given an owning definition within a task input or elsewhere in Git, then also reject publication.
        task, task_definition = self.owner("task-project", parent=self.root, source=".")
        outside, outside_definition = self.owner("outside", parent=self.checkout)
        for path, data in ((task, task_definition), (outside, outside_definition)):
            generated = files(data["name"])
            private = report_files.save_draft(self.root / ("draft-" + data["name"]), path, data, generated)
            with self.assertRaises(ValueError):
                report_files.install_reviewed(private, path, data, generated)

    def test_wallet_allows_only_completed_review_placeholders_and_exact_assets(self):
        # Given the current Wallet edition and a fresh verified draft.
        source, definition, previous, history = self.wallet()
        draft, generated = self.reviewed_wallet(source, definition, history)
        readme = draft / "readme.md"
        approved = readme.read_text()
        # When removing substantive evidence, leaving placeholders, or altering a chart, reject.
        for invalid in (generated["readme.md"], approved.replace("Reviewed prose.", " "),
                        approved.replace("Measured evidence.", "Different evidence.")):
            readme.write_text(invalid, encoding="utf-8")
            with self.assertRaises(ValueError):
                report_files.install_reviewed(draft, source, definition, generated, history_sha256=history)
        readme.write_text(approved, encoding="utf-8")
        (draft / "scores.svg").write_text("Changed chart")
        with self.assertRaises(ValueError):
            report_files.install_reviewed(draft, source, definition, generated, history_sha256=history)
        (draft / "scores.svg").write_text(generated["scores.svg"])
        # When all reviewed files are verified, then replace the exact Wallet report set.
        report_files.install_reviewed(draft, source, definition, generated, history_sha256=history)
        self.assertEqual(approved, (source.parent / "readme.md").read_text())
        for name in previous.keys() - {"readme.md"}:
            self.assertEqual(generated[name], (source.parent / "report" / name).read_text())
        self.assertEqual("template fixture\n", (source.parent / "report-template.md").read_text())

    def test_stale_history_and_reserved_wallet_owner_are_rejected(self):
        # Given a verified draft but an intervening history update.
        source, definition, previous, history = self.wallet()
        draft, generated = self.reviewed_wallet(source, definition, history)
        (source.parent / "report/history.json").write_text('{"rounds":[3]}\n')
        # When installing, then preserve all currently published bytes.
        with self.assertRaisesRegex(ValueError, "history"):
            report_files.install_reviewed(draft, source, definition, generated, history_sha256=history)
        self.assertEqual(previous["readme.md"], (source.parent / "readme.md").read_text())
        # And a private experiment cannot claim the canonical Wallet name.
        copied, model, _, copied_history = self.wallet(parent=self.root)
        with self.assertRaises(ValueError):
            report_files.save_draft(self.root / "copied-draft", copied, model, generated, history_sha256=copied_history)

    def test_rechecks_history_after_staging_and_before_installing(self):
        # Given a draft whose history changes only during backup creation.
        source, definition, previous, history = self.wallet()
        draft, generated = self.reviewed_wallet(source, definition, history)
        replace = os.replace

        def update_history(old, new):
            replace(old, new)
            if Path(new).name == "manifest.json" and Path(new).parent.name.startswith(".report-stage-"):
                (source.parent / "report/history.json").write_text('{"rounds":[3]}\n')

        # When about to install, then stop before replacing any public report file.
        with patch.object(report_files.os, "replace", side_effect=update_history), self.assertRaisesRegex(ValueError, "history"):
            report_files.install_reviewed(draft, source, definition, generated, history_sha256=history)
        self.assertEqual(previous["readme.md"], (source.parent / "readme.md").read_text())
        self.assertEqual('{"rounds":[3]}\n', (source.parent / "report/history.json").read_text())

    def test_excludes_a_second_writer_for_the_same_owner(self):
        # Given an authorized private owner with an active publication writer.
        source, definition, previous, history = self.wallet(name="wallet-copy", parent=self.root)
        draft, generated = self.reviewed_wallet(source, definition, history)
        owner = os.open(source.parent, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, owner)
        fcntl.flock(owner, fcntl.LOCK_EX | fcntl.LOCK_NB)
        # When publishing, then the second writer stops before changing the old edition.
        with self.assertRaises(ValueError):
            report_files.install_reviewed(draft, source, definition, generated, history_sha256=history)
        self.assertEqual(previous["readme.md"], (source.parent / "readme.md").read_text())

    def test_a_failing_copy_rolls_back_and_a_killed_process_leaves_the_prior_edition(self):
        # Given a private Wallet copy ready for publication and an injected copy failure.
        source, definition, previous, history = self.wallet(name="wallet-copy", parent=self.root)
        draft, generated = self.reviewed_wallet(source, definition, history)
        replace = os.replace

        def fail_chart(old, new):
            if Path(new) == source.parent / "report/scores.svg" and Path(new).read_text() == previous["scores.svg"]:
                raise OSError("Fixture copy failure")
            return replace(old, new)

        # When a changed file has already been installed, then a later failure restores the old report.
        with patch.object(report_files.os, "replace", side_effect=fail_chart), self.assertRaises(OSError):
            report_files.install_reviewed(draft, source, definition, generated, history_sha256=history)
        for name, text in previous.items():
            path = source.parent / name if name == "readme.md" else source.parent / "report" / name
            self.assertEqual(text, path.read_text())

        # When a process dies immediately after replacing the page, then the next install can recover.
        script = '''
import json, os, sys
from pathlib import Path
from infrastructure import report_files
path, draft, generated, base = sys.argv[1:]
path = Path(path)
replace = os.replace
def interrupt(old, new):
    replace(old, new)
    if Path(new) == path.parent / "readme.md":
        os._exit(37)
os.replace = interrupt
report_files.install_reviewed(Path(draft), path, json.loads(path.read_text()), json.loads(generated), history_sha256=base)
'''
        result = subprocess.run([sys.executable, "-c", script, str(source), str(draft), json.dumps(generated), history],
                                env={**os.environ, "PYTHONPATH": str(Path(report_files.__file__).parents[1])}, check=False)
        self.assertEqual(37, result.returncode)
        report_files.install_reviewed(draft, source, definition, generated, history_sha256=history)
        for name in previous.keys() - {"readme.md"}:
            self.assertEqual(generated[name], (source.parent / "report" / name).read_text())
