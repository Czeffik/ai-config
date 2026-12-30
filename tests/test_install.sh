#!/bin/bash
# Keep each group in its own shell with its own disposable homes and checkout copies.
set -e -o pipefail
directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/installer" && pwd -P)
printf '%s\0' "$directory"/test_*.sh | xargs -0 -n 1 -P 2 /bin/bash
echo 'All installer decision, dependency, lifecycle and reference checks passed.'
