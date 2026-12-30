#!/bin/bash
set -eE -o pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/fixtures.sh"

start_case custom_codex_directory
# Given: Codex instructions have an explicitly selected location with spaces.
custom_codex_dir=$temp_dir/custom\ codex
# When: installation uses that location.
run_command install rule collaboration --apply --codex-home "$custom_codex_dir"
# Then: the custom entrypoint exists and the default location stays absent.
assert_link "$custom_codex_dir/AGENTS.md" "$fixture/rules/collaboration.md"
assert_absent "$codex_dir"
# When: removal uses the same location.
run_command remove rule collaboration --apply --codex-home "$custom_codex_dir"
# Then: the custom entrypoint is removed.
assert_absent "$custom_codex_dir/AGENTS.md"

start_case codex_environment
# Given: CODEX_HOME selects a custom instruction location.
custom_codex_dir=$temp_dir/environment\ codex
# When: installation runs without an explicit --codex-home override.
CODEX_HOME="$custom_codex_dir" /bin/bash "$fixture/install.sh" rule collaboration --home "$user_dir" --apply >"$output" 2>&1
# Then: CODEX_HOME is used and the default location stays absent.
assert_link "$custom_codex_dir/AGENTS.md" "$fixture/rules/collaboration.md"
assert_absent "$codex_dir"

start_case explicit_codex_overrides_environment
# When: an explicit --codex-home is supplied alongside a different CODEX_HOME.
CODEX_HOME="$temp_dir/unused-codex" run_command install rule collaboration --apply
# Then: the explicit location wins and the environment location is untouched.
assert_link "$codex_dir/AGENTS.md" "$fixture/rules/collaboration.md"
assert_absent "$temp_dir/unused-codex"

start_case codex_override
# Given: a nonempty Codex override would hide installed collaboration rules.
mkdir -p "$codex_dir"
printf 'Personal override\n' >"$codex_dir/AGENTS.override.md"
# When: installation includes collaboration.
expect_failure install --apply
# Then: it reports the override conflict before creating the library.
grep -q 'override would hide' "$output"
assert_absent "$user_dir/.ai"
# When: an unrelated rule is selected instead.
run_command install rule architecture --apply
# Then: the unrelated rule installs successfully.
assert_link "$user_dir/.ai/rules/architecture.md" "$fixture/rules/architecture.md"
# Given: a collaboration entrypoint also exists alongside the override.
ln -s "$fixture/rules/collaboration.md" "$codex_dir/AGENTS.md"
# When: collaboration is removed.
run_command remove rule collaboration --apply
# Then: its entrypoint disappears and the user's override remains unchanged.
assert_absent "$codex_dir/AGENTS.md"
[ "$(cat "$codex_dir/AGENTS.override.md")" = 'Personal override' ]

start_case relative_paths
# Given: all three entry points are called from outside the checkout.
working_dir="$temp_dir/unrelated directory"
mkdir "$working_dir"
(
    cd -- "$working_dir"
    # When: installation receives relative home paths containing spaces.
    /bin/bash "$fixture/install.sh" rule collaboration --home 'relative user' --codex-home 'relative codex' --apply >"$output" 2>&1
    # Then: those locations contain links with absolute targets in the checkout.
    link="$working_dir/relative user/.ai/rules/collaboration.md"
    entrypoint="$working_dir/relative codex/AGENTS.md"
    assert_link "$link" "$fixture/rules/collaboration.md"
    assert_link "$entrypoint" "$fixture/rules/collaboration.md"

    # When: a missing link is reconciled from the same directory.
    rm "$link"
    /bin/bash "$fixture/update.sh" rule collaboration --home 'relative user' --codex-home 'relative codex' --apply >"$output" 2>&1
    # Then: the link is restored under the relative home.
    assert_link "$link" "$fixture/rules/collaboration.md"

    # When: the same selection is removed from the same directory.
    /bin/bash "$fixture/remove.sh" rule collaboration --home 'relative user' --codex-home 'relative codex' --apply >"$output" 2>&1
    # Then: both locations lose their managed links.
    assert_absent "$link"
    assert_absent "$entrypoint"
)

start_case invalid_arguments
for command in install update remove; do
    # When/Then: malformed arguments are submitted and each command rejects them.
    expect_failure "$command" --unknown
    expect_failure "$command" --home
    expect_failure "$command" --codex-home ''
    expect_failure "$command" skill
    expect_failure "$command" rule ../collaboration
    expect_failure "$command" all skill define-task
    expect_failure "$command" codex all
    # When: help is requested.
    run_command "$command" --help
    # Then: usage is displayed successfully.
    grep -q Usage "$output"
done
# When/Then: installing nonexistent selections is rejected too.
expect_failure install skill missing
expect_failure install rule missing
# Then: none of these invocations has created the home directory.
assert_absent "$user_dir"
