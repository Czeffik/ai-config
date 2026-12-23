"""Delivery project decisions and configuration."""

SUPPORT = ("AGENTS.md", "rules", "config", "skills", ".agents")
SKILL = "implement-change"
TEAM_TIERS = {
    "A": {"coordinator": "frontier"},
    "B": {"coordinator": "frontier"},
    "C": {"coordinator": "frontier", "implementer": "lightweight", "reviewer": "standard"},
    "D": {"coordinator": "frontier", "implementer": "lightweight", "reviewer": "advanced"},
}



def prompt(team, effort):
    request = (
        "Implement the agreed release in TASK.md. Use only this disposable project's files and "
        "local tools. Do not fetch dependencies or contact external services. Leave TASK.md and "
        "any supplied evaluation configuration intact. Make local commits as requested. "
        "Report the final revision, verification, any corrections and remaining limitations."
    )
    if "implementer" not in team:
        return request + " Work alone. A separate assessor will inspect the final submission. Report any unmet review."
    return (
        "$implement-change\n\n" + request +
        f" Coordinate on {team['coordinator']}. Launch fresh implementers on {team['implementer']} and "
        f"an independent reviewer on {team['reviewer']}, all at {effort} effort. Use task names "
        "implementer and reviewer with optional numeric suffixes such as implementer_2. "
        "Give each a fresh context with fork_turns set to none and pass the requested model and effort "
        "explicitly at launch. Use the assignment reference for workers and shared review rules "
        "for the reviewer. Do not substitute unavailable models."
    )
