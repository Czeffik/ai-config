"""Atomic private checkpoints and verified offline collection. Never launch a participant here."""

from contextlib import ExitStack, contextmanager
import fcntl
import json
import os
import tempfile
import time
from uuid import uuid4

from domain.comparison import RUBRIC
from domain.experiment import PROTOCOL, expand
from domain.experiment_release import assess, review_template
from domain.experiment_report import report
from domain.parsing import parse_answer
from domain.trials import digest
from infrastructure.artifacts import file_digest
from infrastructure.comparison_project import capture
from infrastructure.delivery_project import git, tree_hash
from infrastructure.wallet_comparison import grader_inputs
from infrastructure.wallet_grader import WalletGrader


def atomic(path, content):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as temp:
        temp.write(content)
        temp.flush()
        os.fsync(temp.fileno())
    os.replace(temp.name, path)


def encode(data):
    return json.dumps(data, indent=2, allow_nan=False) + "\n"


def private_root(directory, create=False):
    root = directory.resolve()
    if any((parent / ".git").exists() for parent in (root, *root.parents)):
        raise ValueError("Keep experiment evidence outside Git checkouts")
    if create:
        root.mkdir(mode=0o700)
    info = root.stat()
    if not root.is_dir() or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("Use an owner-only private experiment directory")
    return root


def writer(root):
    return _lock(root, read_only=False)


@contextmanager
def _lock(root, *, read_only):
    flags = os.O_RDONLY if read_only else os.O_CREAT | os.O_RDWR
    fd = os.open(root / ".writer", flags | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "r" if read_only else "r+") as lock:
        try:
            mode = fcntl.LOCK_SH if read_only else fcntl.LOCK_EX
            fcntl.flock(lock, mode | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise ValueError("An experiment or offline regrade is already writing here") from exc
        yield


def checkpoint(root, batch):
    atomic(root / "experiment.json", encode({"data": batch, "sha256": digest(batch)}))


def start(root, plan, mode):
    batch = {"protocol": PROTOCOL, "run": uuid4().hex, "plan": plan, "mode": mode, "attempts": []}
    checkpoint(root, batch)
    return batch


def identity(batch, entry):
    plan = batch["plan"]
    hashes = {k: plan[k] for k in ("plan_sha256", "shared_sha256", "grader_sha256", "price_sha256")}
    return {**entry, **hashes, "run": batch["run"], "base": plan["shared"]["base"],
            "variant_sha256": plan["variants"][entry["variant"]]["variant_sha256"]}


def unavailable(reason):
    return {"state": "unverified", "revision": None, "snapshot_sha256": None, "gaps": [reason]}


def begin(root, batch, entry):
    directory = root / entry["id"]
    directory.mkdir(mode=0o700)
    variant = batch["plan"]["variants"][entry["variant"]]
    row = {**identity(batch, entry), "requested": variant["requested"], "product": None, "grading_seconds": None,
           "sessions": [], "usage_complete": False, "wall_seconds": None, "approval_seconds": None, "gaps": [],
           "capture": unavailable("No confirmed stopped snapshot"), "uncertain": True,
           "workflow": {"stop": "interrupted", "stage": "dispatch", "corrections": None,
                        "handoff_present": False, "internal_ready": False}}
    batch["attempts"].append(row)
    checkpoint(root, batch)
    return directory, row


def freeze(directory, row, outcome, wall):
    target, handoff = outcome["binding"], outcome["handoff"]
    uncertain = outcome.get("uncertain", False)
    row.update({key: outcome[key] for key in ("workflow", "sessions", "usage_complete", "approval_seconds", "gaps")})
    row.update(wall_seconds=wall, uncertain=uncertain)
    if "detail_activity" in outcome:
        row["detail_activity"] = outcome["detail_activity"]
    if uncertain or target is None:
        row["capture"] = unavailable("Missing designated worktree or unconfirmed writer termination")
        return
    packet = directory / "candidate"
    packet.mkdir()
    evidence = capture(target, packet / "source")
    row["capture"] = evidence
    if evidence["state"] != "delivered":
        return
    if handoff and handoff.strip():
        (packet / "handoff.txt").write_text(handoff)
    row["workflow"]["handoff_present"] = (packet / "handoff.txt").is_file()
    history = git(target.project, "log", "--reverse", "--format=fuller", "--no-ext-diff", "--no-textconv",
                  "-p", target.base + ".." + evidence["revision"])
    (packet / "commits.txt").write_bytes(history)
    row["evidence_sha256"] = tree_hash(packet)
    atomic(directory / "assessment.json", encode(review_template(row)))


def verify_candidate(directory, row):
    packet = directory / "candidate"
    source = packet / "source"
    if (packet.is_symlink() or source.is_symlink() or tree_hash(packet) != row["evidence_sha256"]
            or tree_hash(source) != row["capture"]["snapshot_sha256"]):
        raise ValueError(f"Frozen source, history or handoff changed for {row['id']}")
    return source


def grade(root, batch, *, regrade=False):
    shared = batch["plan"]["shared"]
    if grader_inputs() != shared["grader"]:
        raise ValueError("Wallet grader drift. Regrade with the original inputs")
    grader = WalletGrader(shared["environment"]["image"], shared["grader"])
    for row in batch["attempts"]:
        if row["capture"]["state"] != "delivered":
            continue
        source = verify_candidate(root / row["id"], row)
        started = time.monotonic()
        product = grader.grade(source, row["capture"]["snapshot_sha256"])
        elapsed = time.monotonic() - started
        if grader_inputs() != shared["grader"]:
            raise ValueError("Wallet grader drift during grading")
        if regrade and product["incomplete"] and row["product"] and not row["product"]["incomplete"]:
            failure = {"candidate": row["capture"], "product": product, "grading_seconds": elapsed}
            atomic(root / row["id"] / "failed-regrade.json", encode(failure))
            raise ValueError("Incomplete regrade. Previous grades preserved. See failed-regrade.json")
        row.update(product=product, grading_seconds=elapsed)
        if not regrade:
            checkpoint(root, batch)
    if regrade:
        checkpoint(root, batch)


def read_batch(root):
    envelope = parse_answer((root / "experiment.json").read_text())
    batch = envelope["data"]
    if not isinstance(batch, dict) or batch.get("protocol") != PROTOCOL:
        raise ValueError("Unsupported experiment checkpoint protocol. Use its original checkout for historical evidence")
    if digest(batch) != envelope["sha256"]:
        raise ValueError("Experiment checkpoint changed")
    plan = batch["plan"]
    shared = plan["shared"]
    if (plan.get("protocol") != PROTOCOL or plan["plan_sha256"] != digest({k: v for k, v in plan.items() if k != "plan_sha256"})
            or digest(shared) != plan["shared_sha256"] or digest(shared["grader"]) != plan["grader_sha256"]
            or digest(shared["price"]) != plan["price_sha256"] or shared["rubric"] != RUBRIC
            or expand(plan["config"])["matrix"] != plan["matrix"]):
        raise ValueError("Frozen experiment plan changed")
    originals = iter(plan["matrix"])
    original, retries = None, 0
    for row in batch["attempts"]:
        if "retry_of" in row:
            retries += 1
            if original is None or retries > shared["retry"]["limit"]:
                raise ValueError("Unexpected retry")
            entry = {**original, "id": f"{original['id']}-retry{retries}", "retry_of": original["id"]}
        else:
            original, retries = next(originals, None), 0
            entry = original
        if (not entry or any(row.get(k) != v for k, v in identity(batch, entry).items())
                or row["requested"] != plan["variants"][entry["variant"]]["requested"]):
            raise ValueError("Attempt identity or order changed")
        directory = root / row["id"]
        if directory.is_symlink() or not directory.is_dir():
            raise ValueError("Missing or redirected attempt directory")
        if "dialogue" in row:
            ledger = directory / "decisions.json"
            if ledger.is_symlink() or not ledger.is_file() or file_digest(ledger) != row["dialogue"]["sha256"]:
                raise ValueError("Operator decision ledger changed")
        if row["capture"]["state"] == "delivered":
            verify_candidate(directory, row)
    return batch


def collect(directory, regrade=False):
    root = private_root(directory)
    batch = read_batch(root)
    if regrade:
        with writer(root):
            batch = read_batch(root)
            grade(root, batch, regrade=True)
    human = batch["plan"]["shared"]["approval"]["human_release"]
    rows = []
    for row in batch["attempts"]:
        path = root / row["id"] / "assessment.json"
        if path.is_symlink():
            raise ValueError("Expected a regular independent assessment")
        form = parse_answer(path.read_text()) if path.exists() else None
        rows.append({**row, "release": assess(row, form, human)})
    return {**report(batch["plan"], rows), "mode": batch["mode"], "run": batch["run"]}


def collected_blocks(*directories):
    """Keep live dispatch and regrading out of the entire comparison read."""
    with ExitStack() as locks:
        for directory in directories:
            locks.enter_context(_lock(private_root(directory), read_only=True))
        return [collect(directory) for directory in directories]
