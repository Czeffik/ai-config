"""Read and display configured assignments through the offline runner command."""

import argparse
import json
import os
import sys
from dataclasses import asdict
from pathlib import Path


def preview_role(assignment, provider):
    row = asdict(assignment)
    if assignment.model_state == "model":
        row["model_source"] = f"providers.{provider}.{assignment.tier}"
    else:
        row["model_source"] = {"session": "active session", "inherit": "coordinator"}[assignment.model_state]
    return row


def print_preview(preview):
    print(f"Configured preview for {preview['skill']} ({preview['provider']}, {preview['client']})")
    print(f"Selection mode: {preview['mode']}")
    if preview["status"] == "recommendation_unavailable":
        print("A run checks whether a saved recommendation matches its task.")
    elif preview["status"] == "ask":
        print("The team is chosen during the run.")

    for role in preview["roles"]:
        model = role["model"] or f"{role['model_state']} (unresolved)"
        effort = role["effort"] or "client default"
        if role["effort_source"] != "client default":
            effort = f"{effort} from {role['effort_source']}"
        print(f"\n{role['role']}")
        print(f"  Tier: {role['tier']} from {role['tier_source']}")
        print(f"  Model: {model} from {role['model_source']}")
        print(f"  Effort: {effort}")
    print("\nCheck the run walkthrough for observed assignments.")


def main():
    if sys.version_info < (3, 9):
        sys.exit("ai-runner models requires Python 3.9 or later.")
    from model_selection import DEFAULT_CLIENTS, SelectionRejected, TeamSelection, resolve_team

    parser = argparse.ArgumentParser(prog="ai-runner models", description=__doc__)
    parser.add_argument("skill", help="Skill name from config/models.json")
    parser.add_argument("--provider", choices=DEFAULT_CLIENTS, required=True)
    args = parser.parse_args()
    settings = Path(__file__).resolve().with_name("models.json")
    try:
        config = json.loads(settings.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        parser.error(f"Cannot read {settings}: {error}")
    if not isinstance(config, dict):
        parser.error(f"Expected a JSON object in {settings}")

    client = DEFAULT_CLIENTS[args.provider]
    result = resolve_team(TeamSelection(config, args.provider, skill=args.skill, client=client))
    if isinstance(result, SelectionRejected):
        parser.error(result.message)
    preview = {
        "skill": args.skill,
        "provider": args.provider,
        "client": client,
        "mode": result.mode,
        "status": result.status,
        "roles": [preview_role(assignment, args.provider) for assignment in result.configured],
    }
    if os.environ.get("AI_DELIVERY_FORMAT") == "json":
        print(json.dumps(preview, indent=2))
    else:
        print_preview(preview)


if __name__ == "__main__":
    main()
