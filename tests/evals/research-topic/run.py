"""Run one research eval and keep its inputs, response, and client trace."""

import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

from clients import client_command, read_client_result


SUITE = Path(__file__).resolve().parent
REPO = SUITE.parents[2]
CASES = json.loads((SUITE / "cases.json").read_text())


def fixture_sha256(run_dir):
    """Hash the prompt, project files and skill discovery links independently of the run location."""
    work = (run_dir / "project").resolve()
    if not (work / "sources").is_dir():
        raise ValueError("Missing source collection for the fixture digest")
    prompt_hash = hashlib.sha256((run_dir / "prompt.txt").read_bytes()).hexdigest()
    entries = [["prompt.txt", "file", prompt_hash]]
    for entry in sorted(work.iterdir()):
        if entry.name == ".git":
            continue
        paths = sorted(entry.rglob("*")) if entry.is_dir() and not entry.is_symlink() else [entry]
        for path in paths:
            name = "project/" + path.relative_to(work).as_posix()
            if path.is_symlink():
                target = path.resolve(strict=True).relative_to(work).as_posix()
                entries.append([name, "link", target])
            elif path.is_file():
                entries.append([name, "file", hashlib.sha256(path.read_bytes()).hexdigest()])
    manifest = json.dumps(entries, ensure_ascii=True, separators=(",", ":")).encode("ascii")
    return hashlib.sha256(manifest).hexdigest()


def routing_config(config, provider, recommendation):
    if provider not in config["providers"]:
        raise ValueError(f"No tier mapping for provider {provider!r} in the model configuration")
    config["defaults"]["selection"] = "recommended"
    recommendations = config["skills"]["research-topic"].get("recommendations", {})
    if recommendation == "present":
        assignment = recommendations.get(provider)
        if not assignment:
            raise ValueError(f"No research-topic recommendation for {provider!r}. "
                             "Supply the candidate recommendation with --models-config.")
        if (not isinstance(assignment, dict) or not isinstance(assignment.get("scope"), str)
                or not assignment["scope"].strip()):
            raise ValueError(f"Missing recommendation scope for {provider!r}")
        for role in ("language_researcher", "source_reviewer"):
            tier = assignment.get(role)
            if tier in ("inherit", "session"):
                continue
            model = config["providers"][provider].get(tier)
            if isinstance(model, dict):
                model = model.get("model")
            if not isinstance(model, str) or not model.strip():
                raise ValueError(f"No model for recommended {role} tier {tier!r} on {provider!r}")
    else:
        recommendations.pop(provider, None)


def prepare_project(args, work):
    work.mkdir()
    subprocess.run(["git", "init", "--quiet", str(work)], check=True)
    shutil.copytree(SUITE / "sources", work / "sources")
    prompt = CASES[args.case]["prompt"]
    if args.case in ("extraction", "review"):
        for source in sorted((work / "sources").glob("*.txt")):
            prompt += f"\n\n{source.name}\n{source.read_text().rstrip()}"
        return prompt

    for name in ("rules", "config", "skills"):
        shutil.copytree(REPO / name, work / name)
    settings = work / "config/models.json"
    if args.models_config:
        shutil.copyfile(args.models_config, settings)
    if args.case == "routing":
        config = json.loads(settings.read_text())
        routing_config(config, args.provider, args.recommendation)
        settings.write_text(json.dumps(config, indent=2) + "\n")

    catalog = work / (".claude" if args.client == "claude" else ".agents") / "skills"
    catalog.mkdir(parents=True)
    for skill in sorted((work / "skills").glob("*/SKILL.md")):
        if skill.read_text().strip():
            (catalog / skill.parent.name).symlink_to(skill.parent)
    if args.client == "claude":
        prompt = prompt.replace("$research-topic", "/research-topic")
    if args.case in ("cost", "routing"):
        prompt = prompt.replace("{child_effort}", args.effort or "medium")
    if args.case == "routing" and args.provider != "openai":
        # Custom endpoint names can be independent of the client and model name.
        prompt += f" Klucz aktywnego dostawcy w konfiguracji modeli to {args.provider}."
    return prompt


def run_case(args, run):
    work = run / "project"
    metadata = {
        "case": args.case, "provider": args.provider, "client_kind": args.client, "client": None,
        "requested_model": args.model, "requested_effort": args.effort,
        "requested_child_effort": (args.effort or "medium") if args.case in ("cost", "routing") else None,
        "recommendation": args.recommendation, "reported_turn_usage": [],
        "started_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    started = time.monotonic()
    try:
        prompt = prepare_project(args, work)
        prompt_file = run / "prompt.txt"
        prompt_file.write_text(prompt)
        metadata["fixture_sha256"] = fixture_sha256(run)
        files = sorted((work / "sources").glob("*.txt"))
        for name in ("skills/research-topic/SKILL.md", "config/agent-tiers.md", "config/models.json"):
            if (work / name).is_file():
                files.append(work / name)
        metadata["sha256"] = {str(f.relative_to(work)): hashlib.sha256(f.read_bytes()).hexdigest()
                              for f in files}
        metadata["sha256"]["prompt.txt"] = hashlib.sha256(prompt_file.read_bytes()).hexdigest()
        metadata["client"] = subprocess.check_output(
            [args.client, "--version"], cwd=work, text=True, stderr=subprocess.DEVNULL).strip()
        command = client_command(args, run)
        with (run / "trace.jsonl").open("w") as trace, (run / "stderr.log").open("w") as log:
            result = subprocess.run(command, cwd=work, input=prompt, text=True, stdout=trace, stderr=log)
        metadata["exit_code"] = result.returncode
        read_client_result(args.client, run, metadata)
        if result.returncode and "error" not in metadata:
            metadata["error"] = f"{args.client} exited with status {result.returncode}; see stderr.log"
    except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError) as error:
        metadata["exit_code"] = metadata.get("exit_code") or 1
        metadata["error"] = str(error)

    metadata["seconds"] = round(time.monotonic() - started, 2)
    (run / "run.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + "\n")
    if metadata.get("error"):
        print(metadata["error"], file=sys.stderr)
    print(f"Client exit {metadata['exit_code']}. Grade using the rubric and saved trace.")
    return metadata["exit_code"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", choices=CASES)
    parser.add_argument("--provider", default="openai", help="Provider key in the model configuration")
    parser.add_argument("--client", choices=("codex", "claude"),
                        help="Defaults to claude for anthropic and codex for other providers")
    parser.add_argument("--model", required=True, help="Exact candidate model ID")
    parser.add_argument("--effort", help="Root reasoning effort, also requested for children in cost/routing")
    parser.add_argument("--models-config", type=Path, help="Copy this model configuration into the fixture")
    parser.add_argument("--recommendation", choices=("present", "absent"),
                        help="Vary the isolated skill configuration for the routing case")
    parser.add_argument("--run-dir", type=Path, help="Create this new directory for the raw evidence")
    args = parser.parse_args()
    if (args.case == "routing") != bool(args.recommendation):
        parser.error("Select --recommendation exactly when running the routing case")
    args.client = args.client or ("claude" if args.provider == "anthropic" else "codex")
    if args.client == "claude" and args.provider != "anthropic":
        parser.error("Use --provider anthropic for the Claude Code adapter")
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
