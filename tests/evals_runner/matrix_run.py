"""Bounded decision-case scheduling and live progress. Only the coordinator writes checkpoints."""

from collections import deque
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from datetime import datetime, timedelta
from decimal import Decimal
import subprocess
import time

from decision_inputs import trials
from account_usage import cost_usd
from fact_checks import parse_answer
import matrix_checkpoint as checkpoint
from participant import invoke, login


def attempt_cost(events, rates):
    """Price a verified single-agent, single-turn trace conservatively at short-context rates."""
    if rates is None or sum(event.get("type") == "turn.completed" for event in events) != 1:
        return None
    if any(event.get("item", {}).get("receiver_thread_ids") for event in events):
        return None
    usage = events[-1].get("usage") or {}
    inputs, cached, outputs = (usage.get(k) for k in ("input_tokens", "cached_input_tokens", "output_tokens"))
    if (any(type(n) is not int or n < 0 for n in (inputs, cached, outputs))
            or not cached <= inputs <= 100_000 or usage.get("cache_write_input_tokens", 0) != 0):
        return None
    counts = {"uncached_input": inputs - cached, "cached_input": cached, "output": outputs}
    return Decimal(cost_usd(counts, rates))


def trace_cost(path, rates):
    return attempt_cost([parse_answer(line) for line in path.read_text().splitlines()], rates)


class Progress:
    def __init__(self, selection, total):
        self.total = total
        self.rates = selection["prices"]["rates"]
        self.completed = 0
        self.errors = 0
        self.unpriced = 0
        self.usd = Decimal(0)
        self.seconds = 0
        self.started = time.monotonic()
        self.reused = 0

    def add(self, directory, model, record):
        cost = trace_cost(directory / "trace.jsonl", self.rates.get(model))
        if cost is None:
            self.unpriced += 1
        else:
            self.usd += cost
        self.completed += 1
        self.seconds += record["seconds"]

    def show(self):
        elapsed = time.monotonic() - self.started
        finished = self.completed - self.reused
        remaining = self.total - self.completed
        eta = str(timedelta(seconds=round(remaining * elapsed / finished))) if finished else "unknown"
        print(f"Progress {self.completed}/{self.total} · {remaining} remaining · errors {self.errors} · "
              f"elapsed {elapsed:.1f}s · ETA {eta} · estimated USD {self.usd:.6f} priced subtotal · "
              f"{self.unpriced} unpriced", flush=True)


def pending_cases(trials, records):
    groups = {}
    for index, ((case, _), record) in enumerate(zip(trials, records, strict=True), 1):
        if record is None:
            groups.setdefault((case.suite, case.name), deque()).append(index)
    return deque(groups.values())


def _capture_attempt(results, index, attempt, directory, case, condition, model, effort, auth):
    record = {**invoke(directory, case, condition, model, effort, auth), "attempt_id": attempt}
    results[index] = record
    return record


def schedule(path, batch, trials, inputs, jobs, auth, progress):
    """Grant one call per active case. Stop granting work on error and drain started calls."""
    waiting = pending_cases(trials, batch["records"])
    active = {}
    captured = {}
    failure = None
    with ThreadPoolExecutor(max_workers=jobs) as pool:
        try:
            while active or (waiting and not failure):
                while waiting and len(active) < jobs and not failure:
                    group = waiting.popleft()
                    index = group.popleft()
                    case, condition = trials[index - 1]
                    directory = path / f"{index:03d}"
                    print(f"{path.name}/{index:03d} {case.suite}/{case.name} · {condition}", flush=True)
                    attempt = checkpoint.grant_attempt(path, batch, directory.name)
                    checkpoint.activate_attempt(path, batch, directory.name)
                    future = pool.submit(_capture_attempt, captured, index, attempt, directory, case, condition,
                                         batch["model"], batch["effort"], auth)
                    active[future] = (index, group, directory)
                finished, _ = wait(active, return_when=FIRST_COMPLETED)
                for future in finished:
                    index, group, directory = active.pop(future)
                    try:
                        record = future.result()
                        checkpoint.retain_receipt(batch, index, record)
                        checkpoint.save(path / "batch.json", batch)
                        if not checkpoint.verify_record(directory, record, trials[index - 1], inputs[index - 1], batch):
                            raise ValueError(f"Client failure or unverified response in {directory}")
                        progress.add(directory, batch["model"], record)
                        if group:
                            waiting.appendleft(group)
                    except (OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError) as error:
                        progress.errors += 1
                        failure = failure or error
                    progress.show()
        except KeyboardInterrupt:
            failure = ValueError("Interrupted. Inspect --plan --resume before continuing.")
            # Keep draining even when the signal arrived between submit and tracking the future.
            while True:
                try:
                    pool.shutdown(wait=True)
                    for index, record in captured.items():
                        checkpoint.retain_receipt(batch, index, record)
                    checkpoint.save(path / "batch.json", batch)
                    break
                except KeyboardInterrupt:
                    continue
    if failure:
        raise failure


def client_version():
    return subprocess.check_output(["codex", "--version"], text=True, timeout=15).strip()


def resume_progress(root, batches, uncertain, progress):
    for cell, batch in enumerate(batches, 1):
        for index, record in enumerate(batch["records"], 1):
            if record and (cell, index) not in uncertain:
                progress.add(root / f"{cell:03d}/{index:03d}", batch["model"], record)
    progress.reused = progress.completed
    print(f"Verified {progress.reused}/{progress.total} · {len(uncertain)} interrupted or failed")
    if uncertain:
        slots = ", ".join(f"{cell:03d}/{index:03d}" for cell, index in uncertain)
        print(f"Inspect {slots}. --retry-incomplete archives these attempts and may duplicate usage.", flush=True)
    progress.errors = len(uncertain) + sum(1 for _ in root.glob("*/interrupted-*"))
    progress.show()


def measure(root, selection, cases, args, resume_revision):
    """Preflight the whole matrix, then continue only verified-compatible work."""
    revision = resume_revision or checkpoint.revision(selection["suite"], selection.get("publication", False))
    batches, uncertain = checkpoint.inspect(root, selection, cases, revision,
                                            None if args.resume else client_version())
    context = selection["context"]
    jobs = list(trials(cases))
    progress = Progress(selection, len(jobs) * len(batches))
    if args.resume:
        resume_progress(root, batches, uncertain, progress)
        if args.plan:
            return
        if uncertain and not args.retry_incomplete:
            raise ValueError("No calls made. Explicit --retry-incomplete required for uncertain attempts.")
        if progress.completed < progress.total and client_version() != context["client"]:
            raise ValueError("Codex client version changed since the saved measurement")
    auth = login() if progress.completed < progress.total else None
    checkpoint.begin_run(root, selection, batches, revision, args.jobs, progress.reused)
    checkpoint.archive(root, batches, uncertain)
    progress.started = time.monotonic()
    for cell, ((tier, model), effort) in enumerate(checkpoint.settings(selection), 1):
        batch = batches[cell - 1]
        if all(batch["records"]):
            continue
        checkpoint.check_active_inputs(selection, revision)
        if client_version() != context["client"]:
            raise ValueError("Client changed during the comparison")
        print(f"{cell:03d} · {tier} · {model} · {effort}", flush=True)
        path = checkpoint.begin_cell(root, selection, cell, batch)
        schedule(path, batch, jobs, context["inputs"], args.jobs, auth, progress)
    checkpoint.check_active_inputs(selection, revision)
    selection["interrupted"] = sum(1 for _ in root.glob("*/interrupted-*"))
    selection["elapsed"] = (datetime.fromisoformat(checkpoint.utc_now()) -
                            datetime.fromisoformat(context["started"])).total_seconds()
    print(f"Wall time {selection['elapsed']:.1f}s including pauses · participant time {progress.seconds:.2f}s")
