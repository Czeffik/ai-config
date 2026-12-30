#!/bin/bash
set -eE -o pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/fixtures.sh"

start_case malformed_skill_frontmatter
source=$fixture/skills/define-task/SKILL.md
for defect in missing_opening missing_closing; do
    # Given: a nonempty skill source with no opening or no closing YAML delimiter.
    case "$defect" in
        missing_opening) printf 'name: define-task\n' >"$source" ;;
        missing_closing) printf '%s\n' '---' 'name: define-task' >"$source" ;;
    esac
    for command in install update; do
        # When: all shared items are selected, with other usable entries present.
        expect_failure "$command" all --apply
        # Then: preflight identifies the malformed source before creating any files.
        grep -Fq "$source" "$output"
        assert_absent "$user_dir"
    done
done

start_case checkout_path_with_trailing_newline
# Given: the checkout's physical path ends with a newline.
mv "$fixture" "$fixture"$'\n'
fixture=$fixture$'\n'
for command in install update; do
    # When: a skill that needs a receipt is selected.
    expect_failure "$command" skill define-task --apply
    # Then: preflight reports the unsupported path before any writes to the home.
    grep -Fq 'Codex skill source path cannot contain a newline' "$output"
    assert_absent "$user_dir"
done

start_case existing_preferences
# Given: the user already has a global Claude instruction file.
mkdir -p "$user_dir/.claude"
printf 'Personal preferences\n' >"$user_dir/.claude/CLAUDE.md"
# When: installation would occupy that destination.
expect_failure install --apply
# Then: preflight rejects it before any installation writes.
[ "$(cat "$user_dir/.claude/CLAUDE.md")" = 'Personal preferences' ]
assert_absent "$user_dir/.ai"
assert_absent "$codex_dir"

start_case existing_skill
# Given: the user already owns a directory at a selected skill destination.
mkdir -p "$user_dir/.agents/skills/define-task"
printf 'Personal skill\n' >"$user_dir/.agents/skills/define-task/SKILL.md"
# When: update would occupy that destination.
expect_failure update --apply
# Then: the existing skill is preserved and the library is not created.
[ "$(cat "$user_dir/.agents/skills/define-task/SKILL.md")" = 'Personal skill' ]
assert_absent "$user_dir/.ai"

for problem in local_edit wrapper_only receipt_only foreign_receipt foreign_manifest; do
    start_case "preserve_codex_skill_$problem"
    # Given: a local edit, incomplete pair or foreign link at the selected skill.
    run_command install skill define-task --apply
    wrapper=$user_dir/.agents/skills/define-task/SKILL.md
    receipt=$wrapper.ai-config
    reference=${wrapper%/*}/references/task-plan.md
    rm "$reference"
    case "$problem" in
        local_edit) printf '\nPersonal notes\n' >>"$wrapper" ;;
        wrapper_only) rm "$receipt" ;;
        receipt_only) rm "$wrapper" ;;
        foreign_receipt)
            mv "$receipt" "$temp_dir/foreign-receipt"
            ln -s "$temp_dir/foreign-receipt" "$receipt" ;;
        foreign_manifest)
            rm "$wrapper" "$receipt"
            ln -s "$temp_dir/foreign-skill" "$wrapper" ;;
    esac
    for path in "$wrapper" "$receipt"; do
        if [ -f "$path" ] && [ ! -L "$path" ]; then
            cp "$path" "$fixture/${path##*/}.before"
        fi
    done
    # When: install or update is applied to the selected skill.
    expect_failure install skill define-task --apply
    assert_absent "$reference"
    expect_failure update skill define-task --apply
    # Then: preflight reports the conflict before repairing the missing reference.
    grep -F 'CONFLICT:' "$output" | grep -Fq "$wrapper"
    assert_absent "$reference"
    # When: the same skill is removed.
    run_command remove skill define-task --apply
    # Then: owned runtime links are removed and the remaining user paths are preserved.
    assert_absent "$user_dir/.claude/skills/define-task/SKILL.md"
    assert_absent "${wrapper%/*}/agents/openai.yaml"
    for path in "$wrapper" "$receipt"; do
        before=$fixture/${path##*/}.before
        if [ -f "$before" ]; then
            [ -f "$path" ] && [ ! -L "$path" ]
            cmp "$before" "$path"
        fi
    done
    case "$problem" in
        wrapper_only|foreign_manifest) assert_absent "$receipt" ;;
        receipt_only) assert_absent "$wrapper" ;;
        foreign_receipt) assert_link "$receipt" "$temp_dir/foreign-receipt" ;;
    esac
    if [ "$problem" = foreign_manifest ]; then assert_link "$wrapper" "$temp_dir/foreign-skill"; fi
done

start_case skill_shares_directory_with_user_content
# Given: each destination has a personal file and a separate empty directory.
for client in .agents .claude; do
    installed=$user_dir/$client/skills/define-task
    mkdir -p "$installed/personal directory"
    printf 'Personal notes\n' >"$installed/notes.md"
done
# When: the skill is installed and then removed.
run_command install skill define-task --apply
assert_skill_entry define-task
run_command remove skill define-task --apply
# Then: runtime files disappear and personal files and directories are preserved.
for client in .agents .claude; do
    installed=$user_dir/$client/skills/define-task
    assert_absent "$installed/SKILL.md"
    assert_absent "$installed/SKILL.md.ai-config"
    assert_absent "$installed/agents/openai.yaml"
    assert_absent "$installed/references/task-plan.md"
    assert_absent "$installed/references/plan-one-service.md"
    [ -d "$installed/personal directory" ]
    grep -qx 'Personal notes' "$installed/notes.md"
done

start_case preserve_preexisting_empty_skill_directories
# Given: the Codex-facing skill folder exists and Claude already has an agents folder.
codex_skill=$user_dir/.agents/skills/define-task
claude_skill=$user_dir/.claude/skills/define-task
mkdir -p "$codex_skill" "$claude_skill/agents"
# When: the skill is installed and then removed.
run_command install skill define-task --apply
assert_skill_entry define-task
assert_link "$claude_skill/agents/openai.yaml" "$fixture/skills/define-task/agents/openai.yaml"
run_command remove skill define-task --apply
# Then: the runtime links disappear and the original directories survive.
assert_skill_runtime_removed define-task
[ -d "$codex_skill" ]
[ -d "$claude_skill/agents" ] && [ ! -L "$claude_skill/agents" ]

start_case skill_linked_reference_directory
# Given: one client's references point to a personal directory with an owned-looking link.
installed=$user_dir/.claude/skills/define-task
source_dir=$fixture/skills/define-task
personal=$temp_dir/personal\ references
mkdir -p "$installed" "$personal"
ln -s "$personal" "$installed/references"
ln -s "$source_dir/references/task-plan.md" "$personal/task-plan.md"
# When: install or update would write through the link.
expect_failure install skill define-task --apply
expect_failure update skill define-task --apply
# Then: preflight does not create any runtime links in either client.
assert_absent "$user_dir/.agents/skills/define-task"
assert_absent "$installed/SKILL.md"
assert_absent "$personal/plan-one-service.md"
# When: the skill is removed.
run_command remove skill define-task --apply
# Then: removal preserves the directory link and does not traverse it.
assert_link "$installed/references" "$personal"
assert_link "$personal/task-plan.md" "$source_dir/references/task-plan.md"

start_case legacy_library_link
# Given: the library root still points directly to the checkout.
mkdir -p "$user_dir"
ln -s "$fixture" "$user_dir/.ai"
for command in install update remove; do
    # When: any lifecycle command encounters the legacy layout.
    expect_failure "$command" --apply
    # Then: it refuses migration and preserves the link and source content.
    assert_link "$user_dir/.ai" "$fixture"
    [ -f "$fixture/rules/collaboration.md" ]
done
assert_absent "$codex_dir"

start_case linked_library_subdirectory
# Given: a library subdirectory points into the checkout.
mkdir -p "$user_dir/.ai"
ln -s "$fixture/rules" "$user_dir/.ai/rules"
# When: removal is requested.
expect_failure remove --apply
# Then: it refuses to traverse the link and preserves source files.
assert_link "$user_dir/.ai/rules" "$fixture/rules"
[ -f "$fixture/rules/architecture.md" ]

start_case broken_parent_link
# Given: a client parent directory is a dangling symlink.
mkdir -p "$user_dir"
ln -s "$user_dir/missing" "$user_dir/.agents"
# When: installation needs that parent.
expect_failure install --apply
# Then: preflight preserves the broken link and makes no library writes.
assert_link "$user_dir/.agents" "$user_dir/missing"
assert_absent "$user_dir/.ai"

start_case unusable_parent
# Given: a client parent path is a regular file.
mkdir -p "$user_dir"
printf 'Not a directory\n' >"$user_dir/.claude"
# When: installation needs that path as a directory.
expect_failure install --apply
# Then: the file remains unchanged and no library is created.
[ "$(cat "$user_dir/.claude")" = 'Not a directory' ]
assert_absent "$user_dir/.ai"
