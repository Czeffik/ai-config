"""Prepare private previews for the seven Wallet comparison arms."""

from domain.experiment import integer
from domain.parsing import parse_answer
from infrastructure.artifacts import SUITE
from infrastructure.experiment_plan import preview
from infrastructure.experiment_store import atomic, encode, private_root


BLOCKS = ("workflows", "models")
STARTER_COMMIT = "b5b46d80fee08efe6e3747ee41099641bc3fc920"
STARTER_TREE = "7049cf1969a5c8751ecf881f9d3d7da9ae0dc4e0"
TASK_SHA256 = "cfa394b735d5a2ae9e251fd205832617606c2ddd017fa00751402aee53ea52ed"


def validate_pair(workflows, models):
    shared = workflows["shared"]
    if (shared["base"], shared["tree"], shared["files"]["TASK.md"]) != (STARTER_COMMIT, STARTER_TREE, TASK_SHA256):
        raise ValueError("The Wallet starter commit, tree or TASK.md differs from the original experiment")
    for field in ("shared_sha256", "grader_sha256", "price_sha256", "runtime_sha256"):
        if workflows[field] != models[field]:
            raise ValueError(f"Wallet previews disagree on {field}. Prepare both again on the same checkout")


def prepare_wallet(directory, rounds):
    rounds = integer(rounds, 1, 1000)
    configs = {block: parse_answer((SUITE / "experiments" / f"wallet-{block}.json").read_text()) for block in BLOCKS}
    for config in configs.values():
        config["rounds"] = rounds
    plans = {block: preview(configs[block]) for block in BLOCKS}
    validate_pair(plans["workflows"], plans["models"])

    directory = private_root(directory, create=True)
    for block in BLOCKS:
        atomic(directory / f"{block}.json", encode(configs[block]))
        atomic(directory / f"{block}.preview.json", encode(plans[block]))
    return {block: {key: plans[block][key] for key in ("planned_attempts", "plan_sha256")} for block in BLOCKS}
