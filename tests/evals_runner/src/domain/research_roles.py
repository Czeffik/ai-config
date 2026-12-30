"""Resolve research diagnostic assignments from supplied settings."""

import domain.model_selection as selection


REVIEW_CASES = frozenset({"routing", "cost", "research", "coverage"})
EDITION_SCOPE = "Short research briefs using supplied Finnish and Swedish materials"


def _resolve_team(command):
    team = selection.resolve_team(command)
    if isinstance(team, selection.SelectionRejected):
        raise ValueError(team.message)
    return team


def coordinator_assignment(meta, config):
    explicit = selection.RoleOverride("coordinator", model=meta["requested_model"],
                                      effort=meta["requested_effort"] or "default")
    team = _resolve_team(selection.TeamSelection(config, meta["provider"], client=meta["client_kind"],
                                                roles=("coordinator",), overrides=(explicit,)))
    return team.configured[0]


def child_assignments(meta, config, coordinator):
    case = meta["case"]
    if case not in REVIEW_CASES and case != "topics":
        return {}
    roles = ("researcher", "source_reviewer") if case in REVIEW_CASES else ("researcher",)
    effort = meta.get("requested_child_effort")
    provider = meta.get("provider")
    client = meta.get("client_kind")
    if case == "cost":
        if not coordinator:
            return {}
        overrides = tuple(selection.RoleOverride(role, model=coordinator, effort=effort or "default") for role in roles)
        team = _resolve_team(selection.TeamSelection(config, provider, client=client, roles=roles, overrides=overrides))
        return {member.role: member for member in team.configured}

    recommendation = meta.get("recommendation") if case == "routing" else None
    scope_matches = recommendation == "present"
    if case in {"research", "coverage"}:
        settings = config.get("skills", {}).get("research-topic", {})
        candidate = settings.get("recommendations", {}).get(provider, {})
        scope_matches = candidate.get("scope") == EDITION_SCOPE
    if recommendation:
        mode = "recommended" if recommendation == "present" else "configured"
        config = {**config, "defaults": {**config.get("defaults", {}), "selection": mode}}
    overrides = (selection.RoleOverride("coordinator", tier="session", effort="default"),
                 *(selection.RoleOverride(role, effort=effort) for role in roles))
    team = _resolve_team(selection.TeamSelection(config, provider, "research-topic", client=client, roles=roles,
                                                overrides=overrides, scope_matches=scope_matches,
                                                session_model=coordinator))
    return {member.role: member for member in team.selected or ()}
