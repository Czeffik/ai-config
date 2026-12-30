#!/bin/bash
set -eE -o pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/fixtures.sh"

start_case references
# Given: the first of two links on one line is broken.
reference_dir=$fixture/skills/define-task
printf '[first](missing-first.md) and [second](references/task-plan.md)\n' >"$reference_dir/check.md"
# When/Then: checking all links rejects the file rather than overlooking the first.
if check_references "$reference_dir/check.md" 2>"$output"; then exit 1; fi
# And: the diagnostic names the missing first target.
grep -q missing-first.md "$output"
# Given: a reference within the skill directory is broken.
printf '[internal](references/missing.md)\n' >"$reference_dir/check.md"
# When/Then: that internal reference is checked and rejected too.
if check_references "$reference_dir/check.md" 2>"$output"; then exit 1; fi
# Given: a rule reference has a fragment and an internal reference is valid.
printf '[rules](../../rules/testing.md#architecture-tests) and [internal](references/task-plan.md)\n' >"$reference_dir/check.md"
# When/Then: both referenced files resolve successfully.
check_references "$reference_dir/check.md"
# Given: the rule exists but a section moved.
printf '[rules](../../rules/testing.md#missing-section)\n' >"$reference_dir/check.md"
# When/Then: the diagnostic identifies the broken heading link.
if check_references "$reference_dir/check.md" 2>"$output"; then exit 1; fi
grep -Fq 'testing.md#missing-section' "$output"
