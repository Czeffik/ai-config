"""Run one research eval and keep its inputs, response, and client trace."""

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from uuid import uuid4

from clients import client_command, read_client_result
from fact_checks import answer_key
from fixtures import (
    CASES, DEFAULT_CONFIG, file_digest, fixture_sha256, prepare_settings, save_participant_inputs, trial_settings,
)
from decision_inputs import digest, measured_revision
from grading import rubric
from model_settings import selection
from research_roles import child_assignments
from review_evidence import evidence
from snapshots import accounting_receipt_digest, claude_trace_accounting, trial_accounting


def write_metadata(run, metadata):
    temporary = run / ".run.json.tmp"
    temporary.write_text(json.dumps(metadata, ensure_ascii=False, indent=2, allow_nan=False) + "\n")
    temporary.replace(run / "run.json")


def client_version(args, work):
    return subprocess.check_output(
        [args.client, "--version"], cwd=work, text=True, stderr=subprocess.DEVNULL).strip()


def invoke_client(args, run, prompt, metadata):
    work = run / "project"
    command = client_command(args, run, metadata["client_effort"])
    metadata["client"] = metadata["client"] or client_version(args, work)
    with (run / "trace.jsonl").open("w") as trace, (run / "stderr.log").open("w") as log:
        result = subprocess.run(command, cwd=work, input=prompt, text=True, stdout=trace, stderr=log)
    metadata["exit_code"] = result.returncode
    read_client_result(args.client, run, metadata)
    if result.returncode and "error" not in metadata:
        metadata["error"] = f"{args.client} exited with status {result.returncode}; see stderr.log"


def save_grading_inputs(run, metadata):
    observations = evidence(run, metadata)
    observations.pop("answer")
    saved = run / "observations.json"
    saved.write_text(json.dumps(observations, ensure_ascii=False, indent=2) + "\n")
    answer = run / "answer.txt"
    return {
        "version": 1, "answer_key": answer_key(metadata["case"]),
        "answer_sha256": file_digest(answer) if answer.is_file() else None,
        "observations_sha256": file_digest(saved), "trace_sha256": file_digest(run / "trace.jsonl"),
    }


def save_publication_usage(run, metadata):
    publication = metadata["publication"]
    trace = run / "trace.jsonl"
    if trace.is_file() and "accounting_sha256" not in publication:
        trace_hash = file_digest(trace)
        if metadata["client_kind"] == "claude":
            accounting = claude_trace_accounting(trace)
        else:
            accounting = trial_accounting(run, metadata, None)
        evidence = {"trace_sha256": trace_hash, "accounting": accounting}
        publication.update(evidence, accounting_sha256=accounting_receipt_digest(publication | evidence))


def check_publication_revision(publication):
    try:
        if measured_revision() != publication["revision"]:
            raise ValueError("Measured research inputs changed during execution")
    except (OSError, ValueError, subprocess.CalledProcessError):
        publication["state"] = "invalid"
        raise


def run_case(args, run):
    metadata = {
        **trial_settings(args, args.case, args.model, args.effort, args.recommendation),
        "client": None, "rubric": rubric(args.case), "reported_turn_usage": [],
        "started_at_utc": datetime.now(timezone.utc).isoformat(timespec="microseconds"),
    }
    expected_revision = getattr(args, "measured_revision", None)
    try:
        revision = measured_revision()
    except (OSError, ValueError, subprocess.CalledProcessError):
        if expected_revision:
            raise
        revision = None
    if expected_revision and revision != expected_revision:
        raise ValueError("Measured research inputs changed before launch")
    started = time.monotonic()
    try:
        try:
            config_text = (args.models_config or DEFAULT_CONFIG).read_text()
            config, metadata["client_effort"] = prepare_settings(metadata, json.loads(config_text))
            if args.recommendation:
                config_text = json.dumps(config, indent=2) + "\n"
            prompt, fingerprints = save_participant_inputs(args, run, config_text, metadata["requested_child_effort"])
            metadata.update(fingerprints)
            if revision:
                metadata["client"] = client_version(args, run / "project")
                children = child_assignments(metadata, config, metadata["requested_model"])
                metadata["publication"] = {
                    "version": 1, "id": uuid4().hex, "revision": revision, "state": "started",
                    "team": [["coordinator", metadata["requested_model"], metadata["client_effort"] or "default"],
                             *[[role, member.model, member.effort or "default"] for role, member in sorted(children.items())]],
                    "rubric_sha256": digest(metadata["rubric"]),
                    "answer_key_sha256": digest(answer_key(metadata["case"])),
                }
                write_metadata(run, metadata)
            invoke_client(args, run, prompt, metadata)
            metadata["seconds"] = round(time.monotonic() - started, 2)
            if metadata["exit_code"] == 0:
                metadata["grading"] = save_grading_inputs(run, metadata)
        except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.CalledProcessError) as error:
            metadata["exit_code"] = metadata.get("exit_code") or 1
            metadata["error"] = str(error)

        metadata.setdefault("seconds", round(time.monotonic() - started, 2))
        if publication := metadata.get("publication"):
            publication["state"] = "complete"
            try:
                check_publication_revision(publication)
            except (OSError, ValueError, subprocess.CalledProcessError) as error:
                metadata["exit_code"] = metadata.get("exit_code") or 1
                metadata["error"] = str(error)
            else:
                save_publication_usage(run, metadata)
        write_metadata(run, metadata)
    except KeyboardInterrupt:
        if publication := metadata.get("publication"):
            metadata.setdefault("seconds", round(time.monotonic() - started, 2))
            if publication["state"] != "invalid":
                publication["state"] = "interrupted"
                try:
                    check_publication_revision(publication)
                except (OSError, ValueError, subprocess.CalledProcessError) as error:
                    print(f"Diagnostic evidence excluded: {error}", file=sys.stderr)
                else:
                    save_publication_usage(run, metadata)
            write_metadata(run, metadata)
        raise
    if metadata.get("error"):
        print(metadata["error"], file=sys.stderr)
    print(f"Client exit {metadata['exit_code']}. Use grading.py on the run directory to check the verdict offline.")
    return metadata["exit_code"]


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", required=True, help="Start a paid participant session")
    parser.add_argument("case", choices=CASES)
    parser.add_argument("--provider", default="openai", help="Provider key in the model configuration")
    parser.add_argument("--client", choices=("codex", "claude"),
                        help="Defaults to claude for anthropic and codex for other providers")
    parser.add_argument("--model", required=True, help="Exact candidate model ID")
    parser.add_argument("--effort", choices=selection.EFFORTS,
                        help="Starting-model reasoning effort (default leaves the client setting unset)")
    parser.add_argument("--child-effort", choices=selection.EFFORTS,
                        help="Override child effort for prompts with {child_effort} (default: root effort or medium)")
    parser.add_argument("--models-config", type=Path, help="Copy this model configuration into the fixture")
    parser.add_argument("--recommendation", choices=("present", "absent"),
                        help="Vary the isolated skill configuration for the routing case")
    parser.add_argument("--measured-revision", help=argparse.SUPPRESS)
    parser.add_argument("--run-dir", type=Path, help="Create this new directory for the raw evidence")
    args = parser.parse_args()
    if bool(CASES[args.case].get("paired")) != bool(args.recommendation):
        parser.error("Select --recommendation exactly when running a paired scenario")
    if args.child_effort is not None and "{child_effort}" not in CASES[args.case]["prompt"]:
        parser.error("--child-effort requires a scenario that specifies child effort")
    args.client = args.client or ("claude" if args.provider == "anthropic" else "codex")
    if args.client == "claude" and args.provider != "anthropic":
        parser.error("Use --provider anthropic for the Claude Code adapter")
    return parser, args


def main():
    parser, args = parse_args()
    if args.run_dir is None:
        run = Path(tempfile.mkdtemp(prefix="research-eval-")).resolve()
    else:
        run = args.run_dir.resolve()
        try:
            run.mkdir(mode=0o700)
        except OSError as error:
            parser.error(str(error))
    print(f"Results: {run}", flush=True)
    return run_case(args, run)


if __name__ == "__main__":
    sys.exit(main())
