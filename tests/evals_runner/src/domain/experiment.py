"""Expand a matched block without client or file access."""

from datetime import date
import re

from domain.pricing import RATES, TOKEN_TYPES


PROTOCOL = "wallet-task-v2"
ACCESS_BLOCKED = "WALLET_ACCESS_BLOCKED"


def fields(obj, *names):
    if not isinstance(obj, dict) or set(obj) != set(names):
        raise ValueError(f"Expected exactly {', '.join(names)}")


def integer(value, low, high):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"Expected an integer in {low}..{high}")
    return value


def validate_price(price):
    fields(price, "date", "rates")
    if date.fromisoformat(price["date"]).isoformat() != price["date"] or not isinstance(price["rates"], dict):
        raise ValueError("Supply the rate date as YYYY-MM-DD and a model rate map")
    for model, rates in price["rates"].items():
        fields(rates, *TOKEN_TYPES)
        if model not in RATES or not all(isinstance(rate, str) and re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", rate)
                                         for rate in rates.values()):
            raise ValueError("Expected known models and nonnegative decimal USD per million tokens")


def validate_controls(config):
    if "operator" in config:
        operator = config["operator"]
        fields(operator, "responder", "max_revisions")
        if not isinstance(operator["responder"], str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,48}", operator["responder"]):
            raise ValueError("Name the authorized experiment operator")
        integer(operator["max_revisions"], 1, 48)
    if is_wallet(config):
        validate_wallet_environment(config["environment"])
    approval = config["approval"]
    fields(approval, "task_plan", "skills_plan", "human_release")
    if (approval["task_plan"] != "delegated" or approval["skills_plan"] not in ("human", "delegated")
            or type(approval["human_release"]) is not bool):
        raise ValueError("Require delegated task approval, human or delegated skills approval and a release policy")
    budget = config["budgets"]
    fields(budget, "attempt_seconds", "call_seconds", "task_calls", "task_token_threshold")
    integer(budget["attempt_seconds"], 1, 86400)
    integer(budget["call_seconds"], 1, 1800)
    integer(budget["task_calls"], 1, 48)
    if budget["task_token_threshold"] is not None:
        integer(budget["task_token_threshold"], 1, 2**53 - 1)
    retry = config["retry"]
    fields(retry, "limit", "on")
    limit, reasons = integer(retry["limit"], 0, 10), retry["on"]
    if (not isinstance(reasons, list) or set(reasons) - {"error", "timeout", "no-output"}
            or len(set(reasons)) != len(reasons) or bool(limit) != bool(reasons)):
        raise ValueError("Name each retryable stop once and supply a corresponding retry limit")
    if config["price"] != {"date": None, "rates": {}}:
        validate_price(config["price"])


def is_wallet(config):
    return "input" not in config or config["input"]["source"] == "wallet-starter"


def validate_wallet_environment(environment):
    fields(environment, "image", "network", "setup", "checks",
           *(["task_image"] if "task_image" in environment else []))
    if (any(not isinstance(environment[key], str) or not re.fullmatch(r"sha256:[0-9a-f]{64}", environment[key])
            for key in ("image", "task_image") if key in environment) or environment["network"] is not False
            or environment["setup"] != [] or environment["checks"] != ["public", "submitted"]):
        raise ValueError("Use a pinned offline JDK, no setup and only the Wallet public and submitted checks")


def validate_settings(request):
    fields(request, "model", "effort", "service_tier")
    if (request["model"] not in RATES or request["effort"] not in ("low", "medium", "high")
            or request["service_tier"] not in ("default", "standard", "priority")):
        raise ValueError("Unsupported Codex model, effort or service tier")


def selections(config):
    validate_controls(config)
    validate_settings(config["settings"])
    factor, variants = config["factor"], config["variants"]
    if (factor not in ("workflow", "parallelism", "planning_mode", *config["settings"])
            or not isinstance(variants, list) or not variants):
        raise ValueError("Select at least one variant and one supported comparison factor")
    integer(config["rounds"], 1, 1000)
    integer(config["start"], 0, len(variants) - 1)
    result = {}
    for entry in variants:
        adapter = entry["adapter"]
        task = adapter == "task"
        varies_setting = factor in config["settings"]
        explicit_mode = task and "planning_mode" in entry
        fields(entry, "name", "adapter", *(["parallelism"] if task else []), *(["value"] if varies_setting else []),
               *(["planning_mode"] if explicit_mode else []))
        name = entry["name"]
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,48}", name) or name in result:
            raise ValueError("Choose distinct short variant names")
        if adapter not in ("plain", "rules", "skills", "task") or (factor in ("parallelism", "planning_mode") and not task):
            raise ValueError("Unsupported adapter for this comparison")
        parallel = integer(entry["parallelism"], 1, 4) if task else None
        mode = entry.get("planning_mode", "detailed")
        if mode not in ("detailed", "single"):
            raise ValueError("Select detailed or single planning")
        settings = {**config["settings"], **({factor: entry["value"]} if varies_setting else {})}
        validate_settings(settings)
        if task and not is_wallet(config):
            raise ValueError("The task launcher requires the supported Wallet check environment")
        if task and (settings["service_tier"] != "default" or "task_image" not in config["environment"]):
            raise ValueError("Current task variants require the unforced default service tier and a pinned task image")
        result[name] = {"adapter": adapter, "parallelism": parallel, "requested": {"provider": "openai", **settings},
                        **({"planning_mode": mode} if explicit_mode else {})}
    workflows = {(v["adapter"], v["parallelism"], _planning_mode(v)) for v in result.values()}
    if factor in config["settings"]:
        if len(workflows) != 1 or len({v["requested"][factor] for v in result.values()}) != len(variants):
            raise ValueError("Vary only the declared setting and keep workflow fixed")
    elif len(workflows) != len(variants):
        raise ValueError("Choose distinct workflows or task configurations")
    elif factor == "planning_mode" and len({v["parallelism"] for v in result.values()}) != 1:
        raise ValueError("Vary only the planning mode and keep task parallelism fixed")
    elif factor == "parallelism" and len({_planning_mode(v) for v in result.values()}) != 1:
        raise ValueError("Vary only parallelism and keep the planning mode fixed")
    return result


def _planning_mode(variant):
    return variant.get("planning_mode", "detailed") if variant["adapter"] == "task" else None


def expand(config):
    fields(config, "version", "case", "factor", "variants", "settings", "rounds", "start",
           "environment", "approval", "budgets", "retry", "price", *(k for k in ("fixtures", "operator") if k in config))
    if type(config["version"]) is not int or config["version"] != 2 or config["case"] != "java-wallet":
        raise ValueError("Expected version 2 and trusted case java-wallet")
    return expand_block(config)


def expand_block(config):
    variants = selections(config)
    names = list(variants)
    identity = ({"task": config["task"], "block": config["block"], "input": config["input"]["name"]}
                if "input" in config else {})
    matrix = []
    for index in range(config["rounds"]):
        offset = (index + config["start"]) % len(names)
        for position, name in enumerate(names[offset:] + names[:offset], 1):
            matrix.append({**identity, "id": f"r{index + 1}-{position}", "round": index + 1, "variant": name})
    fixtures = config.get("fixtures", {})
    if not isinstance(fixtures, dict) or set(fixtures) - {entry["id"] for entry in matrix}:
        raise ValueError("Offline fixtures must identify planned original attempts")
    factor = config["factor"]
    round_scenarios = {}
    for entry in matrix:
        scenario = fixtures.get(entry["id"], "reference")
        adapter = variants[entry["variant"]]["adapter"]
        allowed = {"reference", "multi-step", "question"} if adapter == "task" else {
            "reference", "dirty", "timeout", "starter", "no-output", "tampered", "weak-tests",
            "known-bad", "incomplete", "mismatch", "access-reported", "read-denied",
        }
        if adapter == "task" and _planning_mode(variants[entry["variant"]]) == "detailed":
            allowed.update(("terra-guidance-stop", "terra-assignment-stop", "terra-recovery"))
        if adapter == "skills":
            allowed.update(("blocked", "provisional", "question", "review-failed", "stale-review"))
            if config["approval"]["skills_plan"] == "human":
                allowed.add("denied")
        if not isinstance(scenario, str) or scenario not in allowed:
            raise ValueError("Unsupported offline fixture for the selected adapter")
        if factor != "workflow" and scenario != round_scenarios.setdefault(entry["round"], scenario):
            raise ValueError("Use the same offline fixture scenario in every variant of a matched round")
    limits = {"plain": 1, "rules": 1, "skills": None, "task": config["budgets"]["task_calls"]}
    maximum = {name: limits[v["adapter"]] for name, v in variants.items()}
    tries = config["rounds"] * (1 + config["retry"]["limit"])
    bounded = None if None in maximum.values() else sum(maximum.values()) * tries
    differences = {}
    for key in ("adapter", "parallelism", *config["settings"]):
        values = {name: v.get(key, v["requested"].get(key)) for name, v in variants.items()}
        if len(set(values.values())) > 1:
            differences[key] = values
    if any(v.get("planning_mode") == "single" for v in variants.values()):
        modes = {name: _planning_mode(v) for name, v in variants.items()}
        if len(set(modes.values())) > 1:
            differences["planning_mode"] = modes
    return {"protocol": PROTOCOL, "factor": factor, "variants": variants, "matrix": matrix, "differences": differences,
            "interpretation": ("Descriptive only. Workflows bundle multiple changes." if factor == "workflow"
                               else "Single factor by design. Check observed settings and matched evidence first."),
            "planned_attempts": len(matrix), "max_attempts": len(variants) * tries,
            "max_session_calls_per_attempt": maximum, "max_session_calls_including_retries": bounded,
            "max_model_responses": None, "estimated_tokens": None, "estimated_cost_usd": None}
