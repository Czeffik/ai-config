#!/bin/bash
# Remove this checkout's links and unchanged agent copies. Preserve user files.
operation=remove
source "$(dirname -- "${BASH_SOURCE[0]}")/install.sh"
