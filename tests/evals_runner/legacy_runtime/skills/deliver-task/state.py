"""Validate observed Git snapshots and persist one atomic delivery event per command."""

import hashlib
import json
import os
import re
import sqlite3
import sys
import uuid
from collections import Counter
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

STATE_PATH = Path("/state/runs.sqlite3")
ARGUMENTS = {
    "list": "", "status": "", "resume": "", "compare": "OTHER_ID", "preflight": "", "eligible": "NAME",
    "init": "BRIEF", "ask": "QUESTION", "decide": "ANSWER", "save-plan": "",
    "plan-review": "REF REVIEWER EVIDENCE", "approve": "REF USER_EVIDENCE",
    "record": "", "retry-question": "QUESTION_ID LIMIT", "report-question": "QUESTION_ID DETAILS_JSON", "resolve-question": "QUESTION_ID ANSWER", "block": "CARD EVIDENCE", "unblock": "CARD EVIDENCE", "worker": "NAME PATH", "claim": "NAME CARD PATH", "register-claim": "NAME CARD PATH", "release-claim": "NAME EVIDENCE", "check": "TREE EVIDENCE",
    "review": "TREE REVIEWER EVIDENCE", "fix": "REASON", "replan": "REASON",
    "suspend-blocked-claim": "NAME QUESTION_ID",
    "verify": "HEAD EVIDENCE", "ready": "HEAD WALKTHROUGH", "accept": "HEAD USER_EVIDENCE",
}
NEXT = {
    "PLANNING": "Save the plan and obtain an independent plan-review.",
    "WAITING_FOR_DECISION": "Wait for the user's answer before decide.",
    "WAITING_FOR_APPROVAL": "Show the reviewed plan. Wait for explicit approval of its reference.",
    "PLAN_APPROVED": "Inspect Git. Commit the approved plan if still pending, then record the commit.",
    "IMPLEMENTING": "Assign another worker or verify the completed implementation.",
    "CHECKED": "Request independent review of the checked tree.",
    "REVIEWED": "Inspect Git. Commit the reviewed tree if still pending, then record the commit.",
    "FIXING": "Correct the finding, rerun checks and get a new review.",
    "VERIFIED": "Prepare the walkthrough and mark ready.",
    "READY_FOR_HUMAN_REVIEW": "Ask for human review. Record acceptance or return to fix or replan.",
    "ACCEPTED": "Finished locally. No publication or merge.",
}


class Rejected(Exception):
    pass


class NotificationLimitReached(Rejected):
    pass


def require(condition, message):
    if not condition:
        raise Rejected(message)


def validate(action, args):
    require(action in ARGUMENTS, "Unknown command. See ai-runner --help.")
    fields = ARGUMENTS[action].split()
    require(len(args) == len(fields), f"Expected {action} ID {ARGUMENTS[action]}".strip())
    for label, value in zip(fields, args):
        require(value.strip(), f"{label} must not be blank")


def validate_plan(plan, repository, base, *, one_card=False):
    """Validate cards and their dependency graph against the registered context."""
    def text(value, field):
        require(isinstance(value, str) and bool(value.strip()), f"{field} must be nonblank text")

    def texts(value, field):
        require(isinstance(value, list) and bool(value), f"{field} must be a nonempty list")
        for item in value:
            text(item, field)

    require(isinstance(plan, dict), "Plan must be an object")
    for field in ("repository", "base", "goal"):
        text(plan.get(field), field)
    require(plan["repository"] == repository, "Wrong repository")
    require(plan["base"] == base, "Wrong base")
    constraints = plan.get("constraints")
    require(isinstance(constraints, list), "constraints must be a list")
    for constraint in constraints:
        text(constraint, "constraints")
    texts(plan.get("acceptance"), "acceptance")
    tasks = plan.get("tasks")
    require(isinstance(tasks, list) and bool(tasks), "At least one task is required")
    require(not one_card or len(tasks) == 1, "Exactly one task is required")
    for card in tasks:
        validate_card(card, one_card=one_card)
    cards = {}
    for card in tasks:
        ident = card["id"]
        require(ident not in cards, f"Duplicate task ID: {ident}")
        cards[ident] = card
    for ident, card in cards.items():
        conflicts = card.get("edit_conflicts", [])
        require(isinstance(conflicts, list), "edit_conflicts must be a list")
        for conflict in conflicts:
            require(isinstance(conflict, str) and conflict in cards and conflict != ident,
                    f"Task {ident} has an invalid edit conflict")
        require(len(conflicts) == len(set(conflicts)), f"Task {ident} repeats an edit conflict")
        require(type(card.get("defines_contract", False)) is bool,
                "defines_contract must be a boolean")
        seen = set()
        for dependency in card["depends_on"]:
            require(dependency not in seen, f"Task {ident} repeats predecessor {dependency}")
            seen.add(dependency)
            require(dependency != ident, f"Task {ident} depends on itself")
            require(dependency in cards, f"Task {ident} has unknown predecessor {dependency}")

    completed = set()
    for ident in cards:
        pending = [(ident, False)]
        visiting = set()
        while pending:
            current, leaving = pending.pop()
            if leaving:
                visiting.remove(current)
                completed.add(current)
            elif current not in completed:
                require(current not in visiting,
                        f"Dependency cycle involving {current} and {', '.join(sorted(visiting))}")
                visiting.add(current)
                pending.append((current, True))
                pending.extend((dependency, False) for dependency in cards[current]["depends_on"])


def validate_card(card, *, one_card):
    def text(value, field):
        require(isinstance(value, str) and bool(value.strip()), f"{field} must be nonblank text")

    def texts(value, field):
        require(isinstance(value, list) and bool(value), f"{field} must be a nonempty list")
        for item in value:
            text(item, field)

    require(isinstance(card, dict), "Task must be an object")
    ident = card.get("id")
    require(isinstance(ident, str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", ident),
            "Invalid task ID")
    text(card.get("outcome"), "outcome")
    texts(card.get("allowed_paths"), "allowed_paths")
    dependencies = card.get("depends_on")
    require(isinstance(dependencies, list), "depends_on must be a list")
    require(not one_card or not dependencies, "The task must have no predecessors")
    for dependency in dependencies:
        text(dependency, "depends_on")
    checks = card.get("checks")
    require(isinstance(checks, list) and bool(checks), "checks must be a nonempty list")
    for check in checks:
        require(isinstance(check, dict), "Check must be an object")
        text(check.get("command"), "check command")
        text(check.get("expected"), "check expected outcome")


def transition(run, action, args, ctx, *, saved_plan=False):
    """Decide without Git or SQLite access. Rejected calls leave the old state intact."""
    if saved_plan and action == "save-plan":
        require(len(args) == 1 and bool(args[0].strip()), "Expected save-plan ID REF")
    else:
        validate(action, args)
    head, tree, plan = ctx["head"], ctx["staged_tree"], ctx["plan_blob"]
    clean = tree == ctx["head_tree"]
    if action == "init":
        require(run is None, "Run ID already exists. Inspect status or choose another ID.")
        require(clean, "Start with a clean index.")
        initial = dict(id=ctx["id"], root=ctx["root"], state="PLANNING", base=head, head=head,
                    tree=tree, brief=args[0], plan_blob="-", workers=[], implemented=False,
                    config_revision=ctx.get("config_revision", "unknown"), snapshot_version=1, plan_revision=0,
                    active_plan_ref=None)
        if saved_plan:
            initial["workflow_version"] = 1
        return initial

    require(run is not None, "Unknown run. Check list and AI_DELIVERY_VOLUME.")
    require(ctx["root"] == run["root"], "Run belongs to a different worktree.")
    if saved_plan:
        require(ctx["id"] == run["id"], "Run ID does not match.")
    state = run["state"]
    require(state != "ACCEPTED", "Accepted run is closed.")
    if action != "record":
        require(head == run["head"], "Stale HEAD. Inspect status and any unrecorded commit.")
    if action in {"worker", "eligible", "record", "verify", "ready", "accept"}:
        require(clean, "This action requires a clean index.")
    if not saved_plan and action not in {"ask", "decide", "plan-review", "approve", "replan"}:
        require(plan == run["plan_blob"], "Plan changed. Replan and obtain approval again.")

    result = dict(run, tree=tree)
    if saved_plan and action == "save-plan":
        require(state == "PLANNING" and clean, "Save requires planning with a clean index.")
        revision = run.get("plan_revision")
        require(type(revision) is int and revision > 0, "Persist the snapshot first.")
        snapshot = ctx.get("snapshot_plan")
        validate_plan(snapshot, run["root"], run["base"])
        require(snapshot_reference(run["id"], revision, head, snapshot) == args[0],
                "Snapshot reference does not match this run and revision.")
        result.update(plan_ref=args[0], reviewed_plan_ref=None)
    elif action == "ask":
        require(state == "PLANNING", "Replan before opening a new decision.")
        result.update(state="WAITING_FOR_DECISION", question=args[0])
    elif action == "decide":
        require(state == "WAITING_FOR_DECISION", "No pending question.")
        result.update(state="PLANNING", question=None)
    elif action == "replan":
        if saved_plan:
            result.update(state="WAITING_FOR_DECISION" if run.get("question") else "PLANNING",
                          plan_ref=None, reviewed_plan_ref=None, walkthrough=None, active_plan_ref=None)
        else:
            result.update(state="PLANNING", plan_blob="-", workers=[], implemented=False,
                          question=None, walkthrough=None, active_plan_ref=None)
    elif action == "plan-review":
        require(state == "PLANNING", "Resolve open decisions or replan first.")
        if saved_plan:
            require(clean and run.get("plan_ref") and args[0] == run["plan_ref"]
                    and args[0] == run.get("active_plan_ref"),
                    "Review requires the current saved plan and a clean index.")
            result.update(state="WAITING_FOR_APPROVAL", reviewed_plan_ref=args[0])
        else:
            require(ctx["path_ok"] == "yes" and not clean and tree == args[0] and plan != "-",
                    "Review requires only the staged plan at the supplied tree.")
            result.update(state="WAITING_FOR_APPROVAL", plan_blob=plan)
    elif action == "approve":
        require(state == "WAITING_FOR_APPROVAL", "Independent plan review required.")
        if saved_plan:
            require(clean and args[0] == run.get("plan_ref") == run.get("reviewed_plan_ref")
                    and run.get("plan_ref") == run.get("active_plan_ref")
                    and run.get("plan_ref"), "Plan differs from review or index is not clean.")
            result.update(state="IMPLEMENTING", implemented=False,
                          multi_card=len(ctx.get("snapshot_plan", {}).get("tasks", [])) > 1 if ctx.get("snapshot_plan") else run.get("multi_card", False))
        else:
            require(tree == args[0] == run["tree"] and plan == run["plan_blob"],
                    "Plan differs from review. Replan before approval.")
            result.update(state="PLAN_APPROVED")
    elif action == "record":
        require(state == "REVIEWED" if saved_plan else state in {"PLAN_APPROVED", "REVIEWED"},
                "Missing code review." if saved_plan else "Missing plan approval or code review.")
        require(ctx["parents"] == run["head"] and head != run["head"] and tree == run["tree"],
                "Expected one direct child with exactly the approved or reviewed tree.")
        result.update(state="IMPLEMENTING", head=head, workers=[], implemented=state == "REVIEWED")
    elif action in {"eligible", "worker"}:
        require(state in {"IMPLEMENTING", "FIXING"},
                "Finish reviewing and recording the implementation first." if saved_plan
                else "Record the approved plan or finish review first.")
        require(not saved_plan or state == "FIXING" or not run["implemented"] or run.get("multi_card"),
                "Implementation already recorded. Verify it or explicitly request a fix.")
        require(all(w["name"] != args[0] for w in run["workers"]), "Worker already assigned.")
        if action == "worker":
            result["workers"] = [*run["workers"], dict(name=args[0], path=args[1])]
    elif action == "check":
        require(state in {"IMPLEMENTING", "FIXING", "CHECKED"}, "Not awaiting checks.")
        require(not clean and tree == args[0], "Expected a nonempty staged change at this tree.")
        require(run["workers"], "Register a worker before checking its integrated work.")
        result.update(state="CHECKED")
    elif action == "review":
        require(state == "CHECKED" and tree == args[0] == run["tree"], "Check this exact tree first.")
        require(all(w["name"] != args[1].strip() for w in run["workers"]), "A worker cannot self-review.")
        result.update(state="REVIEWED")
    elif action == "fix":
        require(state in {"CHECKED", "REVIEWED", "IMPLEMENTING", "FIXING", "VERIFIED",
                          "READY_FOR_HUMAN_REVIEW"}, "No implementation to fix.")
        result.update(state="FIXING", walkthrough=None)
    elif action == "verify":
        require(state in {"IMPLEMENTING", "VERIFIED", "READY_FOR_HUMAN_REVIEW"}
                and run["implemented"] and not run["workers"],
                "Record every reviewed implementation commit before final verification.")
        require(head == args[0], "Verify the current HEAD.")
        result.update(state="VERIFIED")
    elif action == "ready":
        require(state == "VERIFIED" and head == args[0], "Verify the current HEAD first.")
        result.update(state="READY_FOR_HUMAN_REVIEW", walkthrough=args[1])
    elif action == "accept":
        require(state == "READY_FOR_HUMAN_REVIEW" and head == args[0], "Review the current handoff first.")
        result.update(state="ACCEPTED")
    else:
        raise Rejected("Expected a workflow transition.")
    return result


def transition_saved_plan(run, action, args, ctx):
    """Decide the saved-plan workflow without changing public command routing.

    Save the snapshot inside the caller’s transaction first, then pass the updated
    run, snapshot content and returned reference here. Roll back both on rejection.
    C12 owns the revision increment; this transition only records the current ref.
    """
    return transition(run, action, args, ctx, saved_plan=True)


def replay_saved_plan_event(run, event, ctx, snapshot=None):
    """Replay a persisted event without writing snapshots or emitting events.

    Supply the verified saved snapshot for save-plan events. Other events carry
    their original arguments. The caller supplies the Git context for each event.
    """
    action = event["action"]
    require(not (action in {"claim", "register-claim", "release-claim", "suspend-blocked-claim", "block", "unblock", "report-question", "resolve-question", "retry-question"}
                 or action in {"check", "review", "record"} and
                 ("worker_snapshot" in event or "receipt" in event)),
            "Claim-bound events require transactional replay through execute")
    if action == "save-plan":
        revision = event["revision"]
        require(type(revision) is int and revision == run.get("plan_revision", 0) + 1,
                "Snapshot revisions must replay in order.")
        require(event["head"] == ctx["head"], "Snapshot HEAD does not match replay context.")
        saved = dict(run, plan_revision=revision, active_plan_ref=event["ref"])
        return transition_saved_plan(saved, action, [event["ref"]], dict(ctx, snapshot_plan=snapshot))
    return transition_saved_plan(run, action, event["args"], ctx)


def saved_run(db, ident):
    row = db.execute("SELECT payload FROM runs WHERE id=?", (ident,)).fetchone()
    return json.loads(row[0]) if row else None


def snapshot_reference(ident, revision, head, plan):
    """Bind a reference to the complete canonical snapshot, including its owner."""
    content = json.dumps([ident, revision, head, plan], sort_keys=True,
                         separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    return hashlib.sha256(content.encode("utf-8")).hexdigest()


def save_snapshot(db, ident, root, head, plan):
    """Save a validated planning snapshot and its event in one transaction."""
    db.execute("SAVEPOINT save_snapshot")
    try:
        run = saved_run(db, ident)
        require(run is not None, "Unknown run")
        require(run.get("snapshot_version") == 1 and type(run.get("plan_revision")) is int,
                "Unsupported run record")
        require(run["root"] == root, "Run belongs to a different worktree")
        require(run["state"] == "PLANNING" and run["head"] == head, "Not at planning HEAD")
        validate_plan(plan, run["root"], run["base"])
        revision = run["plan_revision"] + 1
        ref = snapshot_reference(ident, revision, head, plan)
        content = json.dumps(plan, sort_keys=True, separators=(",", ":"),
                             ensure_ascii=False, allow_nan=False)
        db.execute("CREATE TABLE IF NOT EXISTS plan_snapshots "
                   "(id TEXT NOT NULL, revision INTEGER NOT NULL, head TEXT NOT NULL, "
                   "ref TEXT NOT NULL, content TEXT NOT NULL, PRIMARY KEY (id, revision))")
        db.execute("INSERT INTO plan_snapshots VALUES (?,?,?,?,?)", (ident, revision, head, ref, content))
        updated = dict(run, plan_revision=revision, active_plan_ref=ref)
        event = dict(action="save-plan", ref=ref, revision=revision, head=head,
                     utc=datetime.now(timezone.utc).isoformat())
        db.execute("UPDATE runs SET payload=? WHERE id=?", (json.dumps(updated), ident))
        db.execute("INSERT INTO events VALUES (?,?)", (ident, json.dumps(event)))
        db.execute("RELEASE SAVEPOINT save_snapshot")
        return ref
    except Exception:
        db.execute("ROLLBACK TO SAVEPOINT save_snapshot")
        db.execute("RELEASE SAVEPOINT save_snapshot")
        raise


def load_snapshot(db, ident, ref, *, one_card=False):
    """Load only a verified snapshot owned by the requested run."""
    run = saved_run(db, ident)
    require(run is not None, "Unknown run")
    require(run.get("snapshot_version") == 1 and type(run.get("plan_revision")) is int,
            "Unsupported run record")
    try:
        row = db.execute("SELECT revision, head, content FROM plan_snapshots WHERE id=? AND ref=?",
                         (ident, ref)).fetchone()
    except sqlite3.OperationalError as error:
        if "no such table: plan_snapshots" not in str(error):
            raise
        row = None
    require(row is not None, "Snapshot missing or invalid")
    revision, head, content = row
    try:
        plan = json.loads(content)
        require(type(revision) is int and 0 < revision <= run["plan_revision"], "Snapshot missing or invalid")
        require(snapshot_reference(ident, revision, head, plan) == ref, "Snapshot missing or invalid")
        validate_plan(plan, run["root"], run["base"], one_card=one_card)
    except (ValueError, TypeError, UnicodeError, Rejected):
        raise Rejected("Snapshot missing or invalid") from None
    return plan



def read_card(db, ident, ref, card_id):
    """Return the selected card from the current verified snapshot only."""
    plan = load_snapshot(db, ident, ref, one_card=False)
    run = saved_run(db, ident)
    require(run.get("active_plan_ref") == ref, "Stale snapshot reference")
    matches = [card for card in plan["tasks"] if card["id"] == card_id]
    require(len(matches) == 1, "Unknown or ambiguous task ID")
    card = matches[0]
    return dict(id=card["id"], ref=ref, depends_on=card["depends_on"],
                outcome=card["outcome"], repository=plan["repository"], goal=plan["goal"],
                constraints=plan["constraints"], acceptance=plan["acceptance"],
                head=run["head"], base=plan["base"], allowed_paths=card["allowed_paths"],
                checks=card["checks"], decisions=card.get("decisions", []),
                predecessor_evidence=card.get("predecessor_evidence", []),
                interfaces=card.get("interfaces", []))

def ready_tasks(plan, *, active, blocked, verified_receipts):
    """Compute readiness from claims, blocks and independently verified receipts.

    Callers must verify receipt ownership, active plan and recorded commit before
    supplying a task ID. This calculation never treats reported work as a receipt.
    """
    cards = {card["id"]: card for card in plan["tasks"]}
    active, blocked, complete = set(active), set(blocked), set(verified_receipts)
    require(active | blocked | complete <= cards.keys(), "Unknown task evidence")
    require(not (active & complete or blocked & complete),
            "Conflicting task evidence")
    excluded = set(blocked)
    while True:
        descendants = {ident for ident, card in cards.items()
                       if any(dep in excluded for dep in card["depends_on"])}
        if descendants <= excluded:
            break
        excluded.update(descendants)
    ready = []
    for ident, card in cards.items():
        conflicts = set(card.get("edit_conflicts", []))
        if (ident in active or ident in complete or ident in excluded
                or not set(card["depends_on"]) <= complete
                or any(other in conflicts or ident in cards[other].get("edit_conflicts", [])
                       for other in active)):
            continue
        ready.append(ident)
    ready.sort(key=lambda ident: not cards[ident].get("defines_contract", False))
    return dict(ready=ready, complete=len(complete) == len(cards),
                blocked=bool(excluded))


def blocked_tasks(plan, blocks):
    blocked = set(blocks)
    while True:
        descendants = {c["id"] for c in plan["tasks"] if set(c["depends_on"]) & blocked}
        if descendants <= blocked:
            return blocked
        blocked.update(descendants)


def open_question_cards(run):
    return {card for question in run.get("open_questions", []) for card in question["affected_ids"]}


def all_blocked_cards(run):
    return set(run.get("blocks", [])) | open_question_cards(run)


def select_action(plan, run, *, verified_receipts, correction_targets=()):
    """Select one next step from an approved snapshot; never start a process.

    Receipt IDs must already be verified against the approved plan and history.
    Correction targets are explicitly supplied decisions, not inferred from fix.
    A claim must be persisted atomically before a caller starts a worker; repeating
    this read-only decision does not itself reserve work or authorize a launch.
    Ties follow ready_tasks: contract owners first, then approved plan order.
    """
    ref = run.get("active_plan_ref")
    require(ref and ref == run.get("plan_ref") == run.get("reviewed_plan_ref"),
            "Approved plan required")
    state = run["state"]
    if state == "ACCEPTED":
        return {"action": "finished"}
    if state == "CHECKED":
        return {"action": "review"}
    if state == "REVIEWED":
        return {"action": "record"}
    if state == "VERIFIED":
        return {"action": "ready"}
    if state == "READY_FOR_HUMAN_REVIEW":
        return {"action": "wait", "reason": "human acceptance"}
    if state not in {"IMPLEMENTING", "FIXING"}:
        return {"action": "wait", "reason": "workflow state"}

    active = [claim["card"] for claim in run.get("claims", [])]
    blocks = list(all_blocked_cards(run))
    corrections = list(dict.fromkeys([*run.get("corrections", []), *correction_targets]))
    completed = set(verified_receipts)
    require(set(corrections) <= {card["id"] for card in plan["tasks"]},
            "Unknown correction target")
    if corrections and state != "FIXING":
        return {"action": "wait", "reason": "correction requires fixing"}
    if state == "FIXING" and not corrections:
        return {"action": "wait", "reason": "correction target"}
    # A correction is selected under the same rules as claim: its own old
    # receipt is ignored, but other corrections still block their descendants.
    for card in corrections:
        other_blocks = blocks + [item for item in corrections if item != card]
        unavailable = blocked_tasks(plan, other_blocks) | set(active) | {card}
        ready = ready_tasks(plan, active=active, blocked=other_blocks,
                            verified_receipts=completed - unavailable)
        if card in ready["ready"]:
            return {"action": "claim", "card": card}

    all_blocks = blocks + corrections
    unavailable = blocked_tasks(plan, all_blocks) | set(active)
    ready = ready_tasks(plan, active=active, blocked=all_blocks,
                        verified_receipts=completed - unavailable)
    if ready["ready"]:
        return {"action": "claim", "card": ready["ready"][0]}
    if ready["complete"] and not active and not all_blocks:
        return {"action": "verify"}
    return {"action": "wait", "reason": "no ready work"}


def completed_cards(db, run, ref):
    """Verify stored receipts against the append-only delivery events."""
    events = history(db, run["id"])
    records = [e for e in events if e["action"] == "record"]
    if records:
        require(all(e.get("head") for e in records), "Multi-card existing work is ambiguous")
        require(records[-1]["head"] == run["head"], "Recorded HEAD differs from history")
        for previous, current in zip(records, records[1:]):
            require(current["previous_head"] == previous["head"], "Broken recorded commit chain")
    receipts = [r for r in run.get("receipts", []) if r.get("ref") == ref]
    cards = []
    for receipt in receipts:
        matches = [(index, event) for index, event in enumerate(events)
                   if event["action"] == "record" and event.get("receipt") == receipt]
        require(len(matches) == 1, "Receipt missing from recorded history")
        index, event = matches[0]
        claim = event.get("claim", {})
        require(receipt.get("plan_revision") == run["plan_revision"]
                and receipt.get("card") == claim.get("card")
                and receipt.get("ref") == claim.get("ref") == event.get("ref")
                and receipt.get("commit") == event.get("head")
                and receipt.get("tree") == event.get("tree")
                and receipt.get("review") == event.get("review")
                and receipt.get("worker_snapshot") == event.get("worker_snapshot")
                and receipt.get("commit") and receipt.get("tree") and receipt.get("check")
                and receipt.get("review", {}).get("reviewer")
                and receipt.get("review", {}).get("evidence"), "Invalid recorded receipt")
        checks = [e for e in events[:index] if e["action"] in {"check", "review", "record"}]
        require(len(checks) >= 2 and checks[-2]["action"] == "check"
                and checks[-1]["action"] == "review"
                and checks[-2]["args"] == [receipt["card"], receipt["tree"], receipt["check"]]
                and checks[-1]["args"] == [receipt["card"], receipt["tree"],
                                           receipt["review"]["reviewer"], receipt["review"]["evidence"]]
                and checks[-2].get("worker_snapshot") == receipt["worker_snapshot"]
                and checks[-1].get("worker_snapshot") == receipt["worker_snapshot"],
                "Receipt evidence does not match check and review")
        cards.append(receipt["card"])
    require(len(cards) == len(set(cards)), "Duplicate recorded receipt")
    latest = {}
    for event in records:
        recorded = event.get("receipt")
        if recorded and recorded.get("ref") == ref:
            latest[recorded["card"]] = recorded
    require({receipt["card"]: receipt for receipt in receipts} == latest,
            "Recorded receipts differ from history")
    return cards


def require_task_prerequisites(db, run, plan, card):
    blocked = blocked_tasks(plan, [*all_blocked_cards(run),
                                   *(c for c in run.get("corrections", []) if c != card)])
    complete = set(completed_cards(db, run, run["active_plan_ref"])) - set(run.get("corrections", [])) - blocked
    task = next((task for task in plan["tasks"] if task["id"] == card), None)
    require(task is not None and card not in blocked and set(task["depends_on"]) <= complete,
            "Resolve task blocks and record its prerequisites first")


def history(db, ident):
    events = db.execute("SELECT payload FROM events WHERE id=? ORDER BY rowid", (ident,))
    return [json.loads(row[0]) for row in events]


def summary(run, events):
    counts = Counter(event["action"] for event in events)
    return dict(id=run["id"], base=run["base"], head=run["head"], state=run["state"],
                config_revision=run.get("config_revision", "unknown"),
                questions=counts["ask"], replans=counts["replan"], fixes=counts["fix"],
                plan_reviews=counts["plan-review"], code_reviews=counts["review"])


def execute(db, action, args, ctx, plan_input=None, *, begin=True):
    if action == "plan":
        require(len(args) <= 1, "Expected plan ID [TASK]")
    elif action in {"check", "review"} and len(args) in {len(ARGUMENTS[action].split()), len(ARGUMENTS[action].split()) + 1}:
        # Preserve the existing single-card interface; normalize its event below.
        require(all(value.strip() for value in args), "Arguments must not be blank")
    else:
        validate(action, args)
    ident = ctx["id"]
    if begin:
        db.execute("BEGIN IMMEDIATE")
    db.execute("CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, payload TEXT NOT NULL)")
    db.execute("CREATE TABLE IF NOT EXISTS events (id TEXT, payload TEXT NOT NULL)")
    if action == "list":
        return {"runs": [json.loads(row[0]) for row in db.execute("SELECT payload FROM runs ORDER BY id")]}
    run = saved_run(db, ident)
    if action == "resume" and run:
        notification_tables(db)
        questions = []
        for question in run.get("open_questions", []):
            generation = question.get("generation")
            questions.append(dict(question, notification=notification_status(db, generation) if generation else "pending"))
        run = dict(run, open_questions=questions)
    if action == "preflight":
        require(run is None, "Run ID already exists. Inspect status or choose another ID.")
        return None
    if action not in {"status", "resume", "compare", "preflight", "init"}:
        require(run is not None and run.get("workflow_version") == 1,
                "Unsupported legacy run. Inspect status and recover with the original runner.")
    if action == "plan":
        require(run is not None and run.get("active_plan_ref"), "No active saved plan")
        ref = run["active_plan_ref"]
        if args:
            require(run["state"] not in {"PLANNING", "WAITING_FOR_DECISION", "WAITING_FOR_APPROVAL"}, "Plan approval required")
            return read_card(db, ident, ref, args[0])
        return load_snapshot(db, ident, ref)
    if action == "save-plan":
        require(plan_input is not None and plan_input.strip(), "Plan input is required")
        require(ctx["staged_tree"] == ctx["head_tree"], "Save requires a clean index")
        plan = json.loads(plan_input)
        ref = save_snapshot(db, ident, ctx["root"], ctx["head"], plan)
        updated = transition_saved_plan(saved_run(db, ident), action, [ref], dict(ctx, snapshot_plan=plan))
        db.execute("UPDATE runs SET payload=? WHERE id=?", (json.dumps(updated), ident))
        return ref
    if action in {"report-question", "resolve-question", "retry-question"}:
        question_id, value = args
        require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", question_id), "Invalid question ID")
        ref = run.get("active_plan_ref")
        require(ref and ref == run.get("plan_ref") == run.get("reviewed_plan_ref")
                and run["state"] in {"IMPLEMENTING", "FIXING", "CHECKED", "REVIEWED"}
                and ctx["root"] == run["root"] and ctx["head"] == run["head"],
                "Question requires the current integration HEAD")
        questions = list(run.get("open_questions", []))
        existing = [q for q in questions if q["id"] == question_id]
        if action == "report-question":
            require(not existing, "Question ID already open")
            details = json.loads(value)
            require(isinstance(details, dict), "Question details must be an object")
            for field in ("question", "consequence", "recommendation", "attempt", "output"):
                require(isinstance(details.get(field), str) and details[field].strip(), f"{field} must be nonblank text")
            affected = details.get("affected_ids")
            plan = load_snapshot(db, ident, ref)
            require(isinstance(affected, list) and bool(affected)
                    and all(isinstance(card, str) and card in {c["id"] for c in plan["tasks"]} for card in affected)
                    and len(affected) == len(set(affected)), "Name valid affected task IDs")
            completed = set(completed_cards(db, run, ref))
            require(run["state"] == "FIXING" or not completed.intersection(affected),
                    "Fix a completed task before blocking it")
            question = {field: details[field] for field in ("question", "consequence", "recommendation", "attempt", "output", "affected_ids")}
            new_question = dict(id=question_id, ref=ref, **question)
            if details.get("notification_limit") is not None:
                new_question.update(generation=question_generation(db, ident, question_id),
                                    notification_limit=details["notification_limit"])
                notification_tables(db)
                db.execute("INSERT INTO notification_generations VALUES (?,?,?,?,?)",
                           (new_question["generation"], ident, question_id, json.dumps(new_question),
                            new_question["notification_limit"]))
            questions.append(new_question)
        elif action == "resolve-question":
            require(len(existing) == 1, "Unknown open question")
            questions = [q for q in questions if q["id"] != question_id]
        else:
            require(len(existing) == 1, "Unknown open question")
            if not existing[0].get("generation"):
                existing[0]["generation"] = question_generation(db, ident, question_id)
                existing[0]["notification_limit"] = int(value)
        updated = dict(run, open_questions=questions)
        db.execute("UPDATE runs SET payload=? WHERE id=?", (json.dumps(updated), ident))
        db.execute("INSERT INTO events VALUES (?,?)", (ident, json.dumps(dict(
            action=action, args=args, ref=ref, head=run["head"], utc=datetime.now(timezone.utc).isoformat()))))
        return updated
    if action in {"block", "unblock"}:
        card, evidence = args
        ref = run.get("active_plan_ref")
        require(ref and ref == run.get("plan_ref") == run.get("reviewed_plan_ref")
                and run["state"] in {"IMPLEMENTING", "FIXING"}
                and ctx["root"] == run["root"] and ctx["head"] == run["head"]
                and ctx["head_tree"] == ctx["staged_tree"], "Block requires the clean current integration HEAD")
        plan = load_snapshot(db, ident, ref)
        require(card in {c["id"] for c in plan["tasks"]}, "Unknown task")
        blocks = run.get("blocks", [])
        if action == "block":
            require(card not in blocks, "Task already blocked")
            require(card not in completed_cards(db, run, ref) or run["state"] == "FIXING",
                    "Fix a completed task before blocking it")
            blocks = [*blocks, card]
        else:
            require(card in blocks, "Task is not blocked")
            blocks = [b for b in blocks if b != card]
        updated = dict(run, blocks=blocks)
        db.execute("UPDATE runs SET payload=? WHERE id=?", (json.dumps(updated), ident))
        db.execute("INSERT INTO events VALUES (?,?)", (ident, json.dumps(dict(
            action=action, args=[card, evidence], ref=ref, head=run["head"],
            utc=datetime.now(timezone.utc).isoformat()))))
        return updated
    if action == "suspend-blocked-claim":
        name, question_id = args
        require(run["state"] in {"CHECKED", "FIXING"}, "No checked or correcting work to suspend")
        require(ctx["root"] == run["root"] and ctx["head"] == run["head"]
                and ctx["head_tree"] == ctx["staged_tree"],
                "Suspension requires the clean current integration HEAD")
        matches = [claim for claim in run.get("claims", []) if claim["name"] == name and claim["registered"]]
        require(len(matches) == 1, "Expected one registered claim")
        claim = matches[0]
        require(claim["ref"] == run.get("active_plan_ref"), "Claim belongs to another plan")
        if run["state"] == "CHECKED":
            require(run.get("checked_claim") == claim and run.get("checked_head") == run["head"],
                    "Checked work belongs to another claim")
        events = history(db, ident)
        registrations = [index for index, event in enumerate(events)
                         if (event["action"] == "register-claim" and event["args"] == [name, claim["card"], claim["path"]])
                         or (event["action"] == "worker" and event["args"] == [name, claim["path"]])]
        require(registrations, "Claim registration evidence is missing")
        reports = [event for event in events[registrations[-1] + 1:]
                   if event["action"] == "report-question" and event.get("ref") == claim["ref"]
                   and event["args"][0] == question_id]
        require(reports and claim["card"] in json.loads(reports[-1]["args"][1])["affected_ids"],
                "The question must block this claim")
        updated = dict(run, state="FIXING" if run.get("corrections") else "IMPLEMENTING",
                       tree=ctx["head_tree"], checked_claim=None, checked_head=None,
                       reviewed_claim=None, review_evidence=None)
        db.execute("UPDATE runs SET payload=? WHERE id=?", (json.dumps(updated), ident))
        event = dict(action=action, args=args, ref=claim["ref"], head=run["head"], tree=ctx["head_tree"],
                     claim=claim, previous_state=run["state"], state=updated["state"],
                     utc=datetime.now(timezone.utc).isoformat())
        db.execute("INSERT INTO events VALUES (?,?)", (ident, json.dumps(event)))
        return updated
    if action == "release-claim":
        require(run["state"] not in {"CHECKED", "REVIEWED"},
                "Fix checked or reviewed work before releasing a claim")
        name, evidence = args
        require(ctx["root"] == run["root"] and ctx["head"] == run["head"]
                and ctx["head_tree"] == ctx["staged_tree"],
                "Release requires the clean current integration HEAD")
        claims = run.get("claims", [])
        matches = [c for c in claims if c["name"] == name]
        require(len(matches) == 1, "Unknown claim")
        updated = dict(run, claims=[c for c in claims if c["name"] != name],
                       workers=[w for w in run["workers"] if w["name"] != name])
        db.execute("UPDATE runs SET payload=? WHERE id=?", (json.dumps(updated), ident))
        db.execute("INSERT INTO events VALUES (?,?)", (ident, json.dumps(dict(
            action=action, args=[name, evidence], claim=matches[0], head=run["head"],
            utc=datetime.now(timezone.utc).isoformat()))))
        return updated
    if action in {"claim", "register-claim"}:
        name, card, path = args
        ref = run.get("active_plan_ref")
        require(ref and ref == run.get("plan_ref") == run.get("reviewed_plan_ref"),
                "Approved plan required")
        plan = load_snapshot(db, ident, ref)
        require(run["state"] in {"IMPLEMENTING", "FIXING"} and ctx["root"] == run["root"]
                and ctx["head"] == run["head"] and ctx["head_tree"] == ctx["staged_tree"],
                "Claim requires the clean current integration HEAD")
        claims = run.get("claims", [])
        require(len(plan["tasks"]) == 1 or not run["implemented"] or run.get("receipts"),
                "Existing recorded work has no task receipt; inspect and recover with the original runner")
        if action == "claim":
            require(run["state"] == "FIXING" or not run["implemented"] or len(plan["tasks"]) > 1,
                    "Implementation already recorded. Verify it or explicitly request a fix.")
            require(not run["workers"] or bool(claims), "Existing worker has no card claim")
            require(not any(c["name"] == name or c["path"] == path for c in claims),
                    "Worker name or path already claimed")
            completed = completed_cards(db, run, ref)
            correction = run["state"] == "FIXING" and card in completed
            active = [c["card"] for c in claims]
            blocks = [*all_blocked_cards(run),
                      *(c for c in run.get("corrections", []) if not (correction and c == card))]
            unavailable = blocked_tasks(plan, blocks) | set(active)
            if correction:
                unavailable.add(card)
            readiness = ready_tasks(plan, active=active,
                                    blocked=blocks,
                                    verified_receipts=[c for c in completed if c not in unavailable])
            require(card in readiness["ready"], "Card is unknown or not ready")
            claim = dict(name=name, card=card, path=path, head=run["head"], ref=ref,
                         registered=False)
            corrections = run.get("corrections", [])
            if correction and card not in corrections:
                corrections = [*corrections, card]
            updated = dict(run, claims=[*claims, claim], corrections=corrections)
        else:
            matches = [c for c in claims if c["name"] == name and c["card"] == card
                       and c["path"] == path and c["head"] == ctx.get("worker_head", run["head"]) and c["ref"] == ref]
            require(len(matches) == 1 and not matches[0]["registered"],
                    "Unknown, stale or already registered claim")
            require(card not in blocked_tasks(plan, all_blocked_cards(run)),
                    "Resolve task blocks before registering its claim")
            updated = dict(run, claims=[dict(c, registered=True) if c is matches[0] else c
                                        for c in claims],
                           workers=[*run["workers"], dict(name=name, path=path)])
        db.execute("UPDATE runs SET payload=? WHERE id=?", (json.dumps(updated), ident))
        db.execute("INSERT INTO events VALUES (?,?)", (ident, json.dumps(dict(
            action=action, args=args, head=run["head"], utc=datetime.now(timezone.utc).isoformat()))))
        return updated if action == "register-claim" else run["head"]
    if action == "resume":
        require(run is not None, "Unknown run. Check list and AI_DELIVERY_VOLUME.")
        require(run.get("workflow_version") == 1, "Unsupported legacy run. Inspect status and recover with the original runner.")
        if run["state"] == "WAITING_FOR_DECISION":
            return dict(kind="resume", id=ident, root=run["root"], state=run["state"],
                        question=run.get("question"))
        ref = run.get("active_plan_ref")
        require(run["state"] in {"IMPLEMENTING", "FIXING", "CHECKED", "REVIEWED"} and ref
                and ref == run.get("plan_ref") == run.get("reviewed_plan_ref"),
                "Approved plan required before execution.")
        plan = load_snapshot(db, ident, ref)
        observation = ctx.get("recovery", {})
        integration = observation.get("integration", {})
        valid_root = (integration.get("root") == run["root"]
                      and integration.get("branch") == "refs/heads/codex/delivery-" + ident)
        clean = integration.get("changes") is False and integration.get("index") == integration.get("tree")
        current = valid_root and integration.get("head") == run["head"]
        receipt_pending = (run["state"] == "REVIEWED" and valid_root and clean
                           and integration.get("parents") == run["head"]
                           and integration.get("head") != run["head"]
                           and integration.get("tree") == run["tree"])
        if receipt_pending:
            next_action = "record reviewed commit"
        elif not current:
            next_action = "inspect integration history and ownership"
        elif run["state"] == "REVIEWED":
            next_action = "inspect reviewed tree before committing"
        elif run["state"] == "CHECKED":
            next_action = "inspect checked tree before review"
        elif not clean:
            next_action = "inspect integration changes"
        else:
            next_action = "continue ready work after checking ownership"
        observations = {item["name"]: item for item in observation.get("workers", [])}
        claims = []
        for claim in run.get("claims", []):
            item = observations.get(claim["name"], {})
            if not claim["registered"]:
                phase = "interrupted preparation"
            elif not item.get("valid") or item.get("changes") is None:
                phase = "ownership uncertain"
            elif item.get("changes"):
                phase = "diff present; writer status unknown"
            else:
                phase = "active claim; writer status unknown"
            claims.append(dict(claim, recovery=phase))
        recovery = dict(next=next_action, integration=integration, workers=observation.get("workers", []),
                        truncated=observation.get("truncated", False))
        if len(plan["tasks"]) > 1:
            events = history(db, ident)
            require((not run["implemented"] or run.get("receipts"))
                    and all(any(c["name"] == w["name"] and c["path"] == w["path"]
                                    and c["registered"] for c in claims) for w in run["workers"])
                    and (run["state"] != "FIXING" or any(e["action"] == "fix" for e in events)),
                    "Multi-card existing work is ambiguous; inspect and recover with the original runner")
            active = [c["card"] for c in run.get("claims", [])]
            blocks = list(all_blocked_cards(run) | set(run.get("corrections", [])))
            unavailable = blocked_tasks(plan, blocks) | set(active)
            recorded = completed_cards(db, run, ref)
            readiness = ready_tasks(plan, active=active,
                                    blocked=blocks, verified_receipts=[c for c in recorded if c not in unavailable])
            return dict(kind="resume", id=ident, root=run["root"], base=run["base"],
                        head=run["head"], state=run["state"], ref=ref, claims=claims,
                        recorded=recorded, recovery=recovery, open_questions=run.get("open_questions", []), **readiness)
        return dict(kind="resume", id=ident, root=run["root"], base=run["base"],
                    head=run["head"], state=run["state"], ref=ref,
                    task=plan["tasks"][0]["id"], workers=run["workers"], claims=claims,
                    recovery=recovery, implemented=run["implemented"], open_questions=run.get("open_questions", []))
    if action in {"status", "compare"}:
        require(run is not None, "Unknown run. Check list and AI_DELIVERY_VOLUME.")
        events = history(db, ident)
        if action == "compare":
            other = saved_run(db, args[0])
            require(other is not None, "Unknown second run. Check list and AI_DELIVERY_VOLUME.")
            return dict(same_base=run["base"] == other["base"],
                        comparison=[summary(run, events), summary(other, history(db, args[0]))])
        result = dict(run, events=events)
        if run.get("open_questions"):
            notification_tables(db)
            result["notification_summary"] = "; ".join(
                f"{question['id']}: {notification_status(db, question.get('generation'))}"
                for question in run["open_questions"])
        if action == "status" and run.get("plan_revision", 0):
            rows = db.execute("SELECT ref, revision, head, content FROM plan_snapshots WHERE id=? ORDER BY revision", (ident,))
            result["plan_snapshots"] = [dict(ref=ref, revision=revision, head=head, plan=json.loads(content)) for ref, revision, head, content in rows]
        return result

    if action in {"plan-review", "approve", "eligible", "worker"}:
        ref = run.get("active_plan_ref")
        require(ref, "No active saved plan")
        plan = load_snapshot(db, ident, ref, one_card=action in {"eligible", "worker"})
        if action == "approve":
            ctx = dict(ctx, snapshot_plan=plan)
    if action == "replan":
        require(not all_blocked_cards(run) and not run.get("corrections"), "Resolve task blocks and corrections before replanning")
        require(not run.get("claims"), "Release active claims after stopping workers and inspecting worktrees before replanning")
    if action in {"eligible", "worker"}:
        require(not run.get("claims"), "Existing card claim requires claim registration")
        require(plan["tasks"][0]["id"] not in blocked_tasks(plan, all_blocked_cards(run)),
                "Resolve task blocks before assigning a worker")
    # Older saved-plan runs assigned a single worker without a claim. Recognize
    # only an unambiguous assignment backed by its persisted worker event.
    if action == "check" and not run.get("claims") and len(run["workers"]) == 1:
        plan = load_snapshot(db, ident, run["active_plan_ref"], one_card=True)
        worker = run["workers"][0]
        assignments = [e for e in history(db, ident) if e["action"] == "worker"
                       and e["args"] == [worker["name"], worker["path"]]]
        require(len(assignments) == 1 and assignments[0]["head"] == run["head"],
                "Cannot safely recover the existing worker assignment")
        run = dict(run, claims=[dict(name=worker["name"], path=worker["path"],
                                     card=plan["tasks"][0]["id"], head=run["head"],
                                     ref=run["active_plan_ref"], registered=True)])
    transition_args = args
    claim = None
    if action in {"check", "review"}:
        claims = run.get("claims", [])
        if len(args) == len(ARGUMENTS[action].split()):
            require(len(claims) == 1, "Specify the card for this evidence")
            args = [claims[0]["card"], *args]
        card = args[0]
        matches = [c for c in claims if c["card"] == card and c["registered"]
                   and c["ref"] == run.get("active_plan_ref")]
        require(len(matches) == 1, "Expected one registered claim for this card")
        claim = matches[0]
        if action == "check":
            plan = load_snapshot(db, ident, run["active_plan_ref"])
            require_task_prerequisites(db, run, plan, card)
            require(ctx.get("worker_head") == claim["head"] and ctx.get("worker_tree") not in
                    {None, "-", ctx.get("worker_base")}, "Expected a nonempty worker snapshot at the claim base")
            expected_tree = ctx.get("merged_tree")
            if claim["head"] == run["head"]:
                expected_tree = ctx["worker_tree"]
            require(expected_tree not in {None, "-"} and expected_tree == ctx["staged_tree"],
                    "Staged tree differs from the clean merge of the selected worker snapshot")
        if action == "review":
            require(run.get("checked_claim") == claim and run.get("checked_head") == run["head"],
                    "Check this card against the current HEAD first")
        transition_args = args[1:]
    if action in {"verify", "ready", "accept"}:
        ref = run.get("active_plan_ref")
        require(ref and ref == run.get("plan_ref") == run.get("reviewed_plan_ref"),
                "The current approved plan is required")
        require(not run.get("claims"), "Release or record every active claim before verification")
        plan = load_snapshot(db, ident, ref)
        require(not all_blocked_cards(run) and not run.get("corrections"),
                "Resolve every task block and correction before verification")
        completed = set(completed_cards(db, run, ref))
        expected = {card["id"] for card in plan["tasks"]}
        require(not completed - expected, "Receipt belongs to an unknown task")
        missing = sorted(expected - completed)
        require(not missing, "Record every task before verification: " + ", ".join(missing))
        events = history(db, ident)
        if action in {"ready", "accept"}:
            require(any(e["action"] == "verify" and e.get("ref") == ref
                        and e.get("head") == run["head"] and e["args"][0] == run["head"]
                        for e in events), "Verify this plan and HEAD first")
        if action == "accept":
            require(any(e["action"] == "ready" and e.get("ref") == ref
                        and e.get("head") == run["head"] and e["args"][0] == run["head"]
                        for e in events), "Prepare the handoff for this plan and HEAD first")
    if action == "record":
        claim = run.get("reviewed_claim")
        plan = load_snapshot(db, ident, run["active_plan_ref"])
        require(claim is not None and claim in run.get("claims", [])
                and run.get("checked_claim") == claim and run.get("checked_head") == run["head"],
                "Expected a reviewed active claim")
        require_task_prerequisites(db, run, plan, claim["card"])
    updated = transition_saved_plan(run, action, transition_args, ctx)
    if action == "worker":
        plan = load_snapshot(db, ident, run["active_plan_ref"], one_card=True)
        updated["claims"] = [dict(name=args[0], card=plan["tasks"][0]["id"], path=args[1],
                                  head=run["head"], ref=run["active_plan_ref"], registered=True)]
    if action == "check":
        updated.update(checked_claim=claim, checked_head=run["head"],
                       worker_snapshot=dict(head=ctx["worker_head"], tree=ctx["worker_tree"], base_tree=ctx["worker_base"]),
                       check_evidence=args[2], reviewed_claim=None)
    elif action == "review":
        updated.update(reviewed_claim=claim, review_evidence=dict(reviewer=args[2], evidence=args[3]))
    elif action == "record":
        receipt = dict(card=claim["card"], ref=claim["ref"], plan_revision=run["plan_revision"], commit=updated["head"],
                       tree=updated["tree"], check=run["check_evidence"],
                       review=run["review_evidence"], worker_snapshot=run["worker_snapshot"])
        previous_receipts = [r for r in run.get("receipts", [])
                             if (r["ref"], r["card"]) != (claim["ref"], claim["card"])]
        updated.update(receipts=[*previous_receipts, receipt],
                       corrections=[c for c in run.get("corrections", []) if c != claim["card"]], claims=[c for c in run["claims"] if c != claim],
                       workers=[w for w in run["workers"] if w["name"] != claim["name"]],
                       checked_claim=None, checked_head=None, reviewed_claim=None, review_evidence=None)
    if action == "eligible":
        return updated["head"]
    event = dict(action=action, args=args, head=updated["head"], tree=updated["tree"],
                 state=updated["state"], utc=datetime.now(timezone.utc).isoformat())
    if action in {"verify", "ready", "accept"}:
        event["ref"] = run["active_plan_ref"]
    if action in {"check", "review", "record"}:
        event["worker_snapshot"] = updated.get("worker_snapshot")
    if action == "record":
        event.update(claim=claim, previous_head=run["head"], ref=claim["ref"],
                     review=run["review_evidence"], receipt=receipt)
    db.execute("INSERT INTO runs VALUES (?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
               (ident, json.dumps(updated)))
    db.execute("INSERT INTO events VALUES (?,?)", (ident, json.dumps(event)))
    return updated


def display(result, as_json):
    if result is None:
        return
    if isinstance(result, str):
        print(result)
    elif result.get("kind") == "resume":
        if as_json:
            print(json.dumps(result))
        else:
            if result.get("question"):
                print(f"{result['id']}  {result['state']}\nQuestion  {result['question']}")
                return
            if "ready" in result:
                print(f"{result['id']}  {result['state']}")
                print(f"Worktree  {result['root']}\nBase      {result['base']}\nHEAD      {result['head']}\nPlan      {result['ref']}")
                for claim in result["claims"]:
                    print(f"Claim     {claim['card']}  {claim['name']}  {claim['path']}  "
                          f"{'registered' if claim['registered'] else 'pending creation'}")
                print("Recorded  " + (", ".join(result["recorded"]) or "none"))
                print("Ready     " + (", ".join(result["ready"]) or "none"))
                print(f"Blocked   {'yes' if result['blocked'] else 'no'}")
                print(f"Complete  {'yes' if result['complete'] else 'no'}")
            else:
                print(f"{result['id']}  {result['state']}  Task {result['task']}")
                print(f"Worktree  {result['root']}\nBase      {result['base']}\nHEAD      {result['head']}\nPlan      {result['ref']}")
                for worker in result["workers"]:
                    print(f"Worker    {worker['name']}  {worker['path']}")
                if result["implemented"] and result["state"] == "IMPLEMENTING":
                    print("Next      Verify the recorded implementation.")
            for question in result.get("open_questions", []):
                print(f"Question  {question['id']}  {question['question']}  ({', '.join(question['affected_ids'])}); notification {question.get('notification', 'pending')}")
            print("Recovery  " + result["recovery"]["next"])
            if result["recovery"].get("truncated"):
                print("Observed  Some worker observations omitted; inspect their claims directly.")
            for claim in result["claims"]:
                print(f"Observed  {claim['card']}  {claim['recovery']}")
    elif "comparison" in result:
        if as_json:
            print(json.dumps(result))
            return
        print("Same base" if result["same_base"] else "Different bases")
        for item in result["comparison"]:
            print(f"{item['id']}  {item['state']}\n  Base {item['base']}  HEAD {item['head']}")
            print(f"  ai-config at registration  {item['config_revision']}")
            print(f"  Questions {item['questions']}  Replans {item['replans']}  Fixes {item['fixes']}  "
                  f"Plan reviews {item['plan_reviews']}  Code reviews {item['code_reviews']}")
        print("Event counts only. Check the briefs, models, walkthroughs and results before drawing conclusions.")
    elif "runs" in result:
        if as_json:
            print(json.dumps(result))
        elif not result["runs"]:
            print("No runs yet. Start one with ai-runner start ID 'brief'.")
        else:
            for run in result["runs"]:
                print(f"{run['id']:<20} {run['state']:<24} {run['head'][:10]}  {run['root']}")
    else:
        summary = result.pop("notification_summary", None)
        next_step = NEXT[result["state"]]
        if result["state"] == "IMPLEMENTING":
            if result["workers"]:
                next_step = "Integrate assigned work, stage it and check the exact tree."
            elif not result["implemented"]:
                next_step = f"Assign ready work with ai-runner assign {result['id']} NAME CARD."
            else:
                next_step = f"Resume {result['id']} to identify ready cards or verify when all cards are recorded."
        if summary:
            next_step += " Fake notifications: " + summary + "."
        if as_json:
            print(json.dumps(dict(result, next=next_step)))
            return
        print(f"{result['id']}  {result['state']}\n{result['brief']}\nWorktree  {result['root']}")
        print(f"HEAD      {result['head']}\nTree      {result['tree']}")
        for worker in result["workers"]:
            print(f"Worker    {worker['name']}  {worker['path']}")
        for claim in result.get("claims", []):
            print(f"Claim     {claim['card']}  {claim['name']}  {claim['path']}  "
                  f"{'registered' if claim['registered'] else 'pending creation'}")
        for question in result.get("open_questions", []):
            print(f"Question  {question['id']}  {question['question']}")
        for field in ("question", "walkthrough"):
            if result.get(field):
                print(result[field])
        print(f"Next      {next_step}")
        if result["state"] in {"PLANNING", "WAITING_FOR_DECISION", "WAITING_FOR_APPROVAL", "IMPLEMENTING", "FIXING"}:
            command = "$implement-change" if result["state"] in {"IMPLEMENTING", "FIXING"} else "$deliver-task Resume"
            print(f"Chat      {command} {result['id']}")


def question_generation(db, ident, question_id):
    sequence = db.execute("SELECT COUNT(*) FROM events WHERE id=?", (ident,)).fetchone()[0]
    return hashlib.sha256(json.dumps([ident, question_id, sequence]).encode()).hexdigest()


def notification_tables(db):
    db.execute("CREATE TABLE IF NOT EXISTS notification_generations "
               "(generation TEXT PRIMARY KEY, run_id TEXT NOT NULL, question_id TEXT NOT NULL, "
               "details TEXT NOT NULL, attempt_limit INTEGER NOT NULL)")
    db.execute("CREATE TABLE IF NOT EXISTS notification_attempts "
               "(id TEXT PRIMARY KEY, generation TEXT NOT NULL, result TEXT NOT NULL)")
    db.execute("CREATE TABLE IF NOT EXISTS fake_notifications "
               "(generation TEXT PRIMARY KEY, details TEXT NOT NULL)")


def reserve_notification(db, ident, question_id, attempt_limit, generation_hint=None):
    require(isinstance(attempt_limit, int) and not isinstance(attempt_limit, bool) and attempt_limit > 0,
            "Notification limit must be a positive integer")
    db.execute("BEGIN IMMEDIATE")
    notification_tables(db)
    run = saved_run(db, ident)
    require(run is not None, "Unknown run")
    matches = [q for q in run.get("open_questions", []) if q["id"] == question_id
               and (generation_hint is None or q.get("generation") == generation_hint)]
    if matches:
        question = matches[0]
    else:
        row = db.execute("SELECT details FROM notification_generations WHERE generation=? AND run_id=? AND question_id=?",
                         (generation_hint, ident, question_id)).fetchone()
        require(row is not None, "Unknown open question")
        question = json.loads(row[0])
    stored_limit = question.get("notification_limit")
    require(stored_limit is None or stored_limit == attempt_limit, "Notification limit cannot change for a generation")
    if stored_limit is None:
        question["notification_limit"] = attempt_limit
    generation = question.get("generation")
    if not generation:
        generation = uuid.uuid4().hex
        question["generation"] = generation
    if matches:
        db.execute("UPDATE runs SET payload=? WHERE id=?", (json.dumps(run), ident))
    db.execute("INSERT OR IGNORE INTO notification_generations VALUES (?,?,?,?,?)",
               (generation, ident, question_id, json.dumps(question), attempt_limit))
    row = db.execute("SELECT attempt_limit FROM notification_generations WHERE generation=?", (generation,)).fetchone()
    require(row[0] == attempt_limit, "Notification limit cannot change for a generation")
    attempts = db.execute("SELECT result FROM notification_attempts WHERE generation=?", (generation,)).fetchall()
    if any(row[0] == "delivered" for row in attempts):
        db.commit()
        return question, generation, None, "delivered"
    if len(attempts) >= attempt_limit:
        raise NotificationLimitReached("Notification attempt limit reached")
    attempt = uuid.uuid4().hex
    db.execute("INSERT INTO notification_attempts VALUES (?,?,?)", (attempt, generation, "uncertain"))
    db.commit()
    return question, generation, attempt, "uncertain"


def fake_receive(db, generation, question):
    db.execute("BEGIN IMMEDIATE")
    db.execute("INSERT OR IGNORE INTO fake_notifications VALUES (?,?)", (generation, json.dumps(question)))
    db.commit()


def finish_notification(db, generation, attempt, result):
    require(result in {"delivered", "failed"}, "Invalid notification result")
    db.execute("BEGIN IMMEDIATE")
    db.execute("UPDATE notification_attempts SET result=? WHERE id=? AND generation=? AND result='uncertain'",
               (result, attempt, generation))
    db.commit()


def notification_status(db, generation):
    attempts = [row[0] for row in db.execute(
        "SELECT result FROM notification_attempts WHERE generation=?", (generation,))]
    if "delivered" in attempts:
        return "delivered"
    if "uncertain" in attempts:
        return "uncertain"
    return "failed" if attempts else "pending"


def notify_question(db, ident, question_id, limit, receiver=fake_receive, generation_hint=None):
    question, generation, attempt, status = reserve_notification(db, ident, question_id, limit, generation_hint)
    if attempt:
        try:
            receiver(db, generation, question)
            result = "delivered"
        except Exception:
            db.rollback()
            result = "failed"
        finish_notification(db, generation, attempt, result)
        status = notification_status(db, generation)
    return {"question": question["question"], "consequence": question["consequence"],
            "recommendation": question["recommendation"], "generation": generation,
            "notification": status, "notice": "Fake receiver only; no human was notified."}


def main(argv):
    as_json = os.getenv("AI_DELIVERY_FORMAT", "json") == "json"
    try:
        action, ident, root, head, parents, head_tree, staged_tree, plan_blob, path_ok, *args = argv
        ctx = dict(id=ident, root=root, head=head, parents=parents, head_tree=head_tree,
                   staged_tree=staged_tree, plan_blob=plan_blob, path_ok=path_ok,
                   config_revision=os.getenv("AI_CONFIG_REVISION", "unknown"),
                   worker_head=os.getenv("AI_DELIVERY_WORKER_HEAD", "-"),
                   worker_tree=os.getenv("AI_DELIVERY_WORKER_TREE", "-"),
                   worker_base=os.getenv("AI_DELIVERY_WORKER_BASE", "-"),
                   merged_tree=os.getenv("AI_DELIVERY_MERGED_TREE", "-"),
                   recovery=json.loads(os.getenv("AI_DELIVERY_RECOVERY", "{}")) if os.getenv("AI_DELIVERY_RECOVERY", "-") != "-" else {})
        if action in {"report-question", "retry-question"}:
            validate(action, args)
        limit = None
        if action == "report-question":
            details = json.loads(args[1])
            limit = details.get("notification_limit") if isinstance(details, dict) else None
        elif action == "retry-question":
            limit = int(args[1])
        if action in {"report-question", "retry-question"}:
            require(isinstance(limit, int) and not isinstance(limit, bool) and limit > 0,
                    "Supply a positive notification limit")
        with closing(sqlite3.connect(STATE_PATH, timeout=10)) as db:
            with db:
                result = execute(db, action, args, ctx, sys.stdin.read() if action == "save-plan" else None)
            if action in {"report-question", "retry-question"}:
                question = next(q for q in result["open_questions"] if q["id"] == args[0])
                try:
                    result = notify_question(db, ident, args[0], limit, generation_hint=question.get("generation"))
                except (Rejected, sqlite3.Error) as error:
                    db.rollback()
                    status = "pending"
                    try:
                        notification_tables(db)
                        status = notification_status(db, question.get("generation"))
                    except sqlite3.Error:
                        db.rollback()
                    result = {key: question[key] for key in ("question", "consequence", "recommendation")}
                    result.update(notification=status, error=str(error), notice="Fake receiver only; no human was notified.")
                print(json.dumps(result, ensure_ascii=False))
                return 0
        if action == "plan":
            print(json.dumps(result, ensure_ascii=False))
        else:
            display(result, as_json)
        return 0
    except (Rejected, ValueError, sqlite3.Error) as error:
        if as_json:
            print(json.dumps({"error": str(error)}))
        else:
            print(f"ai-runner: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    os.umask(0o077)
    sys.exit(main(sys.argv[1:]))
