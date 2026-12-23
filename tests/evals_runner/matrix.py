#!/usr/bin/env python3
"""Compatibility entry point for the research matrix command."""

import sys

from interfaces.matrix import main


if __name__ == "__main__":
    sys.exit(main())
