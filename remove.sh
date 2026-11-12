#!/bin/bash
# Remove only links owned by this checkout; preserve directories and user files.
operation=remove
source "$(dirname -- "${BASH_SOURCE[0]}")/install.sh"
