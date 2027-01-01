"""Build disposable variations of the single shipped Wallet definition."""

import json

from domain.definition import resolve
from infrastructure.artifacts import SUITE

WALLET = SUITE / "experiments/wallet/experiment.json"


def wallet_definition():
    return json.loads(WALLET.read_text())


def workflow_config():
    definition = wallet_definition()
    definition["executors"] = definition["executors"][:1]
    definition["execution"]["rounds"] = 3
    definition["execution"]["approval"]["skills_plan"] = "human"
    del definition["execution"]["operator"]
    definition["reporting"]["layout"] = "summary"
    return resolve(definition)[0]


def authored(config):
    definition = wallet_definition()
    definition["tasks"][0]["environment"] = config["environment"]
    definition["executors"] = [{
        "name": config["block"], "tasks": [config["task"]],
        **{k: config[k] for k in ("factor", "variants", "start", "settings", "fixtures") if k in config},
    }]
    definition["execution"] = {k: config[k] for k in (
        "rounds", "price", "approval", "operator", "retry", "budgets") if k in config}
    definition["reporting"] = config["reporting"]
    return definition
