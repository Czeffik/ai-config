#!/bin/bash
set -eE -o pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/fixtures.sh"

start_case codex_package
# Given: the Codex home is separate from the shared installation.
codex_dir="$temp_dir/custom client"
package=$fixture/clients/codex
# When: the Codex package is previewed.
run_command install codex
# Then: the plan includes agents and profiles without creating directories.
grep -Fq "$codex_dir/agents/reviewer.toml" "$output"
grep -Fq "$codex_dir/review.config.toml" "$output"
grep -Fq " -> $codex_dir/agents/cleanup.toml and $codex_dir/agents/cleanup.toml.ai-config" "$output"
assert_absent "$codex_dir"
# When: the package is installed twice.
run_command install codex --apply
run_command install codex --apply
# Then: the second operation is idempotent and only the selected files exist.
assert_no_planned_changes
for role in reviewer researcher implementer planner eval-runner cleanup; do
    assert_agent "$role"
done
for profile in development review research; do
    assert_link "$codex_dir/$profile.config.toml" "$package/profiles/$profile.config.toml"
done
assert_absent "$codex_dir/config.toml"
assert_absent "$codex_dir/hooks.json"
assert_absent "$codex_dir/AGENTS.md"
assert_absent "$user_dir"
# And: each worker can reach its instructions without a shared skill installation.
for role in implementer planner researcher reviewer cleanup; do
    agent=$codex_dir/agents/$role.toml
    grep -Fq '.toml.ai-config' "$agent"
    IFS= read -r agent_source <"$agent.ai-config"
    case "$role" in
        implementer) skill_reference=../../../skills/implement-change/references/implement-one-assignment.md ;;
        planner) skill_reference=../../../skills/define-task/references/plan-one-service.md ;;
        researcher) skill_reference=../../../skills/research-topic/SKILL.md ;;
        reviewer) skill_reference=../../../rules/review.md ;;
        cleanup) skill_reference=../agent-temp/skills/agent-temp/SKILL.md ;;
    esac
    grep -Fq "$skill_reference" "$agent"
    worker_skill=$(dirname -- "$agent_source")/$skill_reference
    [ -s "$worker_skill" ]
    check_references "$worker_skill"
done
# Given: the user has disabled hooks in their own configuration.
printf '[features]\nhooks = false\n' >"$temp_dir/hooks-disabled.toml"
cp "$temp_dir/hooks-disabled.toml" "$codex_dir/config.toml"
# When: the checkout edits one agent, drops another and renames a profile.
cp "$package/agents/planner.toml" "$temp_dir/old-planner"
printf '\n# Revised role\n' >>"$package/agents/planner.toml"
rm "$package/agents/researcher.toml"
mv "$package/profiles/review.config.toml" "$package/profiles/inspection.config.toml"
run_command update codex
# Then: the preview keeps the installed copies, their receipts and the stale link.
cmp "$temp_dir/old-planner" "$codex_dir/agents/planner.toml"
[ -f "$codex_dir/agents/researcher.toml" ]
[ -f "$codex_dir/agents/researcher.toml.ai-config" ]
assert_link "$codex_dir/review.config.toml" "$package/profiles/review.config.toml"
# When: the update is applied.
run_command update codex --apply
# Then: the updated copy matches its source and stale owned entries disappear.
assert_agent planner
assert_no_agent researcher
assert_absent "$codex_dir/review.config.toml"
assert_link "$codex_dir/inspection.config.toml" "$package/profiles/inspection.config.toml"
cmp "$temp_dir/hooks-disabled.toml" "$codex_dir/config.toml"
# When: shared files are removed and Codex removal is only previewed.
run_command remove all --apply
run_command remove codex
# Then: the optional package remains until explicitly removed.
assert_agent reviewer
assert_agent cleanup
run_command remove codex --apply
for role in reviewer implementer planner eval-runner cleanup; do assert_no_agent "$role"; done
assert_absent "$codex_dir/inspection.config.toml"
cmp "$temp_dir/hooks-disabled.toml" "$codex_dir/config.toml"

start_case linked_codex_role
# Given: a link at the destination of a regular role file points to this checkout.
mkdir -p "$codex_dir/agents"
source_role=$fixture/clients/codex/agents/eval-runner.toml
agent=$codex_dir/agents/eval-runner.toml
ln -s "$source_role" "$agent"
# When: installing, updating or removing this package.
for command in install update; do
    expect_failure "$command" codex --apply
    grep -Fq 'CONFLICT:' "$output"
done
run_command remove codex --apply
# Then: a link alone is never an ownership receipt for a copy.
assert_link "$agent" "$source_role"
assert_absent "$agent.ai-config"
cmp "$source_role" "$repo/clients/codex/agents/eval-runner.toml"

start_case codex_unmanaged_copy
# Given: a user's file happens to match the package exactly.
mkdir -p "$codex_dir/agents"
agent=$codex_dir/agents/planner.toml
cp "$fixture/clients/codex/agents/planner.toml" "$agent"
# When: managing the package without a receipt.
expect_failure install codex --apply
expect_failure update codex --apply
run_command remove codex --apply
# Then: the installer neither adopts the file nor creates other roles.
cmp "$fixture/clients/codex/agents/planner.toml" "$agent"
assert_absent "$agent.ai-config"
assert_no_agent eval-runner

start_case codex_local_edits
# Given: one role was edited locally and a different role changed upstream.
run_command install codex --apply
agent=$codex_dir/agents/reviewer.toml
printf '\n# Personal edit\n' >>"$agent"
cp "$agent.ai-config" "$temp_dir/original-receipt"
printf '\n# Upstream change\n' >>"$fixture/clients/codex/agents/eval-runner.toml"
# When: reconciliation would overwrite local edits.
expect_failure update codex --apply
# Then: preflight prevents a partial refresh and removal preserves the local edit.
cmp "$repo/clients/codex/agents/eval-runner.toml" "$codex_dir/agents/eval-runner.toml"
run_command remove codex --apply
grep -qx '# Personal edit' "$agent"
cmp "$temp_dir/original-receipt" "$agent.ai-config"
assert_no_agent eval-runner

start_case codex_foreign_receipt
# Given: an installed role's ownership record was replaced with a foreign symlink.
run_command install codex --apply
agent=$codex_dir/agents/implementer.toml
mv "$agent.ai-config" "$temp_dir/foreign-receipt"
ln -s "$temp_dir/foreign-receipt" "$agent.ai-config"
# When: updating or removing with an unsafe ownership record.
expect_failure update codex --apply
run_command remove codex --apply
# Then: the files and the foreign link survive.
assert_link "$agent.ai-config" "$temp_dir/foreign-receipt"
[ -s "$temp_dir/foreign-receipt" ]
cmp "$fixture/clients/codex/agents/implementer.toml" "$agent"

start_case codex_incomplete_pairs
# Given: one role is missing and a second receipt has extra content.
run_command install codex --apply
agent=$codex_dir/agents/eval-runner.toml
other=$codex_dir/agents/reviewer.toml
rm "$agent"
printf 'Personal note\n' >>"$other.ai-config"
# When: repairing the installation or removing installed roles.
expect_failure install codex --apply
expect_failure update codex --apply
run_command remove codex --apply
# Then: neither incomplete nor changed pairs are claimed.
assert_absent "$agent"
[ -s "$agent.ai-config" ]
cmp "$fixture/clients/codex/agents/reviewer.toml" "$other"
grep -qx 'Personal note' "$other.ai-config"

start_case codex_stale_roles
# Given: deleted sources leave behind a modified copy and an old dangling link.
run_command install codex --apply
agent=$codex_dir/agents/reviewer.toml
printf '\n# Local version\n' >>"$agent"
rm "$fixture/clients/codex/agents/reviewer.toml"
ln -s "$fixture/clients/codex/agents/obsolete.toml" "$codex_dir/agents/obsolete.toml"
# When: the package is updated.
run_command update codex --apply
# Then: neither a dangling link nor a modified file qualifies for deletion.
assert_link "$codex_dir/agents/obsolete.toml" "$fixture/clients/codex/agents/obsolete.toml"
grep -qx '# Local version' "$agent"
[ -s "$agent.ai-config" ]

start_case codex_conflict
# Given: an existing user profile and a foreign agent link.
mkdir -p "$codex_dir/agents"
printf 'Personal settings\n' >"$codex_dir/review.config.toml"
ln -s "$temp_dir/foreign" "$codex_dir/agents/researcher.toml"
# When: installation and reconciliation would overwrite those paths.
expect_failure install codex --apply
expect_failure update codex --apply
# Then: preflight prevents partial installation and removal keeps both paths.
assert_absent "$codex_dir/agents/reviewer.toml"
assert_absent "$codex_dir/development.config.toml"
run_command remove codex --apply
[ "$(cat "$codex_dir/review.config.toml")" = 'Personal settings' ]
assert_link "$codex_dir/agents/researcher.toml" "$temp_dir/foreign"

start_case codex_linked_directory
# Given: the user's agents directory points elsewhere.
mkdir -p "$codex_dir" "$temp_dir/personal"
ln -s "$temp_dir/personal" "$codex_dir/agents"
# When: any lifecycle command selects the package.
for command in install update remove; do expect_failure "$command" codex --apply; done
# Then: no links are created through the parent or alongside it.
assert_absent "$temp_dir/personal/reviewer.toml"
assert_absent "$codex_dir/review.config.toml"
