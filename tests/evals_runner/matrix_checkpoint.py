"""Verify and checkpoint decision matrices without starting a participant."""

from contextlib import contextmanager
from datetime import datetime, timezone
import fcntl
from itertools import product
import json
from pathlib import Path
import re
from stat import S_IXUSR
import subprocess
from tempfile import NamedTemporaryFile, TemporaryDirectory
from uuid import uuid4

import evaluate
from artifacts import MEASURED_PATHS, REPO, file_digest
from fact_checks import parse_answer
from participant import prepare, submission


def effort_map(selection):
    return selection.get("effort_map", {effort: effort for effort in selection["efforts"]})


def settings(selection):
    mapped = effort_map(selection)
    return product(selection["models"].items(), (mapped[effort] for effort in selection["efforts"]))


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def atomic_write(path, text):
    with NamedTemporaryFile("w", dir=path.parent, delete=False) as stream:
        stream.write(text)
    Path(stream.name).replace(path)


def save(path, data):
    snapshot = {**data, "checkpoint_sha256": evaluate.digest(data)}
    atomic_write(path, json.dumps(snapshot, indent=2) + "\n")


def load(path, *, legacy=False):
    data = parse_answer(path.read_text())
    checksum = data.pop("checkpoint_sha256", None)
    if (checksum is not None or not legacy or data.get("version") == 2) and evaluate.digest(data) != checksum:
        raise ValueError(f"Saved measurement changed in {path}")
    return data


@contextmanager
def writer(root):
    with (root / ".matrix.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise ValueError("Another process is writing this matrix") from error
        yield


def fingerprints(trials):
    # Verify the exact participant workspace independently of the checkout.
    with TemporaryDirectory() as name:
        return [prepare(Path(name) / str(index), case, condition)
                for index, (case, condition) in enumerate(trials)]


def preview_inputs():
    """Fingerprint measured files in a preview, including drafts absent from HEAD."""
    files = subprocess.check_output(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", *MEASURED_PATHS],
        cwd=REPO, text=True, errors="surrogateescape")
    entries = []
    for name in sorted(set(files.split("\0")) - {""}):
        path = REPO / name
        if path.is_symlink():
            entries.append([name, "link", str(path.readlink())])
        elif path.is_file():
            entries.append([name, "file", bool(path.stat().st_mode & S_IXUSR), file_digest(path)])
    return evaluate.digest(entries)


def recovery(context):
    original = context.get("source_revision", context.get("revision", ""))
    suffix = f" {original}" if re.fullmatch(r"[a-f0-9]{40}|[a-f0-9]{64}", original) else ""
    message = f"Use the original revision{suffix} to resume."
    if context.get("revision") == "local preview":
        message += " Restore any original draft inputs for the preview."
    return message


def check_revision(original, current):
    if not re.fullmatch(r"[a-f0-9]{40}|[a-f0-9]{64}", original):
        raise ValueError("Invalid measured revision")
    if original == current:
        return
    result = subprocess.run(["git", "diff", "--quiet", "--no-ext-diff", original, current, "--", *MEASURED_PATHS],
                            cwd=REPO, capture_output=True)
    if result.returncode:
        reason = "Measured inputs changed" if result.returncode == 1 else "Could not verify measured inputs"
        raise ValueError(f"{reason} since this matrix started. {recovery({'revision': original})}")


def revision(suite, publication=False):
    return "local preview" if suite and not publication else evaluate.measured_revision()


def check_preview(context):
    if context.get("measured_sha256") != preview_inputs():
        raise ValueError(f"Measured inputs changed since this matrix started. {recovery(context)}")


def resume_context(root, selection):
    if selection["version"] == 1:
        return load(root / "001/batch.json", legacy=True)
    return selection["context"]


def resume_revision(root, selection):
    context = resume_context(root, selection)
    try:
        current = revision(selection["suite"], selection.get("publication", False))
    except ValueError as error:
        raise ValueError(f"{error}\n{recovery(context)}") from error
    if selection["suite"] and not selection.get("publication"):
        if selection["version"] == 1:
            raise ValueError(f"Legacy previews lack a snapshot of measured inputs. {recovery(context)}")
        check_preview(context)
    else:
        check_revision(context["revision"], current)
    return current


def check_active_inputs(selection, expected_revision):
    if selection["suite"] and not selection.get("publication"):
        check_preview(selection["context"])
    elif evaluate.measured_revision() != expected_revision:
        raise ValueError(f"Revision changed during the comparison. {recovery(selection['context'])}")


def cell_header(selection, cases, model, effort):
    context = selection["context"]
    return {"revision": context["revision"], "client": context["client"], "model": model,
            "effort": effort, "suite": selection["suite"],
            "protocol": evaluate.protocol(cases, model, effort, context["client"])}


def verify_record(directory, record, trial, expected, batch):
    case, condition = trial
    if (record["suite"], record["case"], record["condition"]) != (case.suite, case.name, condition):
        raise ValueError(f"Inconsistent attempt order or conditions in {directory}")
    if record["input_sha256"] != expected:
        raise ValueError(f"Participant inputs differ in {directory}")
    return submission(directory, record, case, batch["model"], batch["effort"])[0] == "completed"


def validate_context(root, selection, cases, revision, new_client):
    inputs = fingerprints(evaluate.trials(cases))
    catalog = evaluate.protocol(cases, "", "", "")
    if new_client is not None:
        selection["context"] = {"revision": revision, "client": new_client, "inputs": inputs,
                                "started": utc_now(), "catalog": catalog}
        if selection["suite"] and not selection.get("publication"):
            source = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=REPO, text=True).strip()
            selection["context"].update(source_revision=source, measured_sha256=preview_inputs())
    elif selection["version"] == 1:
        context = resume_context(root, selection)
        selection["context"] = {"revision": context["revision"], "client": context["client"],
                                "inputs": inputs, "started": context["utc"], "catalog": catalog}
    context = selection["context"]
    if context["inputs"] != inputs:
        raise ValueError(f"Participant inputs changed since this matrix started. {recovery(context)}")
    if context["catalog"] != catalog:
        raise ValueError(f"Case checks changed since this matrix started. {recovery(context)}")


def last_numbered_directory(path):
    return max((int(p.name) for p in path.glob("[0-9][0-9][0-9]") if p.is_dir()), default=0)


def _archive_receipt(directory):
    receipt = directory / "interrupted.json"
    return file_digest(receipt) if receipt.is_file() else None


def _archive_slot(name):
    match = re.fullmatch(r"interrupted-([0-9]{3})-[a-f0-9]{32}", name)
    if not match:
        raise ValueError("Invalid retry archive identifier")
    return match[1]


def verify_archives(path, batch, *, allow_pending=False):
    """Match the exact set of archived attempts to the cell's checked inventory."""
    expected = dict(batch.get("archives", {}))
    for name in expected:
        _archive_slot(name)
    pending = batch.get("pending_archive")
    if pending and not allow_pending:
        raise ValueError(f"Unfinished retry archive in {path}. Resume the matrix before publication.")
    if pending:
        name, digest = pending["name"], pending["receipt"]
        if _archive_slot(name) != pending["slot"] or name in expected:
            raise ValueError(f"Invalid pending retry archive in {path}")
        if (path / name).is_dir():
            expected[name] = digest
        else:
            source = path / pending["slot"]
            if not source.is_dir() or _archive_receipt(source) != digest:
                raise ValueError(f"Missing pending retry archive in {path}")
    actual = {}
    for directory in path.glob("interrupted-*"):
        if not directory.is_dir() or directory.is_symlink():
            raise ValueError(f"Invalid retry archive in {path}")
        actual[directory.name] = _archive_receipt(directory)
    if actual != expected:
        raise ValueError(f"Retry archive inventory changed in {path}")


def verify_started_slots(path, batch, count, *, legacy=False):
    """Distinguish a reservation from a call permitted to launch."""
    started = batch.get("active_slots", {})
    reserved = batch.get("reserved_slots", {})
    valid_slots = {f"{index:03d}" for index in range(1, count + 1)}
    records = batch["records"]
    for slots in (started, reserved):
        if (not isinstance(slots, dict) or not slots.keys() <= valid_slots
                or any(not re.fullmatch(r"[a-f0-9]{32}", value) for value in slots.values())):
            raise ValueError(f"Invalid active attempt inventory in {path}")
    if started.keys() & reserved.keys():
        raise ValueError(f"Overlapping attempt reservations and launches in {path}")
    for slot in started:
        directory = path / slot
        if not directory.is_dir():
            raise ValueError(f"Missing evidence directory for started attempt in {directory}. Restore it before continuing.")
    for slot in reserved:
        directory = path / slot
        index = int(slot) - 1
        if (index < len(records) and records[index] is not None
                or directory.exists() and (not directory.is_dir() or directory.is_symlink() or any(directory.iterdir()))):
            raise ValueError(f"Unexpected evidence for reserved attempt in {directory}")
    if legacy:
        return
    pending = batch.get("pending_archive", {})
    for directory in path.glob("[0-9][0-9][0-9]"):
        slot = directory.name
        index = int(slot) - 1
        if (slot not in valid_slots or not directory.is_dir() or directory.is_symlink()
                or slot not in started and slot not in reserved and pending.get("slot") != slot
                and (index >= len(records) or records[index] is None)):
            raise ValueError(f"Unbound attempt directory in {directory}")


def grant_attempt(path, batch, slot):
    """Reserve a slot before creating its directory or permitting dispatch."""
    if slot in batch.get("active_slots", {}):
        raise ValueError(f"Started attempt must be recovered before retrying {path / slot}")
    reservations = batch.setdefault("reserved_slots", {})
    if slot not in reservations:
        reservations[slot] = uuid4().hex
        save(path / "batch.json", batch)
    return reservations[slot]


def activate_attempt(path, batch, slot):
    # A durable launch marker always follows directory creation.
    (path / slot).mkdir(mode=0o700, exist_ok=True)
    reservations = batch["reserved_slots"].copy()
    attempt = reservations.pop(slot)
    batch.update(reserved_slots=reservations, active_slots={**batch.get("active_slots", {}), slot: attempt})
    save(path / "batch.json", batch)


def retain_receipt(batch, index, record):
    batch["records"][index - 1] = record
    batch["active_slots"].pop(f"{index:03d}", None)


def check_legacy_prefix(path, records, last_cell):
    # The serial v1 runner could leave only its very last attempt without a receipt.
    prefix = next((i for i, record in enumerate(records) if record is None), len(records))
    if (any(record is not None for record in records[prefix:])
            or (int(path.name) < last_cell and prefix != len(records))
            or last_numbered_directory(path) > min(prefix + 1, len(records))):
        raise ValueError(f"Missing legacy checkpoint or attempt in {path}")


def inspect(root, selection, cases, revision, new_client=None):
    """Validate every existing cell before granting even the first new call."""
    if "batch_sha256" in selection or (root / "summary.md").exists():
        raise ValueError("Matrix already finished. Use --collect for offline replay.")
    validate_context(root, selection, cases, revision, new_client)
    legacy = selection["version"] == 1
    last_cell = last_numbered_directory(root)
    if last_cell > len(selection["models"]) * len(selection["efforts"]):
        raise ValueError("Unexpected cells outside the recorded grid")
    inputs = selection["context"]["inputs"]
    trials = list(evaluate.trials(cases))
    batches = []
    uncertain = []
    for cell, ((_, model), effort) in enumerate(settings(selection), 1):
        path = root / f"{cell:03d}"
        header = cell_header(selection, cases, model, effort)
        if (path / "batch.json").exists():
            batch = load(path / "batch.json", legacy=legacy)
            if any(batch[key] != value for key, value in header.items()):
                raise ValueError(f"Settings or protocol changed in {path}")
        elif not legacy and (cell <= selection.get("started_cells", 0) or (path.exists() and any(path.iterdir()))):
            raise ValueError(f"Missing checkpoint in {path}")
        else:
            batch = {**header, "records": []}
        verify_archives(path, batch, allow_pending=True)
        records = batch["records"]
        if not isinstance(records, list) or len(records) > len(trials):
            raise ValueError(f"Invalid record count in {path}")
        verify_started_slots(path, batch, len(trials), legacy=legacy)
        records.extend([None] * (len(trials) - len(records)))
        if legacy:
            check_legacy_prefix(path, records, last_cell)
        for index, record in enumerate(records, 1):
            directory = path / f"{index:03d}"
            if record is None:
                if f"{index:03d}" in batch.get("reserved_slots", {}) or not directory.exists():
                    continue
            elif verify_record(directory, record, trials[index - 1], inputs[index - 1], batch):
                continue
            if legacy and (cell < last_cell or any(records[index:])):
                raise ValueError(f"Unverified attempt before later legacy work in {directory}")
            uncertain.append((cell, index))
        batches.append(batch)
    return batches, uncertain


def begin_run(root, selection, batches, revision, jobs, reused):
    if selection["version"] == 1:
        # A v1 batch has no grid receipts until the last cell finishes.
        original = root / "matrix.v1.json"
        if not original.exists():
            atomic_write(original, (root / "matrix.json").read_text())
        for cell, batch in enumerate(batches, 1):
            path = root / f"{cell:03d}"
            if path.exists():
                save(path / "batch.json", batch)
                selection["started_cells"] = cell
        selection["version"] = 2
    selection.setdefault("runs", []).append({"utc": utc_now(), "revision": revision,
                                             "jobs": jobs, "reused": reused})
    save(root / "matrix.json", selection)


def begin_cell(root, selection, cell, batch):
    path = root / f"{cell:03d}"
    path.mkdir(mode=0o700, exist_ok=True)
    if "id" not in batch:
        batch.update(id=uuid4().hex, utc=utc_now())
    save(path / "batch.json", batch)
    if cell > selection.get("started_cells", 0):
        selection["started_cells"] = cell
        save(root / "matrix.json", selection)
    return path


def _finish_archive(path, batch):
    pending = batch["pending_archive"]
    target = path / pending["name"]
    if not target.is_dir():
        (path / pending["slot"]).rename(target)
    batch.setdefault("archives", {})[pending["name"]] = pending["receipt"]
    del batch["pending_archive"]
    save(path / "batch.json", batch)


def archive(root, batches, uncertain):
    """Keep ambiguous evidence before an explicitly requested replacement call."""
    for cell, batch in enumerate(batches, 1):
        if batch.get("pending_archive"):
            _finish_archive(root / f"{cell:03d}", batch)
    for cell, index in uncertain:
        path = root / f"{cell:03d}"
        directory = path / f"{index:03d}"
        if not directory.exists():
            continue  # An earlier archive was just completed.
        batch = batches[cell - 1]
        record = batch["records"][index - 1]
        if record is not None:
            save(directory / "interrupted.json", record)
        batch["records"][index - 1] = None
        attempt = batch.get("active_slots", {}).pop(directory.name, None) or uuid4().hex
        batch["pending_archive"] = {"name": f"interrupted-{index:03d}-{attempt}",
                                    "slot": directory.name, "receipt": _archive_receipt(directory)}
        save(path / "batch.json", batch)
        _finish_archive(path, batch)
