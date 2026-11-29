"""Run paired recommendation trials or collect existing trials into a new Git snapshot."""

import argparse
import csv
import hashlib
import json
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from itertools import product
from pathlib import Path

import account_usage
import grading
from run import fixture_sha256, routing_config


SUITE = Path(__file__).resolve().parent
DEFAULT_CONFIG = SUITE.parents[2] / "config" / "models.json"
OPENAI_BASELINE = ("gpt-6.2-astra", "gpt-6.2-sol", "gpt-6-astra", "gpt-6.1-terra", "gpt-6-luna")


def run_matrix(args):
    config = json.loads(args.models_config.read_text())
    routing_config(config, args.provider, "present")

    models = args.model
    if not models:
        tiers = config["providers"][args.provider].values()
        models = OPENAI_BASELINE if args.provider == "openai" else [
            tier["model"] if isinstance(tier, dict) else tier for tier in tiers
        ]
    pairs = list(product(dict.fromkeys(models), dict.fromkeys(args.effort or ["medium"])))
    if not pairs:
        raise ValueError("Select at least one starting model with --model")

    raw = Path(tempfile.mkdtemp(prefix="research-matrix-"))
    print(f"Raw runs: {raw}", flush=True)

    def run_pair(item):
        index, (model, effort) = item
        conditions = ("absent", "present") if index % 2 else ("present", "absent")
        runs = []
        for condition in conditions:
            directory = raw / f"{index + 1:03d}-{condition}"
            command = [sys.executable, str(SUITE / "run.py"), "routing",
                       "--provider", args.provider, "--model", model, "--effort", effort,
                       "--recommendation", condition, "--models-config", str(args.models_config),
                       "--run-dir", str(directory)]
            if args.client:
                command.extend(["--client", args.client])
            print(f"Starting {args.provider}/{model}, {effort}, recommendation {condition}", flush=True)
            subprocess.run(command, check=False)
            if not (directory / "run.json").is_file():
                raise ValueError(f"Runner did not save metadata for {model}/{effort}/{condition} in {raw}")
            runs.append(directory)
        return runs

    with ThreadPoolExecutor(max_workers=args.jobs) as pool:
        return [directory for pair in pool.map(run_pair, enumerate(pairs)) for directory in pair]


def file_digest(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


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
    return {"fixture_sha256": fingerprint, "fixture_sha256_source": fingerprint_source, "input_sha256": inputs}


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


def trial_details(directory, rates_file):
    meta = json.loads((directory / "run.json").read_text())
    client_kind = meta.get("client_kind", "codex")
    if client_kind == "codex":
        accounting = account_usage.summarize(directory, rates_file=rates_file)
    else:
        cost = meta.get("reported_total_cost_usd")
        accounting = {"cost_usd": cost, "price_basis": "client-reported total USD",
                      "roles": [], "reported_model_usage": meta.get("reported_model_usage"),
                      "accounting_error": None if cost is not None else "No client-reported total."}
    root = next((role for role in accounting["roles"] if role["role"] == "root"), {})
    grade = grading.grade_run(directory)
    prompt_path = directory / "prompt.txt"
    started = meta.get("started_at_utc")
    time_source = "runner" if started else None
    if not started and prompt_path.is_file():
        started = datetime.fromtimestamp(prompt_path.stat().st_mtime, timezone.utc).isoformat()
        time_source = "legacy prompt file modification time"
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
        "summary": summary, "time_source": time_source, "client_kind": client_kind,
        "exit_code": meta["exit_code"], "requested_child_effort": meta.get("requested_child_effort"),
        **input_fingerprints(directory, meta), "trace_sha256": file_digest(trace) if trace.is_file() else None,
        "client_observations": {key: meta[key] for key in ("observed_agents", "observed_root_models",
                                                           "reported_turn_usage", "error") if key in meta},
        "accounting": accounting, "assessment": grade, "answer": normalized_answer(directory),
    }


def archive(directories, results, rates_file):
    directories = [directory.resolve(strict=True) for directory in directories]
    if len(directories) != len(set(directories)):
        raise ValueError("The same run directory was selected more than once")
    trials = [trial_details(directory, rates_file) for directory in directories]
    trials.sort(key=lambda trial: tuple(str(trial["summary"][key] or "") for key in
                                         ("case", "provider", "requested_model", "requested_effort",
                                          "recommendation", "started_at_utc")))
    results.mkdir(parents=True, exist_ok=True)
    prefix = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H%M%SZ-")
    snapshot = Path(tempfile.mkdtemp(dir=results, prefix=prefix))
    (snapshot / "details.json").write_text(json.dumps(trials, ensure_ascii=False, indent=2) + "\n")
    with (snapshot / "summary.csv").open("w", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(trials[0]["summary"]), lineterminator="\n")
        writer.writeheader()
        writer.writerows(trial["summary"] for trial in trials)
    print(f"Saved {len(trials)} trials: {snapshot}", flush=True)
    return int(any(trial["exit_code"] != 0 for trial in trials))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--jobs", type=int, default=1, choices=range(1, 6),
                        help="Number of model/effort pairs running concurrently")
    parser.add_argument("--provider", default="openai")
    parser.add_argument("--client", choices=("codex", "claude"), help="Default is selected by provider")
    parser.add_argument("--models-config", type=Path, default=DEFAULT_CONFIG)
    parser.add_argument("--rates-file", type=Path, help="Use provider-specific USD token rates for Codex accounting")
    parser.add_argument("--model", action="append", help="Starting model ID (repeatable)")
    parser.add_argument("--effort", action="append", help="Requested reasoning effort (repeatable, default medium)")
    parser.add_argument("--collect", type=Path, nargs="+", metavar="RAW_RUN",
                        help="Archive or grade existing run directories without executing a model")
    parser.add_argument("--results-dir", type=Path, default=SUITE / "results",
                        help="Parent directory in which to create a fresh snapshot")
    args = parser.parse_args()
    try:
        if args.rates_file and not args.rates_file.is_file():
            raise ValueError(f"Price file does not exist: {args.rates_file}")
        directories = args.collect or run_matrix(args)
        return archive(directories, args.results_dir, args.rates_file)
    except (KeyError, OSError, ValueError) as exc:
        parser.exit(2, f"matrix: {exc}\n")


if __name__ == "__main__":
    sys.exit(main())
