"""Display a recorded research evaluation, run selected scenarios live, or grade saved runs locally."""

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
from run import CASES, fixture_sha256, routing_config
from report import markdown_report


SUITE = Path(__file__).resolve().parent
DEFAULT_CONFIG = SUITE.parents[2] / "config" / "models.json"


def run_matrix(args):
    scenarios = list(CASES) if "all" in args.scenario else list(dict.fromkeys(args.scenario))
    config = json.loads(args.models_config.read_text())
    if any(CASES[case].get("paired") for case in scenarios):
        routing_config(config, args.provider, "present")
    if args.child_effort and not any("{child_effort}" in CASES[c]["prompt"] for c in scenarios):
        raise ValueError("--child-effort requires a scenario that specifies child effort")

    pairs = list(product(scenarios, dict.fromkeys(args.model), dict.fromkeys(args.effort or ["medium"])))
    attempts = sum(2 if CASES[case].get("paired") else 1 for case, _, _ in pairs)
    print(f"Starting {attempts} live attempts with the participant CLI.", flush=True)
    raw = Path(tempfile.mkdtemp(prefix="research-matrix-"))
    print(f"Raw runs: {raw}", flush=True)

    def run_pair(item):
        index, (case, model, effort) = item
        conditions = (None,)
        if CASES[case].get("paired"):
            conditions = ("absent", "present") if index % 2 else ("present", "absent")
        runs = []
        for condition in conditions:
            directory = raw / f"{index + 1:03d}-{condition or case}"
            command = [sys.executable, str(SUITE / "run.py"), case,
                       "--provider", args.provider, "--model", model, "--effort", effort,
                       "--models-config", str(args.models_config),
                       "--run-dir", str(directory)]
            if condition:
                command.extend(["--recommendation", condition])
            if args.child_effort and "{child_effort}" in CASES[case]["prompt"]:
                command.extend(["--child-effort", args.child_effort])
            if args.client:
                command.extend(["--client", args.client])
            print(f"{case}: {args.provider}/{model}, effort {effort}, recommendation {condition or 'as configured'}", flush=True)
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
    prefix = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H%M%SZ-%f-")
    with tempfile.TemporaryDirectory(dir=results) as staging:
        prepared = Path(tempfile.mkdtemp(dir=staging, prefix=prefix))
        (prepared / "details.json").write_text(json.dumps(trials, ensure_ascii=False, indent=2) + "\n")
        with (prepared / "summary.csv").open("w", newline="") as stream:
            writer = csv.DictWriter(stream, fieldnames=list(trials[0]["summary"]), lineterminator="\n")
            writer.writeheader()
            writer.writerows(trial["summary"] for trial in trials)
        (prepared / "summary.md").write_text(markdown_report(trials))
        snapshot = prepared.rename(results / prepared.name)
    print(f"Saved {len(trials)} trials: {snapshot / 'summary.md'}", flush=True)
    return int(any(trial["exit_code"] != 0 for trial in trials))


def snapshot_order(path):
    # Older snapshot names contain only a UTC second and a random suffix.
    name = path.parent.name
    second, _, suffix = name.partition("Z-")
    fraction, _, _ = suffix.partition("-")
    return second, fraction if fraction.isdigit() and len(fraction) == 6 else "000000", name


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--report", type=Path, metavar="DETAILS_JSON",
                      help="Print Markdown from a saved details.json (default: latest snapshot in --results-dir)")
    mode.add_argument("--collect", type=Path, nargs="+", metavar="RAW_RUN",
                      help="Grade saved run directories and archive a new snapshot without executing a model")
    mode.add_argument("--live", action="store_true", help="Launch participant CLI sessions that consume model usage")
    parser.add_argument("--results-dir", type=Path, default=SUITE / "results",
                        help="Directory for snapshots (default: the suite's results directory)")
    parser.add_argument("--rates-file", type=Path, help="Provider-specific USD token rates for live runs or collection")
    parser.add_argument("--jobs", type=int, choices=range(1, 6),
                        help="Live scenario/model/effort combinations to run concurrently (default: 1)")
    parser.add_argument("--provider", help="Provider key for live runs (default: openai)")
    parser.add_argument("--client", choices=("codex", "claude"), help="CLI adapter (default: selected by provider)")
    parser.add_argument("--models-config", type=Path, help="Model configuration to copy into each live workspace")
    parser.add_argument("--scenario", choices=[*CASES, "all"], action="append",
                        help="Live scenario (repeatable, default: routing); all selects every case")
    parser.add_argument("--model", action="append", help="Live starting model ID (required with --live, repeatable)")
    parser.add_argument("--effort", action="append", help="Starting-model reasoning effort (repeatable, normally medium; use default to omit the client setting)")
    parser.add_argument("--child-effort", help="Fix child reasoning effort in scenarios with {child_effort}; use default for provider defaults")
    args = parser.parse_args()
    if not args.live and any((args.model, args.effort, args.child_effort, args.jobs, args.provider,
                              args.client, args.models_config, args.scenario)):
        parser.error("Model, provider, scenario, effort and job options require --live")
    if args.rates_file and not (args.live or args.collect):
        parser.error("--rates-file requires --live or --collect")
    try:
        if args.rates_file and not args.rates_file.is_file():
            raise ValueError(f"Price file does not exist: {args.rates_file}")
        if args.live:
            if not args.model:
                parser.error("--live requires at least one --model")
            args.provider = args.provider or "openai"
            if args.client == "claude" and args.provider != "anthropic":
                parser.error("Use --provider anthropic for the Claude Code adapter")
            args.jobs = args.jobs or 1
            args.models_config = args.models_config or DEFAULT_CONFIG
            args.scenario = args.scenario or ["routing"]
            return archive(run_matrix(args), args.results_dir, args.rates_file)
        if args.collect:
            return archive(args.collect, args.results_dir, args.rates_file)
        path = args.report
        if not path:
            snapshots = sorted(args.results_dir.glob("*/details.json"), key=snapshot_order)
            if not snapshots:
                raise ValueError(f"No details.json snapshots found in {args.results_dir}")
            path = snapshots[-1]
        print(markdown_report(json.loads(path.read_text())), end="")
        return 0
    except (KeyError, OSError, ValueError) as exc:
        parser.exit(2, f"matrix: {exc}\n")


if __name__ == "__main__":
    sys.exit(main())
