"""Compare shared rules and skills. Only --live starts Codex sessions."""

import subprocess
import sys

from interfaces.cli import main


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print("Evaluation interrupted. Keep the private batch for collection.", file=sys.stderr)
        sys.exit(130)
    except (OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(f"Evaluation stopped: {error}")
