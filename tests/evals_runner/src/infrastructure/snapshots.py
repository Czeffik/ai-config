"""Collect saved trial evidence and publish a versioned JSON, CSV and Markdown snapshot."""

import csv
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
import hashlib
import json
from pathlib import Path
import tempfile

import domain.pricing as pricing
from domain.grading import GRADING_VERSION
from domain.trials import digest
import infrastructure.account_usage as account_usage
import infrastructure.grading as grading
from infrastructure.artifacts import file_digest
from infrastructure.clients import claude_team_cost, trace_events


SNAPSHOT_VERSION = 1
SNAPSHOT_PREFIX = f"snapshot-{SNAPSHOT_VERSION}-"


def paired_config_sha256(path, original_sha256, provider, condition):
    """Identify the saved experiment settings shared by both recommendation conditions."""
    if not original_sha256 or condition not in ("present", "absent"):
        return None
    try:
        raw = path.read_bytes()
        if hashlib.sha256(raw).hexdigest() != original_sha256:
            return None
        settings = json.loads(raw)
        if settings["defaults"]["selection"] != "recommended" or not isinstance(settings["providers"][provider], dict):
            return None
        recommendations = settings["skills"]["research-topic"]["recommendations"]
        if not isinstance(recommendations, dict) or ((provider in recommendations) != (condition == "present")):
            return None
        if condition == "present" and not (isinstance(recommendations[provider], dict) and recommendations[provider]):
            return None
        recommendations.pop(provider, None)
        shared = json.dumps(settings, sort_keys=True, separators=(",", ":"), allow_nan=False)
    except (OSError, KeyError, TypeError, ValueError):
        return None
    return hashlib.sha256(shared.encode("ascii")).hexdigest()


def input_fingerprints(directory, meta):
    fingerprint = meta.get("fixture_sha256")
    inputs = meta.get("sha256", {})
    shared = paired_config_sha256(directory / "project/config/models.json", inputs.get("config/models.json"),
                                  meta["provider"], meta.get("recommendation"))
    return {"fixture_sha256": fingerprint, "fixture_sha256_source": "runner" if fingerprint else None,
            "input_sha256": inputs, "paired_config_sha256": shared}


def normalized_answer(directory):
    answer_file = directory / "answer.txt"
    if not answer_file.is_file():
        return None
    # macOS also exposes /private/var and /private/tmp under /var and /tmp.
    absolute = str((directory / "project").resolve()) + "/"
    answer = answer_file.read_text().replace(absolute, "")
    if absolute.startswith("/private/"):
        answer = answer.replace(absolute[len("/private"):], "")
    return answer


def trial_accounting(directory, meta, rates_file):
    client_kind = meta["client_kind"]
    if client_kind == "codex":
        accounting = account_usage.summarize(directory, rates_file=rates_file)
        card = pricing.STANDARD_PRICES.get(meta["provider"])
        if rates_file is None and card and accounting["price_basis"] == card["basis"]:
            accounting["price_card"] = card
    else:
        cost = meta.get("reported_total_cost_usd")
        accounting = {"cost_usd": cost, "price_basis": "client-reported total USD",
                      "roles": [], "reported_model_usage": meta.get("reported_model_usage"),
                      "accounting_error": None if cost is not None else "No client-reported total."}
    return accounting


def claude_trace_result(trace):
    result = {}
    for event in trace_events(trace):
        if event.get("type") == "result":
            result = event
    return result


def claude_trace_accounting(trace):
    result = claude_trace_result(trace)
    models = result.get("modelUsage") or {}
    cost = claude_team_cost(result.get("total_cost_usd"), models)
    return {"cost_usd": cost, "price_basis": "client-reported total USD",
            "roles": [], "reported_model_usage": models,
            "accounting_error": None if cost is not None else "No client-reported total."}


def accounting_receipt_digest(publication):
    return digest([publication[key] for key in ("id", "revision", "trace_sha256", "accounting")])


def recorded_accounting(directory, meta, rates_file):
    publication = meta.get("publication")
    if not publication:
        return trial_accounting(directory, meta, rates_file)
    accounting = publication.get("accounting") or {"roles": [], "cost_usd": None, "price_basis": None}
    if not rates_file or meta["client_kind"] != "codex" or not accounting["roles"]:
        return accounting

    provider = meta["provider"]
    card = json.loads(rates_file.read_text()).get(provider, {})
    basis = card.get("basis")
    roles = []
    used_rates = {}
    for original in accounting["roles"]:
        actor = dict(original, usd=None)
        model = actor["actual_model"]
        rates = card.get("rates", {}).get(model)
        if (basis and rates and actor.get("actual_provider") == provider
                and all(actor.get(key) is not None for key in pricing.TOKEN_TYPES)):
            actor["usd"] = pricing.cost_usd(actor, rates)
            used_rates[model] = rates
        roles.append(actor)
    costs = [Decimal(actor["usd"]) for actor in roles if actor["usd"] is not None]
    return {**accounting, "roles": roles, "price_basis": basis, "price_card": card,
            "rates_usd_per_million": used_rates,
            "cost_usd": str(sum(costs)) if len(costs) == len(roles) else None}


def trial_details(directory, rates_file):
    meta = grading.read_run_metadata(directory)
    grade = grading.grade_saved_run(directory, meta)
    accounting = recorded_accounting(directory, meta, rates_file)
    root = next((role for role in accounting["roles"] if role["role"] == "root"), {})
    trace = directory / "trace.jsonl"
    summary = {
        "case": meta["case"],
        "provider": meta["provider"],
        "requested_model": meta["requested_model"],
        "requested_effort": meta.get("requested_effort"),
        "recommendation": meta.get("recommendation"),
        "effective_root_model": root.get("actual_model") or meta.get("effective_root_model"),
        "effective_root_effort": root.get("effort") or meta.get("effective_root_effort"),
        "client": meta.get("client"),
        "execution": "completed" if meta["exit_code"] == 0 else "client_error",
        "task_status": grade["status"],
        **{f"{key}_status": grade["criteria"].get(key, {}).get("status") for key in
           ("findings", "selection", "researchers", "review", "routing")},
        "seconds": meta["seconds"],
        "cost_usd": accounting["cost_usd"],
        "price_basis": accounting["price_basis"],
        "started_at_utc": meta["started_at_utc"],
    }
    return {
        "summary": summary, "time_source": "runner", "client_kind": meta["client_kind"],
        "grading_version": meta.get("grading", {}).get("version"),
        "exit_code": meta["exit_code"], "requested_child_effort": meta.get("requested_child_effort"),
        **({"client_effort": meta["client_effort"]} if "client_effort" in meta else {}),
        **input_fingerprints(directory, meta), "trace_sha256": file_digest(trace) if trace.is_file() else None,
        "client_observations": {key: meta[key] for key in ("observed_agents", "observed_root_models",
                                                           "reported_turn_usage", "error") if key in meta},
        "accounting": accounting, "assessment": grade, "answer": normalized_answer(directory),
    }


def write_snapshot(trials, directory, markdown_report):
    details = [dict(trial, snapshot_version=SNAPSHOT_VERSION) for trial in trials]
    (directory / "details.json").write_text(json.dumps(details, ensure_ascii=False, indent=2) + "\n")
    with (directory / "summary.csv").open("w", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(trials[0]["summary"]), lineterminator="\n")
        writer.writeheader()
        writer.writerows(trial["summary"] for trial in trials)
    (directory / "summary.md").write_text(markdown_report(trials))


def archive(directories, results, rates_file, markdown_report):
    directories = [directory.resolve(strict=True) for directory in directories]
    if len(directories) != len(set(directories)):
        raise ValueError("The same run directory was selected more than once")
    trials = [trial_details(directory, rates_file) for directory in directories]
    trials.sort(key=lambda trial: tuple(str(trial["summary"][key] or "") for key in
                                         ("case", "provider", "requested_model", "requested_effort",
                                          "recommendation", "started_at_utc")))
    results.mkdir(parents=True, exist_ok=True)
    prefix = SNAPSHOT_PREFIX + datetime.now(timezone.utc).strftime("%Y-%m-%dT%H%M%SZ-%f-")
    with tempfile.TemporaryDirectory(dir=results) as staging:
        prepared = Path(tempfile.mkdtemp(dir=staging, prefix=prefix))
        write_snapshot(trials, prepared, markdown_report)
        snapshot = prepared.rename(results / prepared.name)
    print(f"Saved {len(trials)} trials: {snapshot / 'summary.md'}", flush=True)
    return int(any(trial["exit_code"] != 0 for trial in trials))


def latest_snapshot(results):
    path = max(results.glob(f"{SNAPSHOT_PREFIX}*/details.json"), default=None)
    if path is None:
        raise ValueError(f"No current details.json snapshots found in {results}")
    return path


def _validate_snapshot_trial(trial, path):
    if not isinstance(trial, dict):
        raise ValueError(f"Expected a research snapshot trial in {path}")
    version = trial.get("snapshot_version")
    if type(version) is not int or version != SNAPSHOT_VERSION:
        raise ValueError(f"Missing or unsupported research snapshot version in {path}")
    row = trial.get("summary")
    if not isinstance(row, dict):
        raise ValueError(f"Expected a research snapshot summary in {path}")
    if trial.get("time_source") != "runner" or not grading.valid_start(row.get("started_at_utc")):
        raise ValueError(f"Research snapshot requires a recorded UTC start time in {path}")
    exit_code = trial.get("exit_code")
    expected = "completed" if exit_code == 0 else "client_error"
    if type(exit_code) is not int or row.get("execution") != expected:
        raise ValueError(f"Invalid research snapshot execution state in {path}")
    if row.get("task_status") not in ("pass", "fail", "unverified"):
        raise ValueError(f"Invalid research snapshot task status in {path}")
    try:
        seconds = Decimal(str(row["seconds"]))
        cost = Decimal(str(row["cost_usd"])) if row["cost_usd"] is not None else None
    except InvalidOperation as error:
        raise ValueError(f"Invalid research snapshot duration or price in {path}") from error
    if not seconds.is_finite() or (cost is not None and not cost.is_finite()):
        raise ValueError(f"Invalid research snapshot duration or price in {path}")

    inputs = trial.get("input_sha256")
    if not isinstance(inputs, dict) or any(not isinstance(value, str) for value in inputs.values()):
        raise ValueError(f"Invalid research snapshot input hashes in {path}")
    if expected == "completed" and (
            trial.get("grading_version") != GRADING_VERSION or trial.get("fixture_sha256_source") != "runner"
            or not trial.get("fixture_sha256") or not inputs.get("prompt.txt") or not trial.get("trace_sha256")):
        raise ValueError(f"Research snapshot requires saved grading and input evidence in {path}")


def read_snapshot(path):
    trials = json.loads(path.read_text())
    if not isinstance(trials, list) or not trials:
        raise ValueError(f"Expected a nonempty array of trial details in {path}")
    for trial in trials:
        _validate_snapshot_trial(trial, path)
    return trials
