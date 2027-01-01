"""Run one inspected experiment. Only run --live starts Codex sessions."""

import subprocess
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent / "src"))

from interfaces.experiment import main


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print("Evaluation interrupted. Keep the private batch for collection.", file=sys.stderr)
        sys.exit(130)
    except (OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(f"Evaluation stopped: {error}")
