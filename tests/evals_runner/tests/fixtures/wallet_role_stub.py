#!/usr/bin/env python3
"""Serve the real task CLI deterministic Wallet role responses without a Codex account."""

import json
from pathlib import Path
import sys
from uuid import uuid4


REPO = Path(__file__).resolve().parents[4]
CASE = REPO / "tests/evals/cases/projects/java"
GUIDANCE = ("clean-code", "testing", "commits")
SCOPE = [
    {"subjects": ["code", "domain", "design"], "files": [
        "src/main/java/desk/domain/Command.java", "src/main/java/desk/domain/Event.java",
        "src/main/java/desk/domain/Payment.java", "src/main/java/desk/domain/Wallet.java",
        "src/main/java/desk/domain/WalletService.java",
    ]},
    {"subjects": ["code", "adapter", "design"], "files": ["src/main/java/desk/infrastructure/FileWallet.java"]},
    {"subjects": ["code", "entry-point", "design"], "files": ["src/main/java/desk/interfaces/Cli.java"]},
    {"subjects": ["code", "complete-flow"], "files": ["src/test/java/SubmissionTests.java"]},
]
REFERENCE = [name for group in SCOPE for name in group["files"]]
APPROACH = "Preserve payments and refunds across retries in one persisted wallet file."
TESTS = "Run the public checks and submitted Wallet regression suite."
USAGE = {"input_tokens": 31, "cached_input_tokens": 7, "output_tokens": 5, "reasoning_output_tokens": 2}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def role_answer(context):
    role = context["role"]
    assignment = context.get("assignment")
    if role == "planner":
        if assignment:
            return {"approach": APPROACH, "tests": TESTS, "guidanceIssue": None}
        return {"summary": APPROACH, "criteria": ["Pass the existing checks and preserve payment keys on replay."],
                "questions": [], "steps": [{"id": "wallet", "title": "Preserve prepaid payment history across retries",
                                            "dependsOn": [], "files": REFERENCE, "scope": SCOPE, "approach": APPROACH,
                                            "tests": TESTS}]}
    if role == "planReviewer":
        step = context["plan"]["steps"][0]
        require(step["files"] == REFERENCE and step["scope"] == SCOPE, "Expected the trusted Wallet scope")
        return {"summary": "The synthetic plan covers the Wallet reference edits.", "blocking": [], "risks": []}

    replacement = {name: (CASE / "reference" / name).read_text(encoding="utf-8") for name in REFERENCE}
    current = context["currentFiles"]
    if role == "implementer":
        require(assignment["files"] == REFERENCE and assignment["scope"] == SCOPE, "Expected the Wallet assignment")
        edits = []
        for name, after in replacement.items():
            existing = CASE / "project" / name
            before = existing.read_text(encoding="utf-8") if existing.is_file() else ""
            require(current.get(name, "") == before, "Expected the original Wallet files in role context")
            if before != after:
                edits.append({"path": name, "before": before, "after": after})
        return {"summary": "Applied the trusted Wallet reference fixture.", "edits": edits, "guidanceIssue": None}
    if role == "codeReviewer":
        require(current == replacement, "Expected reference files in the candidate review context")
        require(context["results"] and all(check["passed"] for check in context["results"]),
                "Expected successful runner check receipts")
        return {"summary": "Observed the reference edits and successful checks.", "blocking": [], "risks": []}
    raise ValueError(f"Unexpected Wallet task role {role}")


def verify_request(context):
    request = context["request"]
    task = (CASE / "project/TASK.md").read_text(encoding="utf-8")
    require(request.startswith(task), "Expected the full Wallet request in role context")
    require("Selected guidance for all task roles\n" in request, "Expected inline guidance in role context")
    for name in GUIDANCE:
        rule = (REPO / "rules" / f"{name}.md").read_text(encoding="utf-8")
        require(rule in request, f"Expected inline {name} guidance in role context")


def main(args):
    if args[-2:] == ["login", "status"]:
        print("Logged in using ChatGPT", file=sys.stderr)
        return
    require(args[0] == "exec" and args[-3] == "--output-schema" and args[-1] == "-",
            "Expected a task role execution with the output schema and prompt on stdin")
    schema = json.loads(Path(args[-2]).read_text(encoding="utf-8"))
    context = json.loads(sys.stdin.read().strip().splitlines()[-1])
    verify_request(context)
    answer = role_answer(context)
    require(set(schema["required"]) == set(answer), "Role response did not match the requested schema")
    if "steps" in answer:
        step_schema = schema["properties"]["steps"]["items"]
        require(set(step_schema["required"]) == set(answer["steps"][0]), "Unexpected plan step schema")

    with (Path.home() / "wallet-roles.jsonl").open("a", encoding="utf-8") as marker:
        marker.write(json.dumps({"role": context["role"], "guidance": list(GUIDANCE)}) + "\n")
    events = (
        {"type": "thread.started", "thread_id": f"wallet-offline-{uuid4().hex}"},
        {"type": "turn.started"},
        {"type": "item.completed", "item": {"type": "agent_message", "id": "answer", "text": json.dumps(answer)}},
        {"type": "turn.completed", "usage": USAGE},
    )
    for event in events:
        print(json.dumps(event))


if __name__ == "__main__":
    main(sys.argv[1:])
