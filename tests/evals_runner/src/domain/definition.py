"""Resolve a complete experiment into independently inspected task and executor blocks."""

import math
import re

from domain.experiment import expand_block, fields, integer


def _text(value, label):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"Supply a nonempty {label}")
    return value


def _name(value):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,48}", _text(value, "name")):
        raise ValueError("Use a short identifier with letters, digits, underscores or hyphens")
    return value


def _named(items, label):
    if not isinstance(items, list) or not items or not all(isinstance(item, dict) for item in items):
        raise ValueError(f"Supply one or more {label}")
    entries = {_name(item.get("name")): item for item in items}
    if len(entries) != len(items):
        raise ValueError(f"Duplicate name in {label}")
    return entries


def _references(values, choices, label):
    if (not isinstance(values, list) or not values or not all(isinstance(v, str) and v in choices for v in values)
            or len(values) != len(set(values))):
        raise ValueError(f"Expected distinct known {label} from {', '.join(choices)}")


def _task(task):
    fields(task, "name", "prompt", "inputs", "environment")
    _text(task["prompt"], "prompt")
    inputs = _named(task["inputs"], "task inputs")
    if len(inputs) != 1 or any(item.get("type") != "git" for item in inputs.values()):
        names = ", ".join(f"{name} ({item.get('type')})" for name, item in inputs.items())
        raise ValueError(f"{task['name']} requires unsupported inputs {names}. Only one Git input is executable")
    source, = inputs.values()
    fields(source, "name", "type", "source", "revision")
    _text(source["source"], "Git source")
    _text(source["revision"], "Git revision")
    if source["source"] == "wallet-starter":
        if task["prompt"] != "TASK.md":
            raise ValueError("Use the Wallet starter's TASK.md prompt")
    else:
        fields(task["environment"], "network")
        if task["environment"]["network"] is not False:
            raise ValueError("Only offline task environments are supported")
    return source


def number(value):
    return type(value) is int or (type(value) is float and math.isfinite(value))


def _grader(item, tasks):
    _references(item.get("tasks"), tasks, "grader tasks")
    optional = ("range", "weight", "minimumScore")
    common = ("name", "tasks", "required", *(k for k in optional if k in item))
    if type(item.get("required")) is not bool:
        raise ValueError("Specify whether the grader is required")
    if "python" in item:
        fields(item, *common, "python", "image", "evidence")
        _text(item["python"], "relative grader file")
        if item["evidence"] not in ("source", "commits", "response"):
            raise ValueError("Select source, commits or response evidence")
        if not re.fullmatch("sha256:[0-9a-f]{64}", _text(item["image"], "Python image ID")):
            raise ValueError("Use a pinned offline Python image")
    elif item.get("builtin") == "wallet":
        fields(item, *common, "builtin")
        if (item.get("range") != [0, 9] or not item["required"] or item.get("minimumScore") != 9
                or "weight" in item):
            raise ValueError("The Wallet grader requires all nine scenarios and its separate release gates")
    elif item.get("builtin") == "review":
        fields(item, *common, "builtin", "rubric")
        _text(item["rubric"], "independent review rubric")
    else:
        raise ValueError("Choose a supported builtin or a Python grader")
    scale = item.get("range")
    if "range" in item:
        if (not isinstance(scale, list) or len(scale) != 2 or not all(map(number, scale))
                or scale[0] >= scale[1]):
            raise ValueError("Expected a finite increasing score range")
    if "weight" in item and (not scale or not number(item["weight"]) or item["weight"] <= 0):
        raise ValueError("A positive weight requires a score range")
    if "minimumScore" in item:
        minimum = item["minimumScore"]
        if not item["required"] or not scale or not number(minimum) or not scale[0] <= minimum <= scale[1]:
            raise ValueError("A minimum score requires a required grader with a matching range")


def resolve(definition):
    fields(definition, "version", "name", "tasks", "executors", "graders", "execution", "reporting")
    integer(definition["version"], 1, 1)
    name = _name(definition["name"])
    tasks = _named(definition["tasks"], "tasks")
    sources = {key: _task(task) for key, task in tasks.items()}
    blocks = _named(definition["executors"], "executor blocks")
    graders = _named(definition["graders"], "graders")
    for grader in graders.values():
        _grader(grader, tasks)
    execution = definition["execution"]
    fields(execution, "budgets", "approval", "retry", *(k for k in ("rounds", "price", "operator") if k in execution))
    fields(execution["approval"], "task_plan", "skills_plan", "human_release")
    reporting = definition["reporting"]
    fields(reporting, "layout", "metrics", *(["baseline"] if "baseline" in reporting else []))
    if reporting["layout"] not in ("wallet", "summary"):
        raise ValueError("Select the Wallet or summary layout")
    _references(reporting["metrics"], ("score", "acceptance", "tokens", "cost_usd"), "report metrics")
    baselines = reporting.get("baseline", {})
    if not isinstance(baselines, dict) or set(baselines) - blocks.keys():
        raise ValueError("Unknown report baseline block")

    configs = []
    for block, executor in blocks.items():
        fields(executor, "name", "tasks", "factor", "variants", "settings",
               *(k for k in ("start", "fixtures") if k in executor))
        _references(executor["tasks"], tasks, "executor tasks")
        variants = _named(executor["variants"], "variants")
        if block in baselines and baselines[block] not in variants:
            raise ValueError(f"Unknown baseline variant in {block}")
        for task_name in executor["tasks"]:
            task = tasks[task_name]
            source = sources[task_name]
            selected = [g for g in graders.values() if task_name in g["tasks"]]
            wallet = source["source"] == "wallet-starter"
            wallet_checks = [g for g in selected if g.get("builtin") == "wallet"]
            if not selected or len(wallet_checks) != int(wallet):
                raise ValueError(f"Select applicable graders for {task_name}. Wallet checks require its starter")
            if not wallet and ("operator" in execution or execution["approval"].get("human_release")
                               or reporting["layout"] == "wallet" or "fixtures" in executor):
                raise ValueError("Wallet controls require the trusted starter")
            config = {**execution, "rounds": execution.get("rounds", 1),
                      "price": execution.get("price", {"date": None, "rates": {}}),
                      "experiment": name, "block": block, "task": task_name, "input": source,
                      "prompt": task["prompt"], "environment": task["environment"],
                      "graders": selected, "reporting": reporting, "start": executor.get("start", 0),
                      **{k: executor[k] for k in ("factor", "settings", "variants", "fixtures") if k in executor}}
            expand_block(config)
            configs.append(config)
    if {config["task"] for config in configs} != tasks.keys():
        raise ValueError("Assign each task to at least one executor")
    return configs
