#!/usr/bin/env python3
"""Compatibility entry point for the research run command."""

import sys

from interfaces.run import main


if __name__ == "__main__":
    sys.exit(main())
