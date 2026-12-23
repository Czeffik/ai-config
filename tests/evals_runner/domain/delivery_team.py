"""Decide whether observed delivery-team routing meets the requested settings."""

import re


CHILD = re.compile(r"(implementer|reviewer)(?:[-_]?[1-9][0-9]*)?")
def _name(path):
    return (path or "").removeprefix("/root/")


def _routing(threads, root, team, effort, launches, loaded, failures, missing):
    observed = set()
    for thread in threads:
        if thread.thread_id == root:
            name = role = "coordinator"
        else:
            name = _name(thread.role)
            if not name:
                missing.append("Child path unavailable")
                continue
            match = CHILD.fullmatch(name)
            if not match or match[1] not in team:
                failures.append(f"Unexpected child {name}")
                continue
            role = match[1]
            if len(launches.get(name, ())) != 1:
                missing.append(f"Cannot match {name} to a single coordinator assignment")
            else:
                launch = launches[name][0]
                if not launch.get("fork_turns"):
                    missing.append(f"Fresh context unverified for {name}")
                elif launch["fork_turns"] != "none":
                    failures.append(f"{name} inherited the coordinator context")
                if launch.get("model") and launch["model"] != team[role]:
                    failures.append(f"Unexpected launch model for {name}")
                if launch.get("reasoning_effort") and launch["reasoning_effort"] != effort:
                    failures.append(f"Unexpected launch effort for {name}")
        observed.add(role)
        for setting, actual, expected in (("provider", thread.provider, "openai"),
                                          ("model", thread.model, team[role]), ("effort", thread.effort, effort)):
            if not actual:
                missing.append(f"Missing effective {setting} for {name}")
            elif actual != expected:
                failures.append(f"{name} used {setting} {actual} instead of {expected}")

    children = [_name(t.role) for t in threads if t.thread_id != root]
    if len(children) != len(set(children)) or set(launches) - set(children):
        missing.append("Cannot match coordinator assignments to distinct linked sessions")
    absent = [f"No verified {role} session" for role in sorted(set(team) - observed)]
    if missing:
        missing.extend(absent)
    else:
        failures.extend(absent)
    if len(team) > 1 and not loaded:
        missing.append("No confirmed coordinator read of implement-change")
    status = "fail" if failures else "unverified" if missing else "pass"
    return status, failures + missing
