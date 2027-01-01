"""Resolve a full definition and keep independently journaled task blocks together."""

from domain.continuation import remaining_plan
from domain.parsing import parse_answer
from domain.trials import digest
from infrastructure.definition_inputs import load_definition
from infrastructure.experiment_plan import preview
from infrastructure.experiment_store import atomic, collect, encode, private_root, read_batch
from infrastructure.wallet_recipe import validate_pair


def inspect_definition(path, block=None, original=None):
    plans = [preview(config) for config in load_definition(path)]
    config = plans[0]["config"]
    if config["reporting"]["layout"] == "wallet":
        if len(plans) != 2 or [p["config"]["block"] for p in plans] != ["workflows", "models"]:
            raise ValueError("The Wallet layout requires the matched workflows and models blocks")
        validate_pair(*plans)
    selected = [plan for plan in plans if block is None or plan["config"]["block"] == block]
    if not selected:
        raise ValueError(f"Unknown executor block {block}")
    if original:
        if len(selected) != 1:
            raise ValueError("Select the original workflow block")
        return remaining_plan(read_batch(private_root(original)), selected[0])
    if len(selected) == 1:
        return selected[0]
    return {"experiment": config["experiment"], "report_owner": str(path.resolve().parent),
            "blocks": selected, "planned_attempts": sum(p["planned_attempts"] for p in selected),
            "max_attempts": sum(p["max_attempts"] for p in selected),
            "plan_sha256": digest([p["plan_sha256"] for p in selected])}


def start_series(root, plans):
    private_root(root, create=True)
    hashes = [p["plan_sha256"] for p in plans]
    atomic(root / "blocks.json", encode({"plans": hashes, "plan_sha256": digest(hashes)}))


def series_hashes(directory):
    root = private_root(directory)
    path = root / "blocks.json"
    if path.is_symlink() or (root / "experiment.json").exists():
        raise ValueError("Ambiguous experiment journal")
    index = parse_answer(path.read_text())
    hashes = index["plans"]
    if not hashes or digest(hashes) != index["plan_sha256"]:
        raise ValueError("Experiment block index changed")
    return hashes


def read_series(directory, regrade=False):
    root = private_root(directory)
    if not (root / "blocks.json").exists():
        return collect(root, regrade)
    hashes = series_hashes(root)
    blocks = []
    for number, expected in enumerate(hashes, 1):
        block = root / str(number)
        if not block.exists():
            break
        if read_batch(private_root(block))["plan"]["plan_sha256"] != expected:
            raise ValueError("Experiment block identity changed")
        blocks.append(collect(block, regrade))
    return {"plan_sha256": digest(hashes), "blocks": blocks, "pending_blocks": len(hashes) - len(blocks)}
