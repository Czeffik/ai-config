"""Resolve experiment-owned paths before any work is dispatched."""

from domain.definition import resolve
from domain.experiment import is_wallet
from domain.parsing import parse_answer
from infrastructure.python_grader import plugin_digest
from infrastructure.wallet_recipe import STARTER_COMMIT


def load_definition(path):
    if path.is_symlink() or not path.is_file():
        raise ValueError("Supply a regular experiment JSON file")
    path = path.resolve(strict=True)
    definition = parse_answer(path.read_text())
    configs = []
    for config in resolve(definition):
        source = config["input"]
        if is_wallet(config):
            if source["revision"] != STARTER_COMMIT:
                raise ValueError("Select the pinned Wallet starter revision")
        else:
            location = path.parent / source["source"]
            source = {**source, "source": str(location.absolute())}
        plugins = {item["name"]: plugin_digest(path.parent, item)
                   for item in config["graders"] if "python" in item}
        configs.append({**config, "input": source, "definition": definition,
                        "definition_path": str(path), "plugins": plugins})
    return configs
