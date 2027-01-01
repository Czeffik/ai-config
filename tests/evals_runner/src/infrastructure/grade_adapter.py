"""Run only selected deterministic checks and read independently supplied assessments."""

from pathlib import Path
import time

from domain.experiment import is_wallet
from domain.experiment_grades import evaluate, grade_target, review_template
from domain.experiment_release import review_template as wallet_template
from domain.parsing import parse_answer
from infrastructure.artifacts import RUNNER, file_digest
from infrastructure.python_grader import plugin_digest, run_plugin
from infrastructure.wallet_grader import WalletGrader, grader_inputs


def _form_path(directory, spec):
    return directory / ("assessment.json" if spec["builtin"] == "wallet" else f"review-{spec['name']}.json")


def templates(directory, row, config):
    for spec in config["graders"]:
        if "builtin" in spec:
            form = wallet_template(row) if spec["builtin"] == "wallet" else review_template(spec, row)
            yield _form_path(directory, spec), form


def assessment(directory, row, config):
    forms = {}
    for spec in config["graders"]:
        if "builtin" not in spec:
            continue
        path = _form_path(directory, spec)
        if path.is_symlink() or path.exists() and not path.is_file():
            raise ValueError("Expected a regular independent assessment")
        if path.exists():
            forms[spec["name"]] = parse_answer(path.read_text())
    return evaluate(config["graders"], row, forms, config["approval"]["human_release"])


def grader_implementation(config):
    files = ["domain/experiment_grades.py", "domain/experiment_release.py", "domain/comparison.py",
             "domain/delivery_review.py", "domain/grading.py", "infrastructure/grade_adapter.py"]
    if any("python" in spec for spec in config["graders"]):
        files.extend(["infrastructure/python_grader.py", "infrastructure/delivery_checks.py", "domain/parsing.py"])
    return {name: file_digest(RUNNER / "src" / name) for name in files}


def verify_graders(plan):
    config, shared = plan["config"], plan["shared"]
    if grader_implementation(config) != shared["grader"]["implementation"]:
        raise ValueError("Grader implementation changed. Restore the original checkout")
    if is_wallet(config) and grader_inputs() != shared["grader"]["wallet"]:
        raise ValueError("Wallet grader drift. Regrade with the original inputs")
    for spec in config["graders"]:
        if "python" in spec:
            directory = Path(config["definition_path"]).parent
            if plugin_digest(directory, spec) != config["plugins"][spec["name"]]:
                raise ValueError(f"Grader {spec['name']} changed. Restore the inspected source")


class Graders:
    def __init__(self, plan):
        self.plan = plan
        self.config = plan["config"]
        verify_graders(plan)
        if is_wallet(self.config):
            self.wallet = WalletGrader(self.config["environment"]["image"], plan["shared"]["grader"]["wallet"])

    def check(self, source, row):
        started = time.monotonic()
        findings = {}
        product = None
        specs = self.config["graders"]
        for spec in specs:
            if spec.get("builtin") == "wallet":
                product = self.wallet.grade(source, row["capture"]["snapshot_sha256"])
            if "python" in spec:
                name = spec["name"]
                findings[name] = run_plugin(Path(self.config["definition_path"]).parent, spec,
                                            self.config["plugins"][name], source.parent,
                                            self.plan["shared"]["request"])
        verify_graders(self.plan)
        return {"grade_target": grade_target(row, specs), "findings": findings,
                "product": product, "grading_seconds": time.monotonic() - started}
