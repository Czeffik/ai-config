"""Run one research eval and keep its inputs, response, and client trace."""

import argparse
from pathlib import Path
import sys

from infrastructure.fixtures import CASES
from infrastructure.model_settings import selection
from infrastructure.run import create_run_directory, run_case


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", required=True, help="Start a paid participant session")
    parser.add_argument("case", choices=CASES)
    parser.add_argument("--provider", default="openai", help="Provider key in the model configuration")
    parser.add_argument("--client", choices=("codex", "claude"),
                        help="Defaults to claude for anthropic and codex for other providers")
    parser.add_argument("--model", required=True, help="Exact candidate model ID")
    parser.add_argument("--effort", choices=selection.EFFORTS,
                        help="Starting-model reasoning effort (default leaves the client setting unset)")
    parser.add_argument("--child-effort", choices=selection.EFFORTS,
                        help="Override child effort for prompts with {child_effort} (default: root effort or medium)")
    parser.add_argument("--models-config", type=Path, help="Copy this model configuration into the fixture")
    parser.add_argument("--recommendation", choices=("present", "absent"),
                        help="Vary the isolated skill configuration for the routing case")
    parser.add_argument("--measured-revision", help=argparse.SUPPRESS)
    parser.add_argument("--run-dir", type=Path, help="Create this new directory for the raw evidence")
    args = parser.parse_args()
    if bool(CASES[args.case].get("paired")) != bool(args.recommendation):
        parser.error("Select --recommendation exactly when running a paired scenario")
    if args.child_effort is not None and "{child_effort}" not in CASES[args.case]["prompt"]:
        parser.error("--child-effort requires a scenario that specifies child effort")
    args.client = args.client or ("claude" if args.provider == "anthropic" else "codex")
    if args.client == "claude" and args.provider != "anthropic":
        parser.error("Use --provider anthropic for the Claude Code adapter")
    return parser, args


def main():
    parser, args = parse_args()
    try:
        run = create_run_directory(args.run_dir)
    except OSError as error:
        parser.error(str(error))
    print(f"Results: {run}", flush=True)
    return run_case(args, run)


if __name__ == "__main__":
    sys.exit(main())
