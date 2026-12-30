"""Compare implementation teams. Planning and collection never run a participant or Docker."""

import argparse
from pathlib import Path

from domain.decision_publication import EFFORTS
from domain.price_card import price_card
import infrastructure.java_delivery as java_delivery
from infrastructure.delivery_project import TEAM_TIERS
from interfaces.delivery_report import collect
from infrastructure.delivery import check_image, measure, read_price_card, save_summary
from infrastructure.delivery_publication import delivery_observations
from infrastructure.model_settings import configured_grid
from infrastructure.report_store import publish
from interfaces.report_pages import pages


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--plan", action="store_true", help="Preview variants without launching anything")
    mode.add_argument("--check-image", action="store_true", help="Run only trusted fixtures in local Docker")
    mode.add_argument("--live", action="store_true", help="Start paid participants on a disposable host")
    mode.add_argument("--collect", metavar="BATCH", type=Path, help="Check evidence and assessments offline")
    parser.add_argument("--effort", choices=EFFORTS, action="append", help="Repeat to compare efforts, default medium")
    parser.add_argument("--project", choices=("shuttle", "java"), help="Default shuttle, or Java wallet with ArchUnit")
    parser.add_argument("--variant", choices=list("ABCD"), help="Limit to one team, default all four")
    parser.add_argument("--image", help="Trusted local Docker image for grading")
    parser.add_argument("--rates-file", type=Path, help="Dated OpenAI API-equivalent price card")
    parser.add_argument("--publish", action="store_true", help="Refresh published metrics from verified receipts")
    args = parser.parse_args(argv)
    if args.publish and not (args.live or args.collect):
        parser.error("--publish requires --live or --collect")
    if args.check_image:
        if not args.image or args.effort or args.rates_file or args.variant:
            parser.error("--check-image uses --image and optionally --project")
        if args.project == "java":
            return java_delivery.check_image(args.image)
        return check_image(args.image)
    if args.collect:
        if args.effort or args.image or args.rates_file or args.project or args.variant:
            parser.error("Collection uses the recorded settings")
        report = collect(args.collect)
        if args.publish:
            publish(delivery_observations(args.collect), pages=pages)
        print(report, end="")
        return 0
    project = args.project or "shuttle"
    variants = {args.variant: TEAM_TIERS[args.variant]} if args.variant else TEAM_TIERS
    tiers = [tier for roles in variants.values() for tier in roles.values()]
    models, effort_map = configured_grid(tiers, args.effort or ["medium"])
    teams = {variant: {role: models[tier] for role, tier in roles.items()} for variant, roles in variants.items()}
    card = read_price_card(args.rates_file)
    prices = price_card(card, {model for team in teams.values() for model in team.values()})
    runtime = "JDK 21+ with ArchUnit checks" if project == "java" else "Python 3.12"
    print(f"Project · {project} · {runtime}")
    count = len(teams) * len(effort_map)
    noun = "session" if count == 1 else "sessions"
    extra = " plus delegated work" if any("implementer" in team for team in teams.values()) else ""
    effort_labels = [effort if mapped == effort else f"{effort} ({mapped})"
                     for effort, mapped in effort_map.items()]
    print(f"{count} coordinator {noun}{extra} · {', '.join(effort_labels)}")
    for variant, team in teams.items():
        labels = ["solo", "rules", "rules + skill", "rules + skill"]
        roles = ", ".join(f"{role} {model}" for role, model in team.items())
        print(f"{variant} · {labels['ABCD'.index(variant)]} · {roles}")
    print(f"Grading image · {args.image or 'supply a local runtime image before launch'}")
    print(f"Estimated USD · {prices['basis']}")
    if args.plan:
        return 0
    if not args.image:
        parser.error("--live requires --image with a trusted local runtime")
    root = measure(teams, effort_map, prices, args.image, project, publish_results=args.publish, pages=pages)
    save_summary(root, collect(root))
    print(f"Report awaiting independent review: {root / 'summary.md'}")
    return 0
