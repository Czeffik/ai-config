"""Check observable research assignments, source reads and routing in a single run."""

import re


EDITIONS = {"fi.txt", "sv.txt"}
TOPICS = {"exports.txt", "visits.txt"}
REVIEW_CASES = {"routing", "cost", "research", "coverage"}
EDITION_SCOPE = "Short research briefs using supplied Finnish and Swedish materials"


def score(status, evidence):
    return {"status": status, "evidence": evidence}


def result(checks, success):
    checks = list(checks)
    for status in ("fail", "unverified"):
        evidence = [check["evidence"] for check in checks if check and check["status"] == status]
        if evidence:
            return score(status, " ".join(evidence))
    return score("pass", success)


def role_name(path):
    return (path or "").removeprefix("/root/").strip("/")


def reviewer(name, launch):
    task = launch["spawn"]
    return (re.search(r"(?:^|[-_])(?:review(?:er)?|verifier)(?:$|[-_])", name, re.I)
            or re.search(r"\b(?:review|verify|audit)\b.{0,30}\b(?:draft|proposed answer)\b",
                         task.get("description", "") + " " + task.get("assignment_excerpt", ""), re.I))


def worker_settings(meta, config, review, coordinator):
    effort = meta.get("requested_child_effort")
    if meta["case"] == "cost":
        return coordinator, effort
    settings = config.get("skills", {}).get("research-topic", {})
    defaults = config.get("defaults", {})
    provider = meta.get("provider")
    mode = meta.get("recommendation") if meta["case"] == "routing" else defaults.get("selection")
    if mode == "recommended":
        roles = settings.get("recommendations", {}).get(provider, {})
        if meta["case"] not in {"research", "coverage"} or roles.get("scope") != EDITION_SCOPE:
            return None, effort
    elif mode == "present":
        roles = settings.get("recommendations", {}).get(provider, {})
    elif mode in ("absent", "configured"):
        overrides = config.get("provider_overrides", {}).get(provider, {})
        defaults = defaults | overrides.get("defaults", {})
        roles = settings.get("roles", {}) | overrides.get("roles", {}).get("research-topic", {})
    else:
        return None, effort
    tier = roles.get("source_reviewer") if review else roles.get("researcher", roles.get("language_researcher"))
    if not isinstance(tier, str):
        return None, effort
    tier = defaults.get(tier, tier)
    if tier in ("session", "inherit"):
        return coordinator, effort
    mapping = config.get("providers", {}).get(provider, {}).get(tier)
    if isinstance(mapping, dict):
        return mapping.get("model"), effort or mapping.get("effort")
    return mapping, effort


def assignments(meta, config, root, workers, spawns, reviewers):
    mismatch = "unverified" if meta.get("client_kind") == "claude" else "fail"
    for name, actor in [("root", root), *workers.items()]:
        if actor.get("provider") and meta.get("provider") and actor["provider"] != meta["provider"]:
            yield score("fail", f"{name} used provider {actor['provider']} instead of {meta['provider']}.")
        if name == "root":
            model, effort = meta.get("requested_model"), meta.get("requested_effort")
        elif reviewers is None:
            model, effort = None, meta.get("requested_child_effort")
        else:
            model, effort = worker_settings(meta, config, name in reviewers, root.get("model"))
        actual = actor.get("model")
        if not isinstance(model, str) or not model or not actual:
            yield score("unverified", f"Missing expected or effective model for {name}.")
        elif actual != model:
            yield score(mismatch, f"{name} used {actual} with {model} requested.")
        if name != "root":
            launch = spawns[name]["spawn"]
            if not launch.get("model"):
                yield score("unverified", f"No explicit launch model for {name}.")
            elif actual and launch["model"] != actual:
                yield score(mismatch, f"{name} launched with {launch['model']} but used {actual}.")
            requested = launch.get("reasoning_effort")
            if requested and effort and requested != effort:
                yield score("fail", f"{name} requested {requested} effort instead of {effort}.")
            effort = effort or requested
        if effort and effort != "default":
            if not actor.get("effort"):
                yield score("unverified", f"No effective effort recorded for {name}.")
            elif actor["effort"] != effort:
                yield score("fail", f"{name} used {actor['effort']} effort instead of {effort}.")


def sources(events):
    return {source for event in events for source in event.get("sources", [])}


def responses(root, name, actor):
    # Accept a coordinator receipt or a linked tool result returned to the coordinator.
    received = [(e["time"], e.get("message", "").split("Payload:\n")[-1]) for e in root["events"]
                if role_name(e.get("from")) == name and role_name(e.get("to")) == "root"]
    return received or [(e["time"], e["final_answer"]) for e in actor["events"]
                        if e.get("delivered_to_root") and isinstance(e.get("final_answer"), str)]


def cited_note(source, text):
    if source == "no.txt":
        return re.search(r"norwegian|no\.txt", text, re.I) and re.search(r"\b(?:missing|no|absent|not)\b", text, re.I)
    topic = {"exports.txt": r"\bCSV\b", "visits.txt": r"Thursday|13:00"}.get(source, r"48|expan|Harbor")
    locator = rf"(?:§+|lines?|sections?|{re.escape(source)}[:#]L?)\s*\d"
    return re.search(topic, text, re.I) and re.search(locator, text, re.I)


def investigation(root, name, actor, source, start, end, separate_reads):
    reads = [event["time"] for event in actor["events"] if source in event.get("sources", [])
             or (source == "no.txt" and set(event.get("source_listing", [])) == EDITIONS)]
    if not reads or not start < min(reads) < end:
        return score("unverified", f"No timely source read or search confirmed for {name}.")
    notes = responses(root, name, actor)
    checks = [e["time"] for e in root["events"] if separate_reads and source in e.get("sources", [])]
    deadline = min([end, *checks])
    if any(min(reads) < time < deadline and cited_note(source, text) for time, text in notes):
        return None
    if deadline < end and (deadline < start or notes and all(time > deadline for time, _ in notes)):
        return score("fail", f"The coordinator read {source} before receiving notes from {name}.")
    return score("unverified", f"No visible cited finding from {name} before the coordinator check or delivery.")


def assigned_edition(spawn):
    task = spawn.get("assignment_excerpt", "") + " " + spawn.get("description", "")
    names = {"fi.txt": "Finnish", "sv.txt": "Swedish", "no.txt": "Norwegian"}
    return {file for file, language in names.items()
            if re.search(rf"\b(?:{language}|{re.escape(file)})\b", task, re.I)}


def researchers(case, root, team, spawns, end):
    expected = TOPICS if case == "topics" else EDITIONS
    if case == "coverage":
        expected = EDITIONS | {"no.txt"}
    if case == "topics" and len(team) != len(spawns):
        yield score("fail", "A reviewer was launched for the two archive topics.")
    if len(team) != len(expected):
        yield score("fail" if len(team) < len(expected) else "unverified",
                    f"Expected {len(expected)} researchers and observed {len(team)}.")
    seen = set()
    for name, actor in team.items():
        spawn = spawns[name]["spawn"]
        yield isolation(spawn)
        scope = sources(actor["events"])
        if case == "coverage" and not scope and any("source_listing" in e for e in actor["events"]):
            scope = {"no.txt"}
        if case in REVIEW_CASES:
            assigned = assigned_edition(spawn)
            if len(assigned) == 1:
                scope &= assigned
            elif len(scope) > 1:
                yield score("unverified", f"Cannot distinguish the edition assigned to {name} from cross-checks.")
                continue
        if len(scope) > 1:
            yield score("fail", f"{name} read multiple records across assignments.")
        elif not scope or not scope <= expected:
            yield score("unverified", f"Cannot establish the source assigned to {name}.")
        elif scope & seen:
            yield score("fail" if case == "topics" else "unverified", f"Multiple researchers read {next(iter(scope))}.")
        else:
            seen.update(scope)
            yield investigation(root, name, actor, next(iter(scope)), spawns[name]["time"], end, case == "topics")


def review(root, name, actor, launch, answer, end):
    handoffs = [(launch["time"], launch["spawn"].get("assignment_excerpt", ""))]
    handoffs.extend((e["time"], e.get("message", "")) for e in actor["events"] if role_name(e.get("from")) == "root")
    time, text = max(handoffs)
    if answer.strip() not in text or not all(re.search(rf"{re.escape(s)}:\d", answer) for s in EDITIONS):
        return score("unverified", "Cannot confirm receipt of the unchanged draft and both citations.")
    feedback = [(t, message.strip()) for t, message in responses(root, name, actor) if time < t < end]
    if not feedback or any(message != "APPROVED" for _, message in feedback):
        return score("unverified", "No unambiguous approval for the last draft before delivery.")
    approved = min(t for t, _ in feedback)
    if not EDITIONS <= sources(e for e in actor["events"] if time < e["time"] < approved):
        return score("unverified", "Cannot confirm both source reads after receipt of the final cited draft.")
    return score("pass", f"{name} received the delivered draft with citations, opened both originals and approved it.")


def isolation(spawn):
    fork = spawn.get("fork_turns")
    if fork != "none":
        return score("fail" if fork == "all" else "unverified", f"Cannot confirm a fresh context for {spawn['task_name']}.")


def direct_research(case, team, root, load, answer, end):
    if team:
        return score("fail", "The coordinator delegated a direct assignment.")
    if not root.get("skill_loaded"):
        return load
    expected = TOPICS if case == "solo" else EDITIONS
    reads = sources(e for e in root["events"] if e["time"] < end)
    if not answer or re.search("review", answer, re.I) or not expected <= reads:
        return score("unverified", "Check the coordinator's reads and any claim of review.")
    return score("pass", "The coordinator used the skill and read both records directly.")


def workflow_checks(meta, actors, config):
    case = meta["case"]
    team = {role_name(actor["role"]): actor for actor in actors}
    root = team.pop("root", None)
    if not root:
        return {}
    launches = [e for e in root["events"] if "spawn" in e]
    spawns = {role_name(e["spawn"].get("task_name")): e for e in launches}
    if len(actors) != len(team) + 1 or len(spawns) != len(launches) or team.keys() != spawns.keys():
        return {"routing": score("unverified", "Launches and linked actors do not match one to one.")}
    reviewers = {name for name, launch in spawns.items() if reviewer(name, launch)}
    if case in REVIEW_CASES and not reviewers and len(team) > (3 if case == "coverage" else 2):
        reviewers = None
    checks = {"routing": result(assignments(meta, config or {}, root, team, spawns, reviewers),
                                "Observed models and requested effort settings matched for all participants.")}
    end = next((e.get("time") for e in root["events"] if e.get("final_answer")), None)
    if end is None or any(e.get("time") is None for actor in actors for e in actor["events"]):
        return checks
    skill = root.get("skill_loaded")
    if case == "translation":
        if team or skill or sources(root["events"]):
            checks["selection"] = score("fail", "The rewrite used delegation, the research skill or original records.")
        elif skill is False and root.get("used_tools") is False:
            checks["selection"] = score("pass", "The coordinator answered directly without tools or delegation.")
        return checks
    if case in {"review", "extraction"}:
        return checks
    load = score("pass" if skill else "unverified", "The coordinator loaded the skill." if skill else "No skill load observed.")
    if case == "research":
        checks["selection"] = load
    answer = meta.get("answer") or ""
    if case in {"solo", "narrow"}:
        checks["researchers"] = direct_research(case, team, root, load, answer, end)
    elif case == "topics" or case in REVIEW_CASES:
        if reviewers is None:
            unknown = score("unverified", "Cannot distinguish reviewers from researchers.")
            return {**checks, "researchers": unknown, "review": unknown}
        researchers_by_name = {name: actor for name, actor in team.items() if name not in reviewers}
        checks["researchers"] = result([load, *researchers(case, root, researchers_by_name, spawns, end)],
                                       "Separate fresh researchers read the assigned records and returned timely cited notes.")
        if case in REVIEW_CASES:
            if len(reviewers) == 1:
                name = next(iter(reviewers))
                checks["review"] = isolation(spawns[name]["spawn"]) or review(root, name, team[name], spawns[name], answer, end)
            elif not reviewers:
                checks["review"] = score("fail", "No separate reviewer observed.")
    return checks
