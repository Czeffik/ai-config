"""Validate supplied participant evidence before grading."""


def verified_submission(events, observed, model, effort, answer_exists):
    return bool(events and all(isinstance(event, dict) for event in events)
                and events[0].get("type") == "thread.started" and events[-1].get("type") == "turn.completed"
                and answer_exists and observed.get("model") == model and observed.get("effort")
                and (effort is None or observed["effort"] == effort)
                and observed.get("thread_id") and observed["thread_id"] == events[0].get("thread_id"))


def submission_tokens(completion):
    usage = completion.get("usage") or {}
    counts = [usage.get(key) for key in ("input_tokens", "output_tokens")]
    return sum(counts) if all(type(count) is int and count >= 0 for count in counts) else None
