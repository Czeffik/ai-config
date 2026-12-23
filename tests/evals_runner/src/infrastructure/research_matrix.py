"""Run and collect research matrix trials and saved reports."""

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

from infrastructure.artifacts import RUNNER
from infrastructure.delivery_publication import diagnostic_observations
from infrastructure.decision_inputs import measured_revision
from infrastructure.fact_inputs import DIAGNOSTICS
from infrastructure.fixtures import CASES, prepare_settings, trial_settings
from infrastructure.report_store import publish, validate_current
from infrastructure.snapshots import archive, snapshot_order


def presets():
    return json.loads((DIAGNOSTICS / "presets.json").read_text())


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


def publish_live_diagnostics(raw, rates_file, pages):
    observations = []
    rejected = False
    for path in sorted(raw.glob("*/run.json")):
        try:
            observations.extend(diagnostic_observations([path.parent], rates_file))
        except (KeyError, OSError, TypeError, ValueError, AttributeError) as error:
            rejected = True
            print(f"matrix: excluded diagnostic {path.parent.name}: {error}", file=sys.stderr)
    if observations:
        publish(observations, pages=pages)
    return rejected


def execute(args, markdown_report, pages):
    if args.rates_file and not args.rates_file.is_file():
        raise ValueError(f"Price file does not exist: {args.rates_file}")
    if args.live:
        if not args.publish:
            return archive(run_matrix(args), args.results_dir, args.rates_file, markdown_report)
        validate_current()
        args.measured_revision = measured_revision()
        raw = Path(tempfile.mkdtemp(prefix="research-matrix-"))
        try:
            directories = run_matrix(args, raw=raw)
        finally:
            rejected = publish_live_diagnostics(raw, args.rates_file, pages)
        status = archive(directories, args.results_dir, args.rates_file, markdown_report) if directories else 0
        return status or int(rejected)
    if args.collect:
        directories = args.collect
        if args.publish:
            observations = diagnostic_observations(directories, args.rates_file)
            publish(observations, pages=pages)
            directories = [directory for directory, item in zip(directories, observations)
                           if item.status != "interrupted"]
        return archive(directories, args.results_dir, args.rates_file, markdown_report) if directories else 0
    path = args.report
    if path is None:
        snapshots = sorted(args.results_dir.glob("*/details.json"), key=snapshot_order)
        if not snapshots:
            raise ValueError(f"No details.json snapshots found in {args.results_dir}")
        path = snapshots[-1]
    print(markdown_report(json.loads(path.read_text())), end="")
    return 0
