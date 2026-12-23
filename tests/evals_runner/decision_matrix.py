"""Run the decision matrix using its original command path."""

from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent / "src"))

from interfaces.decision_matrix import main


if __name__ == "__main__":
    sys.exit(main())
