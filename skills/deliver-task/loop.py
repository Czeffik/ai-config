"""Bounded local delivery loop using the saved state and fake subprocess adapter.

The caller provides a local Git-observation driver. No model or human-facing
notification is launched here. Interrupted effects require manual recovery.
"""
import importlib.util
import json
import math
import sqlite3
from pathlib import Path


def _module(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


state = _module("state")
execution = _module("execution")


def required_inputs(db, run, card):
    """Collect resolved questions and verified direct predecessor receipts."""
    ref = run["active_plan_ref"]
    verified = set(state.completed_cards(db, run, ref))
    if not set(card["depends_on"]) <= verified:
        raise ValueError("Missing verified predecessor receipt")
    receipts = {receipt["card"]: receipt for receipt in run.get("receipts", [])
                if receipt.get("ref") == ref and receipt["card"] in verified}
    pending = {}
    decisions = []
    for event in state.history(db, run["id"]):
        if event.get("ref") != ref:
            continue
        if event["action"] == "report-question":
            ident, raw = event["args"]
            pending[ident] = json.loads(raw)
        elif event["action"] == "resolve-question":
            ident, answer = event["args"]
            question = pending.pop(ident, None)
            if question and card["id"] in question["affected_ids"]:
                decisions.append({"id": ident, "question": question["question"],
                                    "answer": answer, "output": question["output"],
                                    "attempt": question["attempt"]})
    return {"decisions": decisions, "predecessors": [receipts[dep] for dep in card["depends_on"]]}


def question_events(db, ident):
    """Associate each resolution with its question generation in append-only history."""
    pending = {}
    generations = {}
    for rowid, raw in db.execute("SELECT rowid, payload FROM events WHERE id=? ORDER BY rowid", (ident,)):
        event = json.loads(raw)
        if event["action"] == "report-question":
            question_id = event["args"][0]
            generations[question_id] = generations.get(question_id, 0) + 1
            pending[question_id] = (generations[question_id], event)
        elif event["action"] == "resolve-question":
            yield pending.pop(event["args"][0], (None, None)), event


def decision_table(db):
    db.execute("CREATE TABLE IF NOT EXISTS loop_decisions (run_id TEXT, question_id TEXT, generation INTEGER, answer TEXT, disposition TEXT, PRIMARY KEY(run_id, question_id, generation))")


def check_driver(run, ident, driver):
    """Reject a driver for another run or integration worktree before effects."""
    context = driver.context()
    if (context.get("id") != ident or run["id"] != ident
            or context.get("root") != run["root"] or context.get("head") != run["head"]):
        raise ValueError("Driver does not match the saved run and integration HEAD")
    return context


def answer_question(*, db, ident, driver, question_id, generation, answer, disposition):
    """Resolve one question generation, numbered from 1 per ID in report order.

    Callers must retain the generation they are answering across retries.
    Repeating an earlier answer is harmless even if the ID has been reused.
    """
    if type(generation) is not int or generation < 1:
        raise ValueError("An explicit positive question generation is required")
    if disposition not in {"clarification", "requirement-change"} or not answer.strip():
        raise ValueError("An answer and its explicit disposition are required")
    db.execute("BEGIN IMMEDIATE")
    try:
        decision_table(db)
        run = state.saved_run(db, ident)
        context = check_driver(run, ident, driver)
        reports = [(rowid, json.loads(raw)) for rowid, raw in db.execute(
            "SELECT rowid, payload FROM events WHERE id=? ORDER BY rowid", (ident,))]
        reports = [(rowid, event) for rowid, event in reports if event["action"] == "report-question"
                   and event["args"][0] == question_id]
        if not reports:
            raise ValueError("No matching question")
        if generation > len(reports):
            raise ValueError("No matching question generation")
        prior = db.execute("SELECT answer, disposition FROM loop_decisions WHERE run_id=? AND question_id=? AND generation=?", (ident, question_id, generation)).fetchone()
        if generation != len(reports) or not any(q["id"] == question_id for q in run.get("open_questions", [])):
            if prior == (answer, disposition):
                db.commit()
                return
            raise ValueError("No matching open question")
        db.execute("INSERT INTO loop_decisions VALUES (?,?,?,?,?)", (ident, question_id, generation, answer, disposition))
        state.execute(db, "resolve-question", [question_id, answer], context, begin=False)
        if disposition == "requirement-change":
            state.execute(db, "replan", ["Requirement changed: " + question_id], context, begin=False)
        db.commit()
    except BaseException:
        db.rollback()
        raise


def drain(*, db, ident, driver, client, timeout_seconds, max_output_bytes,
          max_actions, notification_limit, max_corrections):
    """Drain approved work with fake actors and explicit per-call limits.

    Driver methods observe or perform local Git operations and return the context
    expected by state.execute. Every state transition and session reservation is
    committed before the next effect. An interrupted or uncertain attempt stops
    for recovery, never silently repeats. Human approval and acceptance stay manual.
    """
    for value in (max_actions, notification_limit):
        if type(value) is not int or value <= 0:
            raise ValueError("Explicit positive action and notification limits required")
    if type(max_corrections) is not int or max_corrections < 0:
        raise ValueError("An explicit nonnegative correction limit is required")
    if (isinstance(timeout_seconds, bool) or not isinstance(timeout_seconds, (int, float))
            or not math.isfinite(timeout_seconds) or timeout_seconds <= 0
            or type(max_output_bytes) is not int or max_output_bytes <= 0):
        raise ValueError("Explicit positive session limits required")
    try:
        check_driver(state.saved_run(db, ident), ident, driver)
    except ValueError:
        return {"status": "stopped", "reason": "inspect changed integration worktree or HEAD",
                "sessions_started": 0, "active_sessions": None}
    decision_table(db)
    db.execute("CREATE TABLE IF NOT EXISTS loop_attempts (run_id TEXT, card TEXT, generation INTEGER, role TEXT, result TEXT, PRIMARY KEY(run_id, card, generation, role))")
    db.execute("CREATE TABLE IF NOT EXISTS loop_blockers (run_id TEXT, claim TEXT, question_id TEXT, PRIMARY KEY(run_id, claim))")
    # Old unbound reservations are retained for inspection, never inferred to
    # belong to a newer registration with the same name or card.
    for table, columns in {
        "loop_attempts": (("claim_data", "TEXT"), ("registration_rowid", "INTEGER")),
        "loop_blockers": (("claim_data", "TEXT"), ("registration_rowid", "INTEGER"),
                          ("report_rowid", "INTEGER"), ("question_generation", "TEXT")),
    }.items():
        existing = {row[1] for row in db.execute(f"PRAGMA table_info({table})")}
        for column, kind in columns:
            if column not in existing:
                db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {kind}")
    db.commit()
    count = 0
    observations = [row[0] for row in db.execute("SELECT result FROM loop_attempts WHERE run_id=?", (ident,))]
    unobserved_prior = any(item == "uncertain" or json.loads(item).get("active_sessions") != 0
                           for item in observations)
    active_sessions = 0 if observations and not unobserved_prior else None

    def transition(action, args, context):
        with db:
            return state.execute(db, action, args, context)

    def registration(claim):
        """Bind to the latest registration for this name, including manual workers."""
        run = state.saved_run(db, ident)
        if claim not in run.get("claims", []) or not claim.get("registered"):
            return None
        registrations = []
        for rowid, raw in db.execute("SELECT rowid, payload FROM events WHERE id=? ORDER BY rowid", (ident,)):
            event = json.loads(raw)
            if event["action"] in {"register-claim", "worker"} and event["args"][0] == claim["name"]:
                registrations.append((rowid, event))
        if not registrations:
            return None
        rowid, event = registrations[-1]
        expected = ([claim["name"], claim["card"], claim["path"]]
                    if event["action"] == "register-claim" else [claim["name"], claim["path"]])
        return rowid if event["args"] == expected else None

    def marker_valid(claim, marker):
        question_id, claim_data, registered_at, reported_at, question_generation = marker
        if not claim_data or not registered_at or not reported_at or not question_generation:
            return False
        if json.loads(claim_data) != claim or registration(claim) != registered_at or reported_at <= registered_at:
            return False
        rows = [(rowid, json.loads(raw)) for rowid, raw in db.execute(
            "SELECT rowid, payload FROM events WHERE id=? AND rowid>=? ORDER BY rowid", (ident, reported_at))]
        reports = [(rowid, event) for rowid, event in rows
                   if event["action"] == "report-question" and event["args"][0] == question_id]
        if len(reports) != 1 or reports[0][0] != reported_at:
            return False
        event = reports[0][1]
        if event.get("ref") != claim["ref"] or claim["card"] not in json.loads(event["args"][1])["affected_ids"]:
            return False
        count_before = db.execute("SELECT COUNT(*) FROM events WHERE id=? AND rowid<?", (ident, reported_at)).fetchone()[0]
        token = state.hashlib.sha256(json.dumps([ident, question_id, count_before]).encode()).hexdigest()
        if token != question_generation:
            return False
        current = [q for q in state.saved_run(db, ident).get("open_questions", []) if q["id"] == question_id]
        if current:
            return current[0].get("generation") == question_generation
        return any(event["action"] == "resolve-question" and event["args"][0] == question_id
                   and event.get("ref") == claim["ref"]
                   for _, event in rows)

    def invoke(card, role, inputs, workdir, attempt=0):
        key = role if attempt == 0 else f"{role}-{attempt}"
        nonlocal count, active_sessions
        previous = db.execute("SELECT result FROM loop_attempts WHERE run_id=? AND card=? AND generation=? AND role=?",
                              (ident, card["id"], generation, key)).fetchone()
        if previous:
            return None
        if count >= max_actions:
            return None
        claim = next(c for c in state.saved_run(db, ident)["claims"] if c["card"] == card["id"])
        registered_at = registration(claim)
        if registered_at is None:
            return None
        with db:
            db.execute("INSERT INTO loop_attempts (run_id, card, generation, role, result, claim_data, registration_rowid) VALUES (?,?,?,?,?,?,?)",
                       (ident, card["id"], generation, key, "uncertain", json.dumps(claim, sort_keys=True), registered_at))
        count += 1
        result = execution.execute_stub(client=client, card=card, required_inputs=inputs,
                                        working_directory=workdir, role=role,
                                        timeout_seconds=timeout_seconds, max_output_bytes=max_output_bytes)
        active_sessions = 0 if result.get("active_sessions") == 0 and not unobserved_prior else None
        with db:
            db.execute("UPDATE loop_attempts SET result=? WHERE run_id=? AND card=? AND generation=? AND role=?",
                       (json.dumps(result), ident, card["id"], generation, key))
        return result

    def stopped(reason):
        return {"status": "stopped", "reason": reason, "sessions_started": count,
                "active_sessions": active_sessions}

    def suspend_blocker(claim, details):
        """Persist the question before safely releasing its preserved worker."""
        if not isinstance(details, dict):
            return False
        marker = db.execute("SELECT question_id, claim_data, registration_rowid, report_rowid, question_generation FROM loop_blockers WHERE run_id=? AND claim=?", (ident, claim["name"])).fetchone()
        if marker is None:
            registered_at = registration(claim)
            if registered_at is None:
                return False
            details = dict(details, notification_limit=notification_limit)
            if isinstance(details.get("affected_ids"), list) and claim["card"] not in details["affected_ids"]:
                details["affected_ids"] = [*details["affected_ids"], claim["card"]]
            question_id = details.pop("id", claim["card"])
            with db:
                db.execute("BEGIN IMMEDIATE")
                if registration(claim) != registered_at:
                    return False
                state.execute(db, "report-question", [question_id, json.dumps(details)], driver.context(), begin=False)
                report_rowid = db.execute("SELECT MAX(rowid) FROM events WHERE id=?", (ident,)).fetchone()[0]
                saved = state.saved_run(db, ident)
                question = next(q for q in saved["open_questions"] if q["id"] == question_id)
                db.execute("INSERT INTO loop_blockers (run_id, claim, question_id, claim_data, registration_rowid, report_rowid, question_generation) VALUES (?,?,?,?,?,?,?)",
                           (ident, claim["name"], question_id, json.dumps(claim, sort_keys=True), registered_at,
                            report_rowid, question["generation"]))
            marker = (question_id, json.dumps(claim, sort_keys=True), registered_at, report_rowid, question["generation"])
        else:
            question_id = marker[0]
        if not marker_valid(claim, marker):
            return False
        run = state.saved_run(db, ident)
        question = next((q for q in run.get("open_questions", []) if q["id"] == question_id), None)
        if question and question["generation"] not in notification_retries:
            notification_retries.add(question["generation"])
            try:
                state.notify_question(db, ident, question_id, question["notification_limit"])
            except (sqlite3.Error, state.NotificationLimitReached):
                db.rollback()
        with db:
            # Keep the registration stable through Git cleanup and claim release.
            db.execute("BEGIN IMMEDIATE")
            current = state.saved_run(db, ident)
            if not marker_valid(claim, marker):
                return False
            context = driver.context()
            if context["staged_tree"] != context["head_tree"]:
                if current["state"] not in {"CHECKED", "FIXING"} or context["staged_tree"] != current["tree"]:
                    return False
                try:
                    context = driver.abandon(context["staged_tree"])
                except ValueError:
                    return False
            if context["head"] != current["head"] or context["staged_tree"] != context["head_tree"]:
                return False
            if current["state"] in {"CHECKED", "FIXING"}:
                state.execute(db, "suspend-blocked-claim", [claim["name"], question_id], context, begin=False)
            state.execute(db, "release-claim", [claim["name"], "Fake actor stopped; output preserved"], context, begin=False)
            db.execute("DELETE FROM loop_blockers WHERE run_id=? AND claim=?", (ident, claim["name"]))
        return True

    notification_retries = set()
    while count < max_actions:
        run = state.saved_run(db, ident)
        try:
            check_driver(run, ident, driver)
        except ValueError:
            return stopped("inspect changed integration worktree or HEAD")
        if not run.get("active_plan_ref") or run["state"] in {"PLANNING", "WAITING_FOR_DECISION", "WAITING_FOR_APPROVAL"}:
            return stopped("revised plan requires review and authorization")
        for (generation, question), resolution in question_events(db, ident):
            if resolution.get("ref") != run.get("active_plan_ref"):
                continue
            decision = db.execute("SELECT answer, disposition FROM loop_decisions WHERE run_id=? AND question_id=? AND generation=?", (ident, resolution["args"][0], generation)).fetchone()
            if not decision or decision != (resolution["args"][1], "clarification"):
                return stopped("decision requires classification or revised plan inspection")
        if any(receipt.get("ref") != run.get("active_plan_ref") for receipt in run.get("receipts", [])):
            return stopped("inspect applicability of earlier receipts")
        # Retry each open notification at most once per drain. Reservations and
        # receiver deduplication make a prior interrupted delivery safe to retry.
        for question in run.get("open_questions", []):
            token = question.get("generation")
            if token and token not in notification_retries:
                notification_retries.add(token)
                try:
                    state.notify_question(db, ident, question["id"], question["notification_limit"])
                except (sqlite3.Error, state.NotificationLimitReached):
                    db.rollback()
        if run.get("claims"):
            claim = run["claims"][0]
            marker = db.execute("SELECT question_id, claim_data, registration_rowid, report_rowid, question_generation FROM loop_blockers WHERE run_id=? AND claim=?", (ident, claim["name"])).fetchone()
            if marker:
                if suspend_blocker(claim, {}):
                    continue
                return stopped("inspect blocked worker and integration tree")
            generation = sum(event["action"] == "claim" and event["args"][1] == claim["card"]
                             for event in state.history(db, ident))
            row = db.execute("SELECT result FROM loop_attempts WHERE run_id=? AND card=? AND generation=? AND claim_data=? AND registration_rowid=? ORDER BY rowid DESC LIMIT 1",
                             (ident, claim["card"], generation, json.dumps(claim, sort_keys=True), registration(claim))).fetchone()
            if row and row[0] != "uncertain":
                observation = json.loads(row[0])
                if observation.get("outcome") == "blocker" and observation.get("active_sessions") == 0:
                    if suspend_blocker(claim, observation["result"]):
                        continue
                    return stopped("inspect blocked worker and integration tree")
            return stopped("inspect existing claim")
        plan = state.load_snapshot(db, ident, run["active_plan_ref"])
        receipts = state.completed_cards(db, run, run["active_plan_ref"])
        selected = state.select_action(plan, run, verified_receipts=receipts)
        if selected["action"] in {"wait", "finished"}:
            context = driver.context()
            if context["root"] != run["root"] or context["head"] != run["head"]:
                return stopped("inspect changed integration worktree or HEAD")
            return {"status": selected["action"], "reason": selected.get("reason"),
                    "sessions_started": count, "active_sessions": active_sessions}
        if selected["action"] == "verify":
            return stopped("final verification requires manual action")
        if selected["action"] != "claim":
            return stopped("inspect existing workflow state")
        card = state.read_card(db, ident, run["active_plan_ref"], selected["card"])
        generation = 1 + sum(event["action"] == "claim" and event["args"][1] == card["id"]
                             for event in state.history(db, ident))
        name, path = driver.assignment(card, generation)
        ctx = driver.context()
        transition("claim", [name, card["id"], str(path)], ctx)
        ctx = driver.register(name, card, path)
        transition("register-claim", [name, card["id"], str(path)], ctx)
        inputs = required_inputs(db, run, card)
        result = invoke(card, "implementer", inputs, path)
        if not result or result["outcome"] == "unknown":
            return stopped("implementation outcome uncertain")
        if result.get("active_sessions") != 0:
            return stopped("inspect actor process group")
        if result["outcome"] == "blocker":
            claim = next(c for c in state.saved_run(db, ident)["claims"] if c["name"] == name)
            if not suspend_blocker(claim, result["result"]):
                return stopped("inspect blocked worker and integration tree")
            continue
        if result["outcome"] not in {"diff", "correction"}:
            return stopped("unexpected implementation outcome")
        correction = 0
        while True:
            current = state.saved_run(db, ident)
            observed = driver.context()
            if (observed["root"] != current["root"] or observed["head"] != current["head"]
                    or observed["staged_tree"] != current["tree"]):
                return stopped("inspect changed integration worktree or HEAD")
            try:
                ctx, evidence = driver.check(card, result)
            except ValueError:
                return stopped("inspect changed integration worktree or HEAD")
            transition("check", [card["id"], ctx["staged_tree"], evidence], ctx)
            if count >= max_actions:
                return stopped("session limit")
            result = invoke(card, "reviewer", dict(inputs, tree=ctx["staged_tree"], check=evidence),
                            path, correction)
            if not result or result["outcome"] == "unknown":
                return stopped("review outcome uncertain")
            if result.get("active_sessions") != 0:
                return stopped("inspect actor process group")
            if result["outcome"] == "blocker":
                claim = next(c for c in state.saved_run(db, ident)["claims"] if c["name"] == name)
                if not suspend_blocker(claim, result["result"]):
                    return stopped("inspect blocked worker and integration tree")
                break
            if result["outcome"] == "review":
                break
            if result["outcome"] != "correction" or correction >= max_corrections:
                return stopped("review requires correction or correction limit reached")
            if count >= max_actions:
                return stopped("session limit")
            after_review = driver.context()
            if (after_review["root"] != ctx["root"] or after_review["head"] != ctx["head"]
                    or after_review["staged_tree"] != ctx["staged_tree"]):
                return stopped("inspect changed integration worktree or HEAD")
            transition("fix", [json.dumps(result["result"])], after_review)
            correction += 1
            result = invoke(card, "implementer", dict(inputs, review=result["result"]), path, correction)
            if not result or result["outcome"] == "unknown":
                return stopped("correction outcome uncertain")
            if result.get("active_sessions") != 0:
                return stopped("inspect actor process group")
            if result["outcome"] == "blocker":
                claim = next(c for c in state.saved_run(db, ident)["claims"] if c["name"] == name)
                if not suspend_blocker(claim, result["result"]):
                    return stopped("inspect blocked worker and integration tree")
                break
            if result["outcome"] != "correction":
                return stopped("correction outcome uncertain")
        if result["outcome"] == "blocker":
            continue
        reviewer, evidence = driver.review(card, result)
        transition("review", [card["id"], ctx["staged_tree"], reviewer, evidence], driver.context())
        transition("record", [], driver.record(card))
    return stopped("session limit")


def demo_actor():
    """The only actor exposed by the demo entry point; it runs locally."""
    import sys
    request = json.load(sys.stdin)
    card, role = request["card"]["id"], request["role"]
    if role == "reviewer":
        outcome, result = "review", {"evidence": "independent local fake review"}
    elif card == "A":
        outcome, result = "blocker", {"id": "refund", "question": "Refund policy?",
            "consequence": "A and B wait", "recommendation": "Refund", "attempt": "A-1",
            "output": "preserved local output", "affected_ids": ["A"]}
    else:
        Path(request["working_directory"], "result-" + card).write_text("local fake output\n")
        outcome, result = "diff", {"evidence": "local fake diff"}
    print(json.dumps({"outcome": outcome, "result": result, "model": None, "cost": None}))


class DemoGit:
    """Observe and integrate local fake changes in a disposable repository."""
    def __init__(self, path):
        import os
        import subprocess
        self.subprocess = subprocess
        self.env = {key: value for key, value in os.environ.items()
                    if not key.upper().startswith("GIT_")}
        self.env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
                        GIT_CONFIG_SYSTEM=os.devnull, GIT_ATTR_NOSYSTEM="1")
        self.path = Path(path)
        self.repo = self.path / "repo"
        self.repo.mkdir()
        template = self.path / "empty-template"
        template.mkdir()
        self.git("init", "-q", "--template", str(template))
        self.git("config", "user.name", "Local demo")
        self.git("config", "user.email", "demo@invalid")
        (self.repo / "base").write_text("base\n")
        self.git("add", "base")
        self.git("commit", "-qm", "base")
        self.worker = None

    def git(self, *args, cwd=None):
        return self.subprocess.run(["git", *args], cwd=cwd or self.repo, check=True,
                                   capture_output=True, text=True, env=self.env).stdout.strip()

    def context(self):
        ctx = dict(id="demo", root=str(self.repo), head=self.git("rev-parse", "HEAD"),
                   head_tree=self.git("rev-parse", "HEAD^{tree}"), staged_tree=self.git("write-tree"),
                   parents="-", plan_blob="-", path_ok="yes")
        if self.worker:
            ctx.update(worker_head=self.git("rev-parse", "HEAD", cwd=self.worker),
                       worker_base=self.git("rev-parse", "HEAD^{tree}", cwd=self.worker),
                       worker_tree=self.git("write-tree", cwd=self.worker), merged_tree=ctx["staged_tree"])
        return ctx

    def assignment(self, card, generation):
        path = self.path / ("worker-" + card["id"] + "-" + str(generation))
        return path.name, path

    def register(self, name, card, path):
        self.git("worktree", "add", "-qb", name, str(path))
        self.worker = path
        return self.context()

    def check(self, card, result):
        if self.git("diff", "--name-only") or self.git("ls-files", "--others", "--exclude-standard"):
            raise ValueError("Integration worktree changed; inspect before checks")
        self.git("reset", "--hard", "-q", "HEAD")
        self.git("add", "-A", cwd=self.worker)
        patch = self.subprocess.run(["git", "diff", "--cached", "--binary"], cwd=self.worker,
                                    check=True, capture_output=True, env=self.env).stdout
        self.subprocess.run(["git", "apply", "--index"], cwd=self.repo, input=patch, check=True,
                            env=self.env)
        return self.context(), "local fake checks pass"

    def abandon(self, expected_tree):
        if (self.git("write-tree") != expected_tree
                or self.git("diff", "--name-only")
                or self.git("ls-files", "--others", "--exclude-standard")):
            raise ValueError("Integration worktree changed; inspect before recovery")
        self.git("reset", "--hard", "-q", "HEAD")
        self.worker = None
        return self.context()

    def review(self, card, result):
        return "independent-local-fake-reviewer", result["result"]["evidence"]

    def record(self, card):
        parent = self.git("rev-parse", "HEAD")
        self.git("commit", "-qm", "integrate " + card["id"])
        ctx = dict(self.context(), parents=parent)
        self.worker = None
        return ctx


def demo(*, timeout_seconds, max_output_bytes, max_actions, notification_limit, max_corrections):
    """Run the A/B/C example in disposable storage with local fake actors only."""
    import sqlite3
    import sys
    import tempfile
    with tempfile.TemporaryDirectory(prefix="delivery-demo-") as directory:
        git = DemoGit(directory)
        ctx = git.context()
        head = ctx["head"]
        plan = {"repository": str(git.repo), "base": head, "goal": "local demo", "constraints": [],
                "acceptance": ["fake work recorded"], "tasks": [
                    {"id": card, "outcome": card, "allowed_paths": ["result-" + card], "depends_on": deps,
                     "checks": [{"command": "local fake", "expected": "pass"}]}
                    for card, deps in [("A", []), ("B", ["A"]), ("C", [])]]}
        ref = state.snapshot_reference("demo", 1, head, plan)
        run = {"id": "demo", "root": str(git.repo), "base": head, "head": head, "tree": ctx["head_tree"],
               "state": "IMPLEMENTING", "workflow_version": 1, "snapshot_version": 1,
               "plan_revision": 1, "active_plan_ref": ref, "plan_ref": ref, "reviewed_plan_ref": ref,
               "claims": [], "workers": [], "implemented": False, "blocks": [], "corrections": [], "receipts": []}
        with sqlite3.connect(str(Path(directory) / "runs.sqlite")) as db:
            db.execute("CREATE TABLE runs (id TEXT PRIMARY KEY, payload TEXT NOT NULL)")
            db.execute("CREATE TABLE events (id TEXT, payload TEXT NOT NULL)")
            db.execute("CREATE TABLE plan_snapshots (id TEXT, revision INTEGER, head TEXT, ref TEXT, content TEXT)")
            db.execute("INSERT INTO runs VALUES (?,?)", ("demo", json.dumps(run)))
            db.execute("INSERT INTO plan_snapshots VALUES (?,?,?,?,?)", ("demo", 1, head, ref, json.dumps(plan)))
            db.commit()
            result = drain(db=db, ident="demo", driver=git, client=[sys.executable, str(Path(__file__).resolve()), "--actor"],
                           timeout_seconds=timeout_seconds, max_output_bytes=max_output_bytes, max_actions=max_actions,
                           notification_limit=notification_limit, max_corrections=max_corrections)
            saved = state.saved_run(db, "demo")
            result.update(recorded=state.completed_cards(db, saved, ref),
                          questions=[q["question"] for q in saved.get("open_questions", [])],
                          notice="Disposable local demo; no human notification or model sessions.")
            return result


def main():
    import argparse
    import sys
    if sys.argv[1:] == ["--actor"]:
        demo_actor()
        return
    parser = argparse.ArgumentParser(description="Run a disposable local fake delivery demo")
    parser.add_argument("--timeout-seconds", type=float, required=True)
    parser.add_argument("--max-output-bytes", type=int, required=True)
    parser.add_argument("--max-actions", type=int, required=True)
    parser.add_argument("--notification-limit", type=int, required=True)
    parser.add_argument("--max-corrections", type=int, required=True)
    args = parser.parse_args()
    print(json.dumps(demo(**vars(args))))


if __name__ == "__main__":
    main()
