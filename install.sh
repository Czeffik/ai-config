#!/bin/bash
set -e

entry=${BASH_SOURCE[0]}
[[ "$entry" = */* ]] || entry=./$entry
source "${entry%/*}/install/interfaces.sh"
installer_main install "$@"
