"""Export per-thread USD estimates for completed local Codex CLI benchmark runs."""

from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent / "src"))

from interfaces.account_usage import main


if __name__ == "__main__":
    main()
