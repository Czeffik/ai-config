"""Collect saved trial evidence and publish a versioned JSON, CSV and Markdown snapshot."""

import csv
from datetime import datetime, timezone
from decimal import Decimal
import hashlib
import json
from pathlib import Path
import tempfile

import account_usage
import grading
from clients import claude_team_cost, trace_events
from decision_inputs import digest
from fixtures import file_digest, fixture_sha256
from report import markdown_report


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
    prompt_path = directory / "prompt.txt"
    work = directory / "project"
    fingerprint = meta.get("fixture_sha256")
    fingerprint_source = "runner" if fingerprint else None
    if not fingerprint and prompt_path.is_file() and (work / "sources").is_dir():
        fingerprint = fixture_sha256(directory)
        fingerprint_source = "collected participant workspace"
    inputs = dict(meta.get("sha256", {}))
    if "prompt.txt" not in inputs and prompt_path.is_file():
        inputs["prompt.txt"] = file_digest(prompt_path)
    for source in sorted((work / "sources").glob("*.txt")):
        relative = str(source.relative_to(work))
        if relative not in inputs:
            inputs[relative] = file_digest(source)
    shared = paired_config_sha256(work / "config/models.json", inputs.get("config/models.json"),
                                  meta.get("provider", "openai"), meta.get("recommendation"))
    return {"fixture_sha256": fingerprint, "fixture_sha256_source": fingerprint_source,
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
    client_kind = meta.get("client_kind", "codex")
    if client_kind == "codex":
        accounting = account_usage.summarize(directory, rates_file=rates_file)
        card = account_usage.STANDARD_PRICES.get(meta.get("provider", "openai"))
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
                and all(actor.get(key) is not None for key in account_usage.TOKEN_TYPES)):
            actor["usd"] = account_usage.cost_usd(actor, rates)
            used_rates[model] = rates
        roles.append(actor)
    costs = [Decimal(actor["usd"]) for actor in roles if actor["usd"] is not None]
    return {**accounting, "roles": roles, "price_basis": basis, "price_card": card,
            "rates_usd_per_million": used_rates,
            "cost_usd": str(sum(costs)) if len(costs) == len(roles) else None}


def trial_start(directory, meta):
    prompt_path = directory / "prompt.txt"
    if meta.get("started_at_utc"):
        return meta["started_at_utc"], "runner"
    if prompt_path.is_file():
        started = datetime.fromtimestamp(prompt_path.stat().st_mtime, timezone.utc)
        return started.isoformat(), "legacy prompt file modification time"
    return None, None


def trial_details(directory, rates_file):
    meta = json.loads((directory / "run.json").read_text())
    accounting = recorded_accounting(directory, meta, rates_file)
    root = next((role for role in accounting["roles"] if role["role"] == "root"), {})
    grade = grading.grade_run(directory)
    started, time_source = trial_start(directory, meta)
    trace = directory / "trace.jsonl"
    summary = {
        "case": meta["case"],
        "provider": meta.get("provider", "openai"),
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
        "started_at_utc": started,
    }
    return {
        "summary": summary, "time_source": time_source, "client_kind": meta.get("client_kind", "codex"),
        "grading_version": meta.get("grading", {}).get("version"),
        "exit_code": meta["exit_code"], "requested_child_effort": meta.get("requested_child_effort"),
        **({"client_effort": meta["client_effort"]} if "client_effort" in meta else {}),
        **input_fingerprints(directory, meta), "trace_sha256": file_digest(trace) if trace.is_file() else None,
        "client_observations": {key: meta[key] for key in ("observed_agents", "observed_root_models",
                                                           "reported_turn_usage", "error") if key in meta},
        "accounting": accounting, "assessment": grade, "answer": normalized_answer(directory),
    }


def write_snapshot(trials, directory):
    (directory / "details.json").write_text(json.dumps(trials, ensure_ascii=False, indent=2) + "\n")
    with (directory / "summary.csv").open("w", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(trials[0]["summary"]), lineterminator="\n")
        writer.writeheader()
        writer.writerows(trial["summary"] for trial in trials)
    (directory / "summary.md").write_text(markdown_report(trials))


def archive(directories, results, rates_file):
    directories = [directory.resolve(strict=True) for directory in directories]
    if len(directories) != len(set(directories)):
        raise ValueError("The same run directory was selected more than once")
    trials = [trial_details(directory, rates_file) for directory in directories]
    trials.sort(key=lambda trial: tuple(str(trial["summary"][key] or "") for key in
                                         ("case", "provider", "requested_model", "requested_effort",
                                          "recommendation", "started_at_utc")))
    results.mkdir(parents=True, exist_ok=True)
    prefix = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H%M%SZ-%f-")
    with tempfile.TemporaryDirectory(dir=results) as staging:
        prepared = Path(tempfile.mkdtemp(dir=staging, prefix=prefix))
        write_snapshot(trials, prepared)
        snapshot = prepared.rename(results / prepared.name)
    print(f"Saved {len(trials)} trials: {snapshot / 'summary.md'}", flush=True)
    return int(any(trial["exit_code"] != 0 for trial in trials))


def snapshot_order(path):
    # Older snapshot names contain only a UTC second and a random suffix.
    name = path.parent.name
    second, _, suffix = name.partition("Z-")
    fraction, _, _ = suffix.partition("-")
    return second, fraction if fraction.isdigit() and len(fraction) == 6 else "000000", name
