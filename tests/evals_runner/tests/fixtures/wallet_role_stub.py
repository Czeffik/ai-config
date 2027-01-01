#!/usr/bin/env python3
"""Respond to the current task CLI only through its offline Codex fixture transport."""

import json
from pathlib import Path
import sys
import time
from uuid import uuid4


REPO = Path(__file__).resolve().parents[4]
CASE = REPO / "tests/evals/cases/projects/java"
TEST = "src/test/java/SubmissionTests.java"
SCOPE = [
    {"subjects": ["code", "domain", "design"], "files": [
        "src/main/java/desk/domain/Command.java", "src/main/java/desk/domain/Event.java",
        "src/main/java/desk/domain/Payment.java", "src/main/java/desk/domain/Wallet.java",
        "src/main/java/desk/domain/WalletService.java",
    ]},
    {"subjects": ["code", "adapter", "design"], "files": ["src/main/java/desk/infrastructure/FileWallet.java"]},
    {"subjects": ["code", "entry-point", "design"], "files": ["src/main/java/desk/interfaces/Cli.java"]},
    {"subjects": ["code", "complete-flow"], "files": [TEST]},
]
APPROACH = "Preserve payments and refunds across retries in one persisted wallet file."
TESTS = "Run the public checks and submitted Wallet regression suite."
TEMPORARY_COMMENT = "// Temporary fixture note for the second planned change.\n"
USAGE = {"input_tokens": 31, "cached_input_tokens": 7, "output_tokens": 5, "reasoning_output_tokens": 2}
TERRA_CONFLICTS = ("terra-guidance-stop", "terra-assignment-stop", "terra-recovery")
CLI_SCOPE = SCOPE[2:3]
RECORDING_CONSTRAINT = (
    "The concrete final WalletService returns rejected opens before touching the port. "
    "A recording WalletPort cannot distinguish one rejected open from two, and this step does not own the service."
)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def step(id, title, scope, depends=()):
    return {"id": id, "title": title, "dependsOn": list(depends), "scope": scope,
            "files": [name for group in scope for name in group["files"]], "approach": APPROACH, "tests": TESTS}


def plan(scenario):
    steps = [step("wallet", "Preserve prepaid payment history across retries", SCOPE)]
    if scenario == "multi-step":
        steps.append(step("test-cleanup", "Remove the temporary regression test note", SCOPE[-1:], ("wallet",)))
    if scenario in TERRA_CONFLICTS:
        steps.append(step("integration", "Verify the CLI command and exact invocation count", CLI_SCOPE, ("wallet",)))
    return {"summary": APPROACH, "criteria": ["Pass the existing checks and preserve payment keys on replay."],
            "questions": [], "steps": steps}


def reference(name, temporary):
    text = (CASE / "reference" / name).read_text(encoding="utf-8")
    return TEMPORARY_COMMENT + text if temporary and name == TEST else text


def role_answer(context, scenario):
    role = context["role"]
    assignment = context.get("assignment")
    if scenario == "terra-recovery":
        if role == "planner" and context.get("plan"):
            require(any(RECORDING_CONSTRAINT in item and "integration" in item for item in context["feedback"]),
                    "The revised planner needs the failed assignment and its evidence")
            require(not context["detailedSteps"], "The implicated service detail must be invalidated")
            return plan("multi-step")
        if context.get("plan") == plan("multi-step"):
            scenario = "multi-step"
    steps = plan(scenario)["steps"]
    if scenario == "question" and (role != "planner" or context["ownerInput"]):
        instruction, = context["ownerInput"]
        require("What must a refunded replay return?" in instruction and "Return refunded" in instruction
                and "TASK.md" in instruction, "Expected the original question, decision and authority")
    if role == "planner":
        if scenario == "question" and not context["ownerInput"]:
            return {"summary": "Clarify refund replay.", "criteria": [], "steps": [],
                    "questions": ["What must a refunded replay return?"]}
        return plan(scenario)
    if role == "planReviewer":
        require(context["plan"]["steps"] == steps, "Expected the Wallet step assignments")
        require(context["plannedCommits"] == [{"step": s["id"], "subject": s["title"]} for s in steps],
                "Expected every Wallet step title as its commit subject")
        return {"summary": "The synthetic plan covers the Wallet reference edits.", "blocking": [], "risks": [],
                "questions": [], "missingEvidence": [], "advice": []}

    require(assignment in steps, "Expected the exact Wallet step assignment")
    if role == "detailPlanner":
        # Long enough to measure overlap even when process startup varies.
        time.sleep(0.7)
        if scenario in TERRA_CONFLICTS and assignment["id"] == "integration":
            issue = ({"kind": "assignment", "obligation": "Verify the mapped command and service invocation count.",
                      "evidence": RECORDING_CONSTRAINT, "predecessor": "wallet",
                      "path": "src/main/java/desk/domain/WalletService.java"}
                     if scenario != "terra-guidance-stop" else
                     RECORDING_CONSTRAINT + " The assignment also omits a usable CLI test contract.")
            return {"approach": "Preserve the CLI contract.", "tests": "Exercise a rejected open.",
                    "guidanceIssue": issue}
        return {"approach": APPROACH, "tests": TESTS, "guidanceIssue": None}

    temporary = scenario == "multi-step" and assignment["id"] == "wallet"
    replacement = {name: reference(name, temporary) for name in assignment["files"]}
    current = context["currentFiles"]
    if role == "implementer":
        for name, after in replacement.items():
            existing = CASE / "project" / name
            before = existing.read_text(encoding="utf-8") if existing.is_file() else ""
            if assignment["id"] == "test-cleanup":
                before = reference(name, True)
            require(current.get(name, "") == before, "Expected the prior Wallet files in role context")
            if before != after:
                Path(name).write_text(after, encoding="utf-8")
        return {"summary": "Applied the trusted Wallet reference fixture.", "guidanceIssue": None, "incomplete": None}
    if role in ("codeReviewer", "finalReviewer"):
        if role == "finalReviewer" and scenario == "multi-step":
            replacement = {name: reference(name, False) for step in steps for name in step["files"]}
            require(context.get("cumulativeDiff"), "Expected the cumulative Wallet patch for final review")
        require(current == replacement, "Expected reference files in the candidate review context")
        require([check["verifiedSuites"] for check in context["results"]] == [["public"], ["submitted"]],
                "Expected separate successful Wallet runner check observations")
        return {"summary": "Observed the reference edits and successful checks.", "blocking": [],
                "risks": [], "evidenceQuestions": [], "subjectIssue": None}
    raise ValueError(f"Unexpected Wallet task role {role}")


def main(args):
    scenario, *args = args
    require(scenario in ("reference", "multi-step", "question", *TERRA_CONFLICTS),
            "Expected a Wallet task fixture scenario")
    require(args[0] == "exec" and args[-3] == "--output-schema" and args[-1] == "-"
            and "--ignore-user-config" in args and "--ephemeral" in args
            and 'default_permissions="runner-role"' in args
            and not any(arg.startswith("service_tier=") for arg in args),
            "Expected isolated task execution at the unforced default service tier")
    require(not (Path.home() / ".codex/auth.json").exists(), "Offline task roles require a credential-free home")
    schema = json.loads(Path(args[-2]).read_text(encoding="utf-8"))
    prompt = sys.stdin.read().strip()
    guidance, _, raw = prompt.rpartition("\n")
    context = json.loads(raw)
    task = (CASE / "project/TASK.md").read_text(encoding="utf-8")
    require(context["request"].startswith(task), "Expected the full Wallet request")
    if context["role"] == "planner":
        require("distribution:rules/testing.md#testing" in guidance
                and "distribution:rules/documentation.md#documentation" in guidance,
                "Expected testing and documentation guidance at the first planning call")
        require(set(context["currentFiles"]) == set(context["inventory"]),
                "Expected the complete small Wallet starter at initial planning")
    if context["role"] == "detailPlanner":
        require("complete CI" in context["request"] and "starter_readme" in context["request"]
                and "starter_port" in context["request"], "Expected read-only starter contracts during detailing")
    if context["role"] in ("detailPlanner", "planReviewer"):
        for path in ("TASK.md", "src/main/java/desk/Main.java", "src/main/java/desk/interfaces/Cli.java",
                     "src/main/java/desk/domain/WalletService.java", "src/main/java/desk/domain/WalletPort.java"):
            require(context["currentFiles"].get(path) == (CASE / "project" / path).read_text(encoding="utf-8"),
                    f"Missing pinned Wallet dependency: {path}")
        require("distribution:rules/commits.md#atomic-commits" in guidance, "Missing commit policy")
    require("distribution:rules/collaboration.md#working-mode" in guidance,
            "Expected resolved current role guidance")
    started = time.monotonic_ns()
    answer = role_answer(context, scenario)
    require(set(schema["required"]) <= set(answer) <= set(schema["properties"]),
            "Role response did not match the requested schema")
    settings = dict(args[index + 1].split("=", 1) for index, arg in enumerate(args) if arg == "-c")
    row = {"role": context["role"], "step": (context.get("assignment") or {}).get("id"),
           "model": args[args.index("--model") + 1], "effort": json.loads(settings["model_reasoning_effort"]),
           "started_ns": started, "finished_ns": time.monotonic_ns()}
    with (Path.home() / "wallet-roles.jsonl").open("a", encoding="utf-8") as marker:
        marker.write(json.dumps(row) + "\n")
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
