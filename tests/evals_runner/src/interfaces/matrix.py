"""Display a recorded research evaluation, run selected scenarios live, or grade saved runs locally."""

import argparse
from decimal import DecimalException
from pathlib import Path
import sys

from infrastructure.artifacts import SUITE
from infrastructure.fixtures import CASES, DEFAULT_CONFIG
from infrastructure.model_settings import selection
from infrastructure.research_matrix import execute, presets
from interfaces.research_report import markdown_report
from interfaces.report_pages import pages

PRESETS = presets()


def apply_preset(args, parser):
    if args.model or args.provider or args.scenario:
        parser.error("--preset cannot be combined with --provider, --scenario or --model")
    preset = PRESETS[args.preset]
    for key in ("provider", "scenario", "effort"):
        if not isinstance(preset.get(key), str) or not preset[key].strip():
            parser.error(f"Expected a nonempty {key} in preset {args.preset!r}")
    if preset["scenario"] not in CASES:
        parser.error(f"Unknown scenario in preset {args.preset!r}")
    models = preset.get("models")
    if not isinstance(models, list) or not models or not all(isinstance(m, str) and m.strip() for m in models):
        parser.error(f"Expected a list of model IDs in preset {args.preset!r}")
    args.scenario = [preset["scenario"]]
    args.provider = preset["provider"]
    args.model = models
    args.effort = args.effort or [preset["effort"]]


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--report", type=Path, metavar="DETAILS_JSON",
                      help="Print Markdown from a saved details.json (default: latest snapshot in --results-dir)")
    mode.add_argument("--collect", type=Path, nargs="+", metavar="RAW_RUN",
                      help="Grade saved run directories and archive a new snapshot without executing a model")
    mode.add_argument("--live", action="store_true", help="Launch participant CLI sessions that consume model usage")
    parser.add_argument("--publish", action="store_true", help="Refresh published metrics from verified receipts")
    parser.add_argument("--results-dir", type=Path, default=SUITE / "results",
                        help="Directory for snapshots (default: the suite's results directory)")
    parser.add_argument("--rates-file", type=Path, help="Provider-specific USD token rates for live runs or collection")
    parser.add_argument("--jobs", type=int, choices=range(1, 6),
                        help="Live scenario/model/effort combinations to run concurrently (default: 1)")
    parser.add_argument("--provider", help="Provider key for live runs (default: openai)")
    parser.add_argument("--client", choices=("codex", "claude"), help="CLI adapter (default: selected by provider)")
    parser.add_argument("--models-config", type=Path, help="Model configuration to copy into each live workspace")
    parser.add_argument("--preset", choices=PRESETS,
                        help="Saved live scenario, provider and coordinator list; --effort replaces its default effort")
    parser.add_argument("--scenario", choices=[*CASES, "all"], action="append",
                        help="Live scenario (repeatable, default: routing); all selects every case")
    parser.add_argument("--model", action="append", help="Live starting model ID (repeatable, required without --preset)")
    parser.add_argument("--effort", choices=selection.EFFORTS, action="append",
                        help="Starting-model reasoning effort (repeatable, normally medium; use default to omit the client setting)")
    parser.add_argument("--child-effort", choices=selection.EFFORTS,
                        help="Fix child reasoning effort in scenarios with {child_effort}; use default for provider defaults")
    args = parser.parse_args(argv)
    if args.publish and not (args.live or args.collect):
        parser.error("--publish requires --live or --collect")
    if not args.live and any((args.model, args.effort, args.child_effort, args.jobs, args.provider,
                              args.client, args.models_config, args.scenario, args.preset)):
        parser.error("Model, provider, scenario, preset, effort and job options require --live")
    if args.rates_file and not (args.live or args.collect):
        parser.error("--rates-file requires --live or --collect")
    if args.live:
        if args.preset:
            apply_preset(args, parser)
        if not args.model:
            parser.error("--live requires --preset or at least one --model")
        args.provider = args.provider or "openai"
        args.client = args.client or ("claude" if args.provider == "anthropic" else "codex")
        if args.client == "claude" and args.provider != "anthropic":
            parser.error("Use --provider anthropic for the Claude Code adapter")
        args.jobs = args.jobs or 1
        args.models_config = args.models_config or DEFAULT_CONFIG
        args.scenario = args.scenario or ["routing"]
    return args


def main(argv=None):
    args = parse_args(argv)
    try:
        return execute(args, markdown_report, pages)
    except (AttributeError, DecimalException, KeyError, OSError, TypeError, ValueError) as exc:
        print(f"matrix: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
