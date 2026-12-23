"""Local Codex CLI protocol fixture installed only on a test's private PATH."""

import json
import os
from pathlib import Path
import sys
from uuid import uuid4


def observation(args):
    project = Path.cwd()
    home = Path.home()
    codex = Path(os.environ["CODEX_HOME"])
    discovery = project / ".agents/skills"
    return {
        "args": args,
        "prompt": sys.stdin.read(),
        "sources": {p.name: p.read_text() for p in (project / "sources").iterdir()},
        "project": str(project),
        "contents": sorted(p.name for p in project.iterdir() if p.name != ".git"),
        "skills": {p.name: p.is_symlink() and p.resolve() == project / "skills" / p.name
                   for p in discovery.glob("*")},
        "home": str(home),
        "codex": str(codex),
        "leaks": [key for key in ("PRIVATE_MARKER", "CODEX_THREAD_ID") if key in os.environ],
        "personal_files": [str(p) for p in (home / ".agents/skills/personal/SKILL.md", codex / "AGENTS.md",
                                            codex / "hooks.json", codex / "config.toml")
                           if p.is_file() and "PRIVATE_MARKER" in p.read_text()],
    }


def main(args):
    directory = Path(__file__).parent
    if args == ["--version"]:
        (directory / "version-check").touch()
        print("codex-cli fixture")
        return 0
    thread = str(uuid4())
    (directory / "calls" / thread).write_text(json.dumps(observation(args)))
    print(json.dumps({"type": "thread.started", "thread_id": thread}))
    if (directory / "fail").exists():
        return 23
    if not (directory / "missing").exists():
        sessions = Path(os.environ["CODEX_HOME"]) / "sessions"
        sessions.mkdir()
        model = "other" if (directory / "fallback").exists() else args[args.index("--model") + 1]
        effort = next((json.loads(arg.split("=", 1)[1]) for arg in args
                       if arg.startswith("model_reasoning_effort=")), "fixture-client-default")
        record = {"type": "turn_context", "payload": {"model": model, "effort": effort}}
        (sessions / f"rollout-{thread}.jsonl").write_text(json.dumps(record) + "\n")
    Path(args[args.index("-o") + 1]).write_text("{}")
    for skill in Path(".agents/skills").glob("*/SKILL.md"):
        print(json.dumps({"type": "item.completed",
                          "item": {"type": "command_execution", "aggregated_output": skill.read_text()}}))
    if not (directory / "incomplete").exists():
        print(json.dumps({"type": "turn.completed", "usage": {"input_tokens": 31, "output_tokens": 7}}))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
