"""Run one Codex research eval and keep its inputs, response, and trace."""

import argparse
import hashlib
import json
import shutil
import subprocess
import tempfile
import time
from pathlib import Path


suite = Path(__file__).resolve().parent
repo = suite.parents[2]
cases = json.loads((suite / "cases.json").read_text())
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("case", choices=cases)
parser.add_argument("--model", required=True, help="Exact candidate model ID")
parser.add_argument("--effort", help="Optional reasoning effort for the root agent")
parser.add_argument("--recommendation", choices=("present", "absent"),
                    help="Vary the isolated skill configuration for the routing case")
args = parser.parse_args()
if (args.case == "routing") != bool(args.recommendation):
    parser.error("Select --recommendation exactly when running the routing case")

# Given a clean project with the real skill layout and a fixed source collection.
run = Path(tempfile.mkdtemp(prefix="research-eval-"))
work = run / "project"
work.mkdir()
print(f"Results: {run}", flush=True)
subprocess.run(["git", "init", "--quiet", str(work)], check=True)
shutil.copytree(suite / "sources", work / "sources")
prompt = cases[args.case]["prompt"]
if args.case in ("extraction", "review"):
    for source in sorted((work / "sources").glob("*.txt")):
        prompt += f"\n\n{source.name}\n{source.read_text().rstrip()}"
else:
    for name in ("rules", "config", "skills"):
        shutil.copytree(repo / name, work / name)
    catalog = work / ".agents" / "skills"
    catalog.mkdir(parents=True)
    for skill in sorted((work / "skills").glob("*/SKILL.md")):
        if skill.read_text().strip():
            (catalog / skill.parent.name).symlink_to(skill.parent)

if args.case == "routing":
    settings = work / "config/models.json"
    config = json.loads(settings.read_text())
    config["defaults"]["selection"] = "recommended"
    if args.recommendation == "absent":
        del config["skills"]["research-topic"]["recommendations"]["openai"]
    settings.write_text(json.dumps(config, indent=2) + "\n")

# When the selected candidate receives only the case prompt and participant data.
command = [
    "codex", "exec", "--sandbox", "read-only", "--json",
    "--model", args.model, "--cd", str(work), "-o", str(run / "answer.txt"),
]
if args.effort:
    command.extend(["-c", f"model_reasoning_effort={json.dumps(args.effort)}"])
command.append("-")
(run / "prompt.txt").write_text(prompt)
started = time.monotonic()
with (run / "trace.jsonl").open("w") as trace, (run / "stderr.log").open("w") as log:
    result = subprocess.run(command, input=prompt, text=True, stdout=trace, stderr=log)

# Then preserve evidence for a grader even when the client or provider fails.
usage = []
with (run / "trace.jsonl").open() as trace:
    for line in trace:
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        if event.get("type") == "turn.completed" and "usage" in event:
            usage.append(event["usage"])
metadata = {
    "case": args.case, "requested_model": args.model, "requested_effort": args.effort,
    "recommendation": args.recommendation,
    "client": subprocess.check_output(["codex", "--version"], text=True).strip(),
    "seconds": round(time.monotonic() - started, 2), "exit_code": result.returncode,
    "reported_turn_usage": usage,
}
for relative in ("skills/research-topic/SKILL.md", "config/agent-tiers.md", "config/models.json"):
    saved = work / relative
    if saved.is_file():
        metadata.setdefault("sha256", {})[relative] = hashlib.sha256(saved.read_bytes()).hexdigest()
(run / "run.json").write_text(json.dumps(metadata, indent=2) + "\n")
print(f"Client exit {result.returncode}. Grade using the rubric and saved trace.")
raise SystemExit(result.returncode)
