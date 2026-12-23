"""Display a recorded research evaluation, run selected scenarios live, or grade saved runs locally."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from itertools import product
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
from threading import Event

from artifacts import RUNNER, SUITE
from delivery_publication import diagnostic_observations
from decision_inputs import measured_revision
from fact_checks import DIAGNOSTICS
from fixtures import CASES, DEFAULT_CONFIG, prepare_settings, trial_settings
from model_settings import selection
from report import markdown_report
from report_store import publish, validate_current
from snapshots import archive, file_digest, input_fingerprints, normalized_answer, snapshot_order, trial_details


PRESETS = json.loads((DIAGNOSTICS / "presets.json").read_text())


def conditions_for(case, index):
    if CASES[case].get("paired"):
        return ("absent", "present") if index % 2 else ("present", "absent")
    return (None,)


def trial_command(args, directory, case, model, effort, condition):
    command = [sys.executable, str(RUNNER / "run.py"), "--live", case,
               "--provider", args.provider, "--model", model, "--effort", effort,
               "--models-config", str(args.models_config), "--run-dir", str(directory)]
    if revision := getattr(args, "measured_revision", None):
        command.extend(["--measured-revision", revision])
    if condition:
        command.extend(["--recommendation", condition])
    if args.child_effort and "{child_effort}" in CASES[case]["prompt"]:
        command.extend(["--child-effort", args.child_effort])
    if args.client:
        command.extend(["--client", args.client])
    return command


def run_trial(command, stop):
    with subprocess.Popen(command, start_new_session=True) as process:
        while not stop.is_set():
            try:
                process.wait(timeout=0.1)
                return
            except subprocess.TimeoutExpired:
                continue
        try:
            os.killpg(process.pid, signal.SIGINT)
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        except ProcessLookupError:
            pass


def run_pair(args, raw, stop, item):
    index, (case, model, effort) = item
    runs = []
    for condition in conditions_for(case, index):
        if stop.is_set():
            break
        directory = raw / f"{index + 1:03d}-{condition or case}"
        print(f"{case}: {args.provider}/{model}, effort {effort}, recommendation {condition or 'as configured'}", flush=True)
        run_trial(trial_command(args, directory, case, model, effort, condition), stop)
        if stop.is_set():
            break
        if not (directory / "run.json").is_file():
            raise ValueError(f"Runner did not save metadata for {model}/{effort}/{condition} in {raw}")
        runs.append(directory)
    return runs


def run_matrix(args, *, raw=None):
    scenarios = list(CASES) if "all" in args.scenario else list(dict.fromkeys(args.scenario))
    config = json.loads(args.models_config.read_text())
    if args.child_effort is not None and not any("{child_effort}" in CASES[case]["prompt"] for case in scenarios):
        raise ValueError("--child-effort requires a scenario that specifies child effort")

    pairs = list(product(scenarios, dict.fromkeys(args.model), dict.fromkeys(args.effort or ["medium"])))
    effort_labels = {}
    for i, (case, model, effort) in enumerate(pairs):
        for condition in conditions_for(case, i):
            _, client_effort = prepare_settings(trial_settings(args, case, model, effort, condition), config)
            first = effort_labels.setdefault(client_effort, effort)
            if first != effort:
                raise ValueError(f"Efforts {first!r} and {effort!r} both map to {client_effort!r} "
                                 f"for provider {args.provider!r} and client {args.client!r}. Choose one.")
    attempts = sum(len(conditions_for(case, i)) for i, (case, _, _) in enumerate(pairs))
    print(f"Starting {attempts} live attempts with the participant CLI.", flush=True)
    if raw is None:
        raw = Path(tempfile.mkdtemp(prefix="research-matrix-"))
    print(f"Raw runs: {raw}", flush=True)
    stop = Event()
    with ThreadPoolExecutor(max_workers=args.jobs) as pool:
        try:
            runs = pool.map(partial(run_pair, args, raw, stop), enumerate(pairs))
            return [directory for pair in runs for directory in pair]
        except BaseException:
            stop.set()
            pool.shutdown(cancel_futures=True)
            raise


def apply_preset(args, parser):
    if args.model or args.provider or args.scenario:
        parser.error("--preset cannot be combined with --provider, --scenario or --model")
    preset = PRESETS[args.preset]
    for key in ("provider", "scenario", "effort"):
        if not isinstance(preset.get(key), str) or not preset[key].strip():
            parser.error(f"Expected a nonempty {key} in preset {args.preset!r}")
    if preset["scenario"] not in CASES:
        parser.error(f"Unknown scenario in preset {args.preset!r}")
    models = preset.get("models")
    if not isinstance(models, list) or not models or not all(isinstance(m, str) and m.strip() for m in models):
        parser.error(f"Expected a list of model IDs in preset {args.preset!r}")
    args.scenario = [preset["scenario"]]
    args.provider = preset["provider"]
    args.model = models
    args.effort = args.effort or [preset["effort"]]


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--report", type=Path, metavar="DETAILS_JSON",
                      help="Print Markdown from a saved details.json (default: latest snapshot in --results-dir)")
    mode.add_argument("--collect", type=Path, nargs="+", metavar="RAW_RUN",
                      help="Grade saved run directories and archive a new snapshot without executing a model")
    mode.add_argument("--live", action="store_true", help="Launch participant CLI sessions that consume model usage")
    parser.add_argument("--publish", action="store_true", help="Refresh published metrics from verified receipts")
    parser.add_argument("--results-dir", type=Path, default=SUITE / "results",
                        help="Directory for snapshots (default: the suite's results directory)")
    parser.add_argument("--rates-file", type=Path, help="Provider-specific USD token rates for live runs or collection")
    parser.add_argument("--jobs", type=int, choices=range(1, 6),
                        help="Live scenario/model/effort combinations to run concurrently (default: 1)")
    parser.add_argument("--provider", help="Provider key for live runs (default: openai)")
    parser.add_argument("--client", choices=("codex", "claude"), help="CLI adapter (default: selected by provider)")
    parser.add_argument("--models-config", type=Path, help="Model configuration to copy into each live workspace")
    parser.add_argument("--preset", choices=PRESETS,
                        help="Saved live scenario, provider and coordinator list; --effort replaces its default effort")
    parser.add_argument("--scenario", choices=[*CASES, "all"], action="append",
                        help="Live scenario (repeatable, default: routing); all selects every case")
    parser.add_argument("--model", action="append", help="Live starting model ID (repeatable, required without --preset)")
    parser.add_argument("--effort", choices=selection.EFFORTS, action="append",
                        help="Starting-model reasoning effort (repeatable, normally medium; use default to omit the client setting)")
    parser.add_argument("--child-effort", choices=selection.EFFORTS,
                        help="Fix child reasoning effort in scenarios with {child_effort}; use default for provider defaults")
    args = parser.parse_args(argv)
    if args.publish and not (args.live or args.collect):
        parser.error("--publish requires --live or --collect")
    if not args.live and any((args.model, args.effort, args.child_effort, args.jobs, args.provider,
                              args.client, args.models_config, args.scenario, args.preset)):
        parser.error("Model, provider, scenario, preset, effort and job options require --live")
    if args.rates_file and not (args.live or args.collect):
        parser.error("--rates-file requires --live or --collect")
    if args.live:
        if args.preset:
            apply_preset(args, parser)
        if not args.model:
            parser.error("--live requires --preset or at least one --model")
        args.provider = args.provider or "openai"
        args.client = args.client or ("claude" if args.provider == "anthropic" else "codex")
        if args.client == "claude" and args.provider != "anthropic":
            parser.error("Use --provider anthropic for the Claude Code adapter")
        args.jobs = args.jobs or 1
        args.models_config = args.models_config or DEFAULT_CONFIG
        args.scenario = args.scenario or ["routing"]
    return args


def publish_live_diagnostics(raw, rates_file):
    observations = []
    rejected = False
    for path in sorted(raw.glob("*/run.json")):
        try:
            observations.extend(diagnostic_observations([path.parent], rates_file))
        except (KeyError, OSError, TypeError, ValueError, AttributeError) as error:
            rejected = True
            print(f"matrix: excluded diagnostic {path.parent.name}: {error}", file=sys.stderr)
    if observations:
        publish(observations)
    return rejected


def main(argv=None):
    args = parse_args(argv)
    try:
        if args.rates_file and not args.rates_file.is_file():
            raise ValueError(f"Price file does not exist: {args.rates_file}")
        if args.live:
            if not args.publish:
                return archive(run_matrix(args), args.results_dir, args.rates_file)
            validate_current()
            args.measured_revision = measured_revision()
            raw = Path(tempfile.mkdtemp(prefix="research-matrix-"))
            try:
                directories = run_matrix(args, raw=raw)
            finally:
                rejected = publish_live_diagnostics(raw, args.rates_file)
            status = archive(directories, args.results_dir, args.rates_file) if directories else 0
            return status or int(rejected)
        if args.collect:
            directories = args.collect
            if args.publish:
                observations = diagnostic_observations(directories, args.rates_file)
                publish(observations)
                directories = [directory for directory, item in zip(directories, observations)
                               if item.status != "interrupted"]
            return archive(directories, args.results_dir, args.rates_file) if directories else 0
        path = args.report
        if path is None:
            snapshots = sorted(args.results_dir.glob("*/details.json"), key=snapshot_order)
            if not snapshots:
                raise ValueError(f"No details.json snapshots found in {args.results_dir}")
            path = snapshots[-1]
        print(markdown_report(json.loads(path.read_text())), end="")
        return 0
    except (KeyError, OSError, TypeError, ValueError, AttributeError) as exc:
        print(f"matrix: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
