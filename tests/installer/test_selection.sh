#!/bin/bash
set -eE -o pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/fixtures.sh"

start_case install_skill
# When: installing only define-task is previewed.
run_command install skill define-task
# Then: the plan includes the Codex wrapper and receipt, without creating either destination.
grep -F 'COPY:' "$output" | grep -Fq "$user_dir/.agents/skills/define-task/SKILL.md.ai-config"
assert_absent "$user_dir"
# When: only define-task is installed.
run_command install skill define-task --apply
# Then: both clients receive that skill without global rules.
assert_skill_entry define-task
assert_absent "$user_dir/.ai"
assert_absent "$codex_dir"
assert_absent "$user_dir/.claude/CLAUDE.md"
# When: removal is previewed.
run_command remove skill define-task
# Then: the installed files remain in place.
assert_skill_entry define-task
# When: the selected skill is removed.
run_command remove skill define-task --apply
# Then: neither client exposes the skill's runtime files.
assert_skill_runtime_removed define-task
# When: removal is repeated.
run_command remove skill define-task --apply
# Then: the command succeeds even though its files are already absent.

start_case linked_codex_manifest
# Given: a regular directory with a linked manifest but no copy receipt.
run_command install skill define-task --apply
manifest=$user_dir/.agents/skills/define-task/SKILL.md
source=$fixture/skills/define-task/SKILL.md
rm "$manifest" "$manifest.ai-config"
ln -s "$source" "$manifest"
# When: the destination is occupied, installation and update cannot replace it.
for command in install update; do
    expect_failure "$command" skill define-task --apply
    grep -F 'CONFLICT:' "$output" | grep -Fq "$manifest"
    assert_link "${manifest%/*}/agents/openai.yaml" "${source%/*}/agents/openai.yaml"
done
run_command remove skill define-task --apply
# Then: the manifest and source remain intact.
assert_link "$manifest" "$source"
assert_absent "$manifest.ai-config"
cmp "$repo/skills/define-task/SKILL.md" "$source"

start_case linked_skill_directories
# Given: one directory link points to the exact source and one to a personal directory.
source=$fixture/skills/define-task
personal=$temp_dir/personal-skill
mkdir -p "$user_dir/.agents/skills" "$user_dir/.claude/skills" "$personal"
cp -R "$source" "$temp_dir/source-backup"
printf 'Personal skill\n' >"$personal/SKILL.md"
ln -s "$source" "$user_dir/.agents/skills/define-task"
ln -s "$personal" "$user_dir/.claude/skills/define-task"
# When: a command would have to follow the link to publish a file.
for command in install update; do
    expect_failure "$command" skill define-task
    expect_failure "$command" all --apply
    grep -Fq "CONFLICT:" "$output"
    assert_absent "$user_dir/.ai"
done
run_command remove skill define-task --apply
# Then: each link and both targets stay intact, even on removal.
assert_link "$user_dir/.agents/skills/define-task" "$source"
assert_link "$user_dir/.claude/skills/define-task" "$personal"
diff -r "$source" "$temp_dir/source-backup"
[ "$(ls -A "$personal")" = SKILL.md ]
grep -Fxq 'Personal skill' "$personal/SKILL.md"

start_case dangling_skill_directory
# Given: the old target no longer exists.
destination=$user_dir/.agents/skills/retired-skill
mkdir -p "${destination%/*}"
ln -s "$fixture/skills/retired-skill" "$destination"
# When: cleaning stale entries, then the directory link remains outside the inventory.
for command in update remove; do
    run_command "$command" all --apply
    assert_link "$destination" "$fixture/skills/retired-skill"
    assert_absent "$fixture/skills/retired-skill"
done

start_case install_rule
# When: a rule is selected using its filename.
run_command install rule architecture.md --apply
# Then: only that rule is linked.
assert_link "$user_dir/.ai/rules/architecture.md" "$fixture/rules/architecture.md"
assert_absent "$codex_dir"
assert_absent "$user_dir/.claude"
assert_absent "$user_dir/.ai/config"
# When: the same rule is removed by its short name.
run_command remove rule architecture --apply
# Then: its link is absent.
assert_absent "$user_dir/.ai/rules/architecture.md"
# When: that rule is updated while uninstalled.
run_command update rule architecture --apply
# Then: update creates the missing link.
assert_link "$user_dir/.ai/rules/architecture.md" "$fixture/rules/architecture.md"

start_case collaboration_companions
# When: collaboration is installed on its own.
run_command install rule collaboration --apply
# Then: both global entrypoints are linked without unrelated rules.
assert_link "$codex_dir/AGENTS.md" "$fixture/rules/collaboration.md"
assert_link "$user_dir/.claude/CLAUDE.md" "$fixture/rules/collaboration.md"
assert_absent "$user_dir/.ai/rules/architecture.md"
assert_absent "$user_dir/.ai/config/agent-tiers.md"
# Then: following either entrypoint reaches the rule library and reviewer configuration.
for entrypoint in "$codex_dir/AGENTS.md" "$user_dir/.claude/CLAUDE.md"; do
    contract=$(readlink "$entrypoint")
    grep -Fq '](review-scope.md)' "$contract"
    grep -Fq '](review.md)' "$contract"
    check_references "$contract"
    scope_rule=$(dirname -- "$contract")/review-scope.md
    grep -Fq '](review.md)' "$scope_rule"
    check_references "$scope_rule"
    review_rule=$(dirname -- "$contract")/review.md
    grep -Fq '](../config/agent-tiers.md)' "$review_rule"
    check_references "$review_rule"
done
# When: collaboration is removed.
run_command remove rule collaboration --apply
# Then: its library link and both entrypoints disappear together.
assert_absent "$codex_dir/AGENTS.md"
assert_absent "$user_dir/.claude/CLAUDE.md"
assert_absent "$user_dir/.ai/rules/collaboration.md"

start_case review_companion
# When: review is installed on its own.
run_command install rule review --apply
# Then: its model-map companion is available.
assert_link "$user_dir/.ai/config/agent-tiers.md" "$fixture/config/agent-tiers.md"
assert_link "$user_dir/.ai/config/models.json" "$fixture/config/models.json"
# When: review is removed.
run_command remove rule review --apply
# Then: the companion link is removed too.
assert_absent "$user_dir/.ai/config/agent-tiers.md"
assert_absent "$user_dir/.ai/config/models.json"
