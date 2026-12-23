#!/bin/bash
set -e

source "$(dirname -- "${BASH_SOURCE[0]}")/install/interfaces.sh"
installer_main install "$@"
