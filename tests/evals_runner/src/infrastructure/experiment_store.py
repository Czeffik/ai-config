"""Atomic private checkpoints and verified offline collection. Never launch a participant here."""

from contextlib import ExitStack, contextmanager
import fcntl
import json
import os
import tempfile
from pathlib import Path
from uuid import uuid4

from domain.comparison import RUBRIC
from domain.experiment import PROTOCOL, expand_block, is_wallet
from domain.continuation import verify_link
from domain.experiment_report import report
from domain.parsing import parse_answer
from domain.trials import digest
from infrastructure.artifacts import file_digest
from infrastructure.comparison_project import capture
from infrastructure.delivery_project import git, tree_hash
from infrastructure.grade_adapter import Graders, assessment, templates


def atomic(path, content):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as temp:
        temp.write(content)
        temp.flush()
        os.fsync(temp.fileno())
    os.replace(temp.name, path)
    parent = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(parent)
    finally:
        os.close(parent)


def encode(data):
    return json.dumps(data, indent=2, allow_nan=False) + "\n"


def private_root(directory, create=False):
    if directory.is_symlink():
        raise ValueError("A private directory cannot be redirected")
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


def start(root, plan, mode, original=None):
    batch = {"protocol": PROTOCOL, "run": uuid4().hex, "plan": plan, "mode": mode, "attempts": []}
    if original is not None:
        batch["original"] = str(original)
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


def _packet_digest(packet):
    modes = {}
    for path in packet.rglob("*"):
        if path.is_file():
            info = path.stat()
            if info.st_nlink != 1:
                raise ValueError("Linked candidate evidence")
            modes[path.relative_to(packet).as_posix()] = info.st_mode
        elif not path.is_dir():
            raise ValueError("Expected ordinary candidate files")
    return digest([tree_hash(packet), modes])


def freeze(directory, row, outcome, wall, config):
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
    if (not target.wallet and evidence["state"] == "unchanged" and handoff and handoff.strip()
            and row["workflow"]["stop"] == "completed"):
        evidence["state"] = "delivered"
    row["capture"] = evidence
    if evidence["state"] != "delivered":
        return
    if handoff and handoff.strip():
        (packet / "handoff.txt").write_text(handoff)
    row["workflow"]["handoff_present"] = (packet / "handoff.txt").is_file()
    # Match the order of commit_details and include edits introduced by the merge itself.
    options = [] if target.wallet else ["--topo-order", "--diff-merges=first-parent", "--binary", "--no-renames"]
    history = git(target.project, "log", "--reverse", "--format=fuller", "--no-ext-diff", "--no-textconv",
                  *options, "-p", target.base + ".." + evidence["revision"])
    (packet / "commits.txt").write_bytes(history)
    row["evidence_sha256"] = _packet_digest(packet)
    for path, form in templates(directory, row, config):
        atomic(path, encode(form))


def verify_candidate(directory, row):
    packet = directory / "candidate"
    source = packet / "source"
    if (packet.is_symlink() or source.is_symlink() or _packet_digest(packet) != row["evidence_sha256"]
            or tree_hash(source) != row["capture"]["snapshot_sha256"]):
        raise ValueError(f"Frozen source, history or handoff changed for {row['id']}")
    return source


def grade(root, batch, *, regrade=False):
    graders = Graders(batch["plan"])
    for row in batch["attempts"]:
        if row["capture"]["state"] != "delivered":
            continue
        directory = root / row["id"]
        source = verify_candidate(directory, row)
        result = graders.check(source, row)
        verify_candidate(directory, row)
        if regrade:
            previous = row.get("findings", {})
            lost = any((item["status"] in ("error", "incomplete", "unverified") or
                        item["score"] is None and previous.get(name, {}).get("score") is not None)
                       for name, item in result["findings"].items())
            if lost or result["product"] and result["product"]["incomplete"]:
                atomic(directory / "failed-regrade.json", encode(result))
                raise ValueError("Incomplete regrade. Previous grades preserved. See failed-regrade.json")
        row.update(result)
        if not regrade:
            checkpoint(root, batch)
    if regrade:
        checkpoint(root, batch)


def read_batch(root, *, allow_tail=True):
    envelope = parse_answer((root / "experiment.json").read_text())
    batch = envelope["data"]
    if not isinstance(batch, dict) or batch.get("protocol") != PROTOCOL:
        raise ValueError("Unsupported experiment checkpoint protocol. Use its original checkout for historical evidence")
    if digest(batch) != envelope["sha256"]:
        raise ValueError("Experiment checkpoint changed")
    plan = batch["plan"]
    shared = plan["shared"]
    config = plan["config"]
    schedule = expand_block(config)["matrix"]
    if "continuation" in plan:
        if not allow_tail:
            raise ValueError("Cannot continue a continuation")
        original = read_batch(private_root(Path(batch["original"])), allow_tail=False)
        verify_link(original, batch)
        schedule = schedule[len(original["attempts"]):]
    if (plan.get("protocol") != PROTOCOL or plan["plan_sha256"] != digest({k: v for k, v in plan.items() if k != "plan_sha256"})
            or digest(shared) != plan["shared_sha256"] or digest(shared["grader"]) != plan["grader_sha256"]
            or digest(shared["price"]) != plan["price_sha256"] or is_wallet(config) and shared["rubric"] != RUBRIC
            or schedule != plan["matrix"]):
        raise ValueError("Frozen experiment plan changed")
    originals = iter(plan["matrix"])
    original, retries = None, 0
    for row in batch["attempts"]:
        if "retry_of" in row:
            retries += 1
            if (original is None or retries > shared["retry"]["limit"] or prior["uncertain"]
                    or prior["workflow"]["stop"] not in shared["retry"]["on"]):
                raise ValueError("Unexpected retry")
            entry = {**original, "id": f"{original['id']}-retry{retries}", "retry_of": original["id"]}
        else:
            original, retries = next(originals, None), 0
            entry = original
        if (not entry or any(row.get(k) != v for k, v in identity(batch, entry).items())
                or row["requested"] != plan["variants"][entry["variant"]]["requested"]):
            raise ValueError("Attempt identity or order changed")
        prior = row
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
            for row in batch["attempts"]:
                assessment(root / row["id"], row, batch["plan"]["config"])
            grade(root, batch, regrade=True)
    rows = [assessment(root / row["id"], row, batch["plan"]["config"]) for row in batch["attempts"]]
    for row in rows:
        reviews = [row["release"].get("assessment")]
        reviews.extend(f.get("assessment") for f in row["grade"]["findings"].values())
        for form in reviews:
            if form and form["independent"]:
                path = root / row["id"] / f"assessment-{digest(form)}.json"
                if not path.exists():
                    atomic(path, encode(form))
    return {**report(batch["plan"], rows), "mode": batch["mode"], "run": batch["run"]}


def collected_blocks(*directories):
    """Keep live dispatch and regrading out of the entire comparison read."""
    with ExitStack() as locks:
        for directory in directories:
            locks.enter_context(_lock(private_root(directory), read_only=True))
        return [collect(directory) for directory in directories]
