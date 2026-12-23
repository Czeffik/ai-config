#!/usr/bin/env python3
"""Compatibility entry point for the research matrix command."""

from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent / "src"))

from interfaces.matrix import main


if __name__ == "__main__":
    sys.exit(main())
