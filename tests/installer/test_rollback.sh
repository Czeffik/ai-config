#!/bin/bash
set -eE -o pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/fixtures.sh"

# Given: rollback scenarios can inject command failures without changing permissions.
mock_bin=$temp_dir/mock-bin
mkdir -p "$mock_bin"
cat >"$mock_bin/ln" <<'MOCK'
#!/bin/bash
destination=${!#}
command=/bin/${0##*/}
# Target the publication attempt and allow rollback to restore the prior pair.
case "$1" in *.old|*.old.ai-config) exec "$command" "$@" ;; esac
if [ "$destination" = "${OCCUPY_LINK:-}" ]; then /bin/mkdir "$destination" || exit 1; fi
if [ "$destination" = "${FAIL_LINK:-}" ]; then
    if [ -n "${REPLACE_SKILL_PARENT_WITH:-}" ]; then
        directory=${destination%/*}
        [ -f "$destination.ai-config" ] || exit 1
        /bin/mv "$directory" "$directory.saved" || exit 1
        /bin/ln -s "$REPLACE_SKILL_PARENT_WITH" "$directory" || exit 1
    fi
    echo 'Simulated link creation failure' >&2
    exit 1
fi
exec "$command" "$@"
MOCK
ln -s ln "$mock_bin/link"
cat >"$mock_bin/mv" <<'MOCK'
#!/bin/bash
if [ "$1" = "${FAIL_MOVE_SOURCE:-}" ]; then echo 'Simulated backup failure' >&2; exit 1; fi
exec /bin/mv "$@"
MOCK
cat >"$mock_bin/rm" <<'MOCK'
#!/bin/bash
destination=${!#}
if [ "$destination" = "${FAIL_REMOVE:-}" ]; then echo 'Simulated removal failure' >&2; exit 1; fi
if [ "$destination" = "${TERM_AFTER_REMOVE:-}" ]; then
    IFS= read -r installer_pid <"$INSTALLER_PID_FILE" || exit 1
    [ "$PPID" = "$installer_pid" ] || exit 1
    /bin/rm "$@" || exit 1
    kill -TERM "$PPID" || exit 1
    echo 'Sent TERM after unlinking a skill file' >&2
    exit 0
fi
exec /bin/rm "$@"
MOCK
chmod +x "$mock_bin/ln" "$mock_bin/mv" "$mock_bin/rm"

start_case unmanaged_skill_files
# Given: arbitrary user files and links next to the installed procedure.
run_command install skill deliver-task --apply
directory=$user_dir/.agents/skills/deliver-task
ln -s "$fixture/skills/deliver-task/run.sh" "$directory/run.sh"
printf 'Personal file\n' >"$directory/notes.py"
# When: reconciling and then removing current entries.
for command in update remove; do
    run_command "$command" skill deliver-task --apply
    # Then: neither an exact target nor a filename expands the managed inventory.
    assert_link "$directory/run.sh" "$fixture/skills/deliver-task/run.sh"
    grep -Fxq 'Personal file' "$directory/notes.py"
done
assert_absent "$directory/SKILL.md"

for member in SKILL.md SKILL.md.ai-config; do
    start_case "occupied_during_publication_$member"
    # Given: a directory appears after the final check for an occupied path.
    directory=$user_dir/.agents/skills/define-task
    mkdir -p "$directory"
    # When: the installer publishes a new wrapper and receipt.
    PATH="$mock_bin:$PATH" OCCUPY_LINK="$directory/$member" expect_failure install skill define-task --apply
    # Then: nothing is added to the new directory, and any partial pair is removed.
    [ -d "$directory/$member" ] && [ ! -L "$directory/$member" ]
    [ -z "$(find "$directory" ! -type d -print)" ]
    grep -q 'Rollback attempted' "$output"
done

start_case rollback_skill_publication
# Given: both clients need fresh skill files.
cp -R "$fixture/skills/define-task" "$temp_dir/original-skill"
for destination in "$user_dir/.agents/skills/define-task/SKILL.md.ai-config" \
    "$user_dir/.claude/skills/define-task/SKILL.md"; do
    # When: publishing the Codex receipt or creating a later Claude link fails.
    PATH="$mock_bin:$PATH" FAIL_LINK="$destination" expect_failure update skill define-task --apply
    # Then: neither client retains a partial installation.
    grep -q 'Simulated link creation failure' "$output"
    grep -q 'Rollback attempted' "$output"
    assert_skill_runtime_removed define-task
    diff -r "$fixture/skills/define-task" "$temp_dir/original-skill"
done
run_command update skill define-task --apply
assert_skill_entry define-task

start_case rollback_cancelled_skill_removal
# Given: both clients have a complete installation.
run_command install skill define-task --apply
# When: cancellation arrives after unlinking the Claude entry.
destination=$user_dir/.claude/skills/define-task/SKILL.md
if PATH="$mock_bin:$PATH" TERM_AFTER_REMOVE="$destination" INSTALLER_PID_FILE="$temp_dir/installer-pid" \
    /bin/bash -c 'printf "%s\n" "$$" >"$INSTALLER_PID_FILE"; exec /bin/bash "$@"' bash \
        "$fixture/remove.sh" --home "$user_dir" --codex-home "$codex_dir" skill define-task --apply >"$output" 2>&1; then
    echo 'Expected cancellation to fail removal.' >&2
    exit 1
fi
# Then: the installer restores the removed entries for both clients.
grep -q 'Sent TERM after unlinking a skill file' "$output"
grep -q 'Rollback attempted' "$output"
assert_skill_entry define-task

start_case rollback_incomplete_skill_refresh
# Given: a discovery header change needs both installed files replaced.
run_command install skill define-task --apply
wrapper=$user_dir/.agents/skills/define-task/SKILL.md
source=$fixture/skills/define-task/SKILL.md
cp "$wrapper" "$temp_dir/original-wrapper"
cp "$wrapper.ai-config" "$temp_dir/original-wrapper-receipt"
sed 's/^description:.*/description: Updated after retry./' "$source" >"$temp_dir/retry-skill"
mv "$temp_dir/retry-skill" "$source"
find "$user_dir" | LC_ALL=C sort >"$temp_dir/paths-before-refresh"
for fault in backup_receipt publish_receipt publish_wrapper; do
    # When: backing up the old receipt or publishing either new file fails.
    case "$fault" in
        backup_receipt)
            PATH="$mock_bin:$PATH" FAIL_MOVE_SOURCE="$wrapper.ai-config" expect_failure update skill define-task --apply
            grep -q 'Simulated backup failure' "$output" ;;
        publish_receipt|publish_wrapper)
            destination=$wrapper
            if [ "$fault" = publish_receipt ]; then destination=$wrapper.ai-config; fi
            PATH="$mock_bin:$PATH" FAIL_LINK="$destination" expect_failure update skill define-task --apply
            grep -q 'Simulated link creation failure' "$output" ;;
    esac
    # Then: the original usable pair and the installed filesystem layout are restored.
    grep -q 'Rollback attempted' "$output"
    assert_skill_entry define-task
    cmp "$temp_dir/original-wrapper" "$wrapper"
    cmp "$temp_dir/original-wrapper-receipt" "$wrapper.ai-config"
    cmp "$temp_dir/paths-before-refresh" <(find "$user_dir" | LC_ALL=C sort)
done
# When: the update is retried after the failure clears.
run_command update skill define-task --apply
# Then: the new wrapper and receipt are installed.
assert_skill_entry define-task
cmp <(skill_frontmatter "$source") <(skill_frontmatter "$wrapper")
grep -qx 'description: Updated after retry.' "$wrapper"

start_case rollback_changed_skill_parent
# Given: an installed skill needs a header refresh and a personal directory exists.
run_command install skill define-task --apply
wrapper=$user_dir/.agents/skills/define-task/SKILL.md
source=$fixture/skills/define-task/SKILL.md
cp "$wrapper" "$temp_dir/wrapper-before-parent-change"
cp "$wrapper.ai-config" "$temp_dir/receipt-before-parent-change"
printf '%s\n' '---' 'name: define-task' 'description: Changed metadata.' '---' >"$source"
personal=$temp_dir/personal-skill-directory
mkdir "$personal"
# When: the skill folder becomes a symlink during wrapper publication.
PATH="$mock_bin:$PATH" FAIL_LINK="$wrapper" REPLACE_SKILL_PARENT_WITH="$personal" \
    expect_failure update skill define-task --apply
# Then: rollback preserves the new link, leaves the personal directory empty and keeps the backup.
grep -q 'Simulated link creation failure' "$output"
grep -Fq "Could not restore $wrapper. Inspect " "$output"
assert_link "${wrapper%/*}" "$personal"
[ -z "$(ls -A "$personal")" ]
backup=$(find "$user_dir/.agents/skills" -type f -name '*.old' -print)
cmp "$temp_dir/wrapper-before-parent-change" "$backup"
cmp "$temp_dir/receipt-before-parent-change" "$backup.ai-config"

start_case rollback_incomplete_agent
# Given: a changed source needs both files in the installed pair replaced.
run_command install codex --apply
agent=$codex_dir/agents/eval-runner.toml
cp "$agent.ai-config" "$temp_dir/old-runner-receipt"
printf '\n# Revised\n' >>"$fixture/clients/codex/agents/eval-runner.toml"
for destination in "$agent" "$agent.ai-config"; do
    # When: publishing the role or its receipt fails.
    PATH="$mock_bin:$PATH" FAIL_LINK="$destination" expect_failure update codex --apply
    # Then: both original files return, even after publishing the first file.
    grep -q 'Rollback attempted' "$output"
    cmp "$repo/clients/codex/agents/eval-runner.toml" "$agent"
    cmp "$temp_dir/old-runner-receipt" "$agent.ai-config"
done

start_case rollback_codex_update
# Given: a refreshed copy and a new role would precede a profile link.
run_command install codex --apply
rm "$codex_dir/review.config.toml"
cp "$codex_dir/agents/planner.toml.ai-config" "$temp_dir/old-planner-receipt"
printf '\n# Refresh\n' >>"$fixture/clients/codex/agents/planner.toml"
printf 'name = "new-role"\n' >"$fixture/clients/codex/agents/new-role.toml"
# When: the later profile link fails.
PATH="$mock_bin:$PATH" FAIL_LINK="$codex_dir/review.config.toml" expect_failure update codex --apply
# Then: the original copies remain and the new pair is gone.
assert_agent implementer
cmp "$repo/clients/codex/agents/planner.toml" "$codex_dir/agents/planner.toml"
cmp "$temp_dir/old-planner-receipt" "$codex_dir/agents/planner.toml.ai-config"
assert_no_agent new-role

start_case rollback_codex_remove
# Given: all role copies and profile links are installed.
run_command install codex --apply
# When: deleting the final profile fails.
PATH="$mock_bin:$PATH" FAIL_REMOVE="$codex_dir/review.config.toml" expect_failure remove codex --apply
# Then: rollback restores the original pairs and earlier profile links.
for role in reviewer researcher implementer planner eval-runner; do assert_agent "$role"; done
assert_link "$codex_dir/development.config.toml" "$fixture/clients/codex/profiles/development.config.toml"

start_case rollback_created_links
# Given: architecture is already installed before the next installation attempt.
run_command install rule architecture --apply
# When: creation of a later global entrypoint fails.
PATH="$mock_bin:$PATH" FAIL_LINK="$user_dir/.claude/CLAUDE.md" expect_failure install --apply
# Then: new links are rolled back while the preexisting link is preserved.
grep -q 'Rollback attempted' "$output"
assert_link "$user_dir/.ai/rules/architecture.md" "$fixture/rules/architecture.md"
assert_absent "$codex_dir/AGENTS.md"
assert_absent "$user_dir/.ai/rules/collaboration.md"

start_case rollback_removed_links
# Given: all current entries are installed.
run_command install --apply
# When: removal fails after earlier owned links were deleted.
PATH="$mock_bin:$PATH" FAIL_REMOVE="$user_dir/.claude/CLAUDE.md" expect_failure remove --apply
# Then: earlier deletions are restored and the failed destination stays intact.
grep -q 'Rollback attempted' "$output"
assert_link "$user_dir/.ai/rules/architecture.md" "$fixture/rules/architecture.md"
assert_link "$codex_dir/AGENTS.md" "$fixture/rules/collaboration.md"
assert_link "$user_dir/.claude/CLAUDE.md" "$fixture/rules/collaboration.md"

start_case rollback_reconciliation
# Given: reconciliation has handled a deleted rule and a newly added rule.
run_command install --apply
rm "$fixture/rules/architecture.md"
printf '# New rule\n' >"$fixture/rules/new-rule.md"
PATH="$mock_bin:$PATH" FAIL_LINK="$user_dir/.ai/config/agent-tiers.md" run_command update --apply
# And: an owned stale link exists while the companion needs to be created again.
rm "$user_dir/.ai/config/agent-tiers.md"
ln -s "$fixture/rules/architecture.md" "$user_dir/.ai/rules/architecture.md"
# When: the companion creation fails after the stale link was removed.
PATH="$mock_bin:$PATH" FAIL_LINK="$user_dir/.ai/config/agent-tiers.md" expect_failure update --apply
# Then: rollback restores the dangling owned link without creating the companion.
assert_link "$user_dir/.ai/rules/architecture.md" "$fixture/rules/architecture.md"
assert_absent "$user_dir/.ai/config/agent-tiers.md"

start_case rollback_reports_cleanup_failure
# When: installation fails and removal of one newly created link also fails.
PATH="$mock_bin:$PATH" FAIL_LINK="$user_dir/.claude/CLAUDE.md" FAIL_REMOVE="$codex_dir/AGENTS.md" expect_failure install --apply
# Then: the cleanup failure is reported and other new links are still rolled back.
grep -Fq "Could not roll back: $codex_dir/AGENTS.md" "$output"
assert_link "$codex_dir/AGENTS.md" "$fixture/rules/collaboration.md"
assert_absent "$user_dir/.ai/rules/architecture.md"
