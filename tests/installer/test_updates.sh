#!/bin/bash
set -eE -o pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/fixtures.sh"

start_case remove_all_preserves_user_paths
# Given: an installation shares its directories with personal files and links.
run_command install --apply
printf 'Private notes\n' >"$user_dir/.ai/notes.md"
printf 'Own rule\n' >"$user_dir/.ai/rules/custom.md"
mkdir -p "$user_dir/.agents/skills/personal"
printf 'Own skill\n' >"$user_dir/.agents/skills/personal/SKILL.md"
ln -s "$temp_dir/foreign" "$user_dir/.claude/skills/foreign"
# When: all links owned by this checkout are removed.
run_command remove --apply
# Then: owned links disappear while personal content and directories remain.
assert_absent "$codex_dir/AGENTS.md"
assert_absent "$user_dir/.claude/CLAUDE.md"
assert_skill_runtime_removed define-task
assert_skill_runtime_removed implement-change
assert_skill_runtime_removed deliver-task
[ "$(cat "$user_dir/.ai/notes.md")" = 'Private notes' ]
[ "$(cat "$user_dir/.ai/rules/custom.md")" = 'Own rule' ]
[ "$(cat "$user_dir/.agents/skills/personal/SKILL.md")" = 'Own skill' ]
assert_link "$user_dir/.claude/skills/foreign" "$temp_dir/foreign"
[ -d "$user_dir/.ai/rules" ]
# When: removal runs again alongside that personal content.
run_command remove --apply
# Then: the command succeeds without treating personal content as a conflict.

start_case remove_selected_preserves_foreign
# Given: the selected destinations belong to the user rather than this checkout.
mkdir -p "$user_dir/.ai/rules" "$user_dir/.agents/skills"
printf 'My rule\n' >"$user_dir/.ai/rules/architecture.md"
ln -s "$temp_dir/other-skill" "$user_dir/.agents/skills/define-task"
# When: those individual rule and skill selections are removed.
run_command remove rule architecture --apply
run_command remove skill define-task --apply
# Then: neither the user file nor the foreign link changes.
[ "$(cat "$user_dir/.ai/rules/architecture.md")" = 'My rule' ]
assert_link "$user_dir/.agents/skills/define-task" "$temp_dir/other-skill"

start_case update_deleted_sources
# Given: installed rules, a skill, and their companion have been deleted at source.
run_command install --apply
rm -rf "$fixture/skills/define-task"
rm "$fixture/rules/architecture.md" "$fixture/rules/collaboration.md" "$fixture/config/agent-tiers.md"
# When: reconciliation is previewed.
run_command update
# Then: the owned wrapper pair and dangling links remain untouched.
assert_skill_entry define-task
grep -F 'REMOVE:' "$output" | grep -Fq "$user_dir/.agents/skills/define-task/SKILL.md.ai-config"
assert_link "$codex_dir/AGENTS.md" "$fixture/rules/collaboration.md"
# When: reconciliation is applied.
run_command update --apply
# Then: stale owned links disappear and an unchanged rule stays installed.
assert_skill_runtime_removed define-task
assert_absent "$user_dir/.ai/rules/architecture.md"
assert_absent "$user_dir/.ai/rules/collaboration.md"
assert_absent "$codex_dir/AGENTS.md"
assert_absent "$user_dir/.claude/CLAUDE.md"
assert_absent "$user_dir/.ai/config/agent-tiers.md"
assert_link "$user_dir/.ai/rules/testing.md" "$fixture/rules/testing.md"

start_case update_skill_members
# Given: an installed skill with a live source procedure.
run_command install skill define-task --apply
source_dir=$fixture/skills/define-task
wrapper=$user_dir/.agents/skills/define-task/SKILL.md
cp "$wrapper" "$temp_dir/old-wrapper"
cp "$wrapper.ai-config" "$temp_dir/old-wrapper-receipt"
printf '\nRuntime change\n' >>"$source_dir/SKILL.md"
# When: only the procedure body changes.
run_command update skill define-task --apply
# Then: no installed files change and the new instructions are reachable through the receipt.
assert_no_planned_changes
cmp "$temp_dir/old-wrapper" "$wrapper"
cmp "$temp_dir/old-wrapper-receipt" "$wrapper.ai-config"
IFS= read -r source <"$wrapper.ai-config"
grep -qx 'Runtime change' "$source"
if grep -Fq 'Runtime change' "$wrapper"; then exit 1; fi
# Given: the source frontmatter now changes too.
sed 's/^description:.*/description: Updated discovery description./' "$source_dir/SKILL.md" >"$temp_dir/revised-skill"
mv "$temp_dir/revised-skill" "$source_dir/SKILL.md"
# When: install is repeated.
run_command install skill define-task --apply
# Then: it leaves the existing wrapper and receipt in place.
assert_no_planned_changes
cmp "$temp_dir/old-wrapper" "$wrapper"
cmp "$temp_dir/old-wrapper-receipt" "$wrapper.ai-config"
# Given: a reference was renamed, metadata was deleted and a foreign link was added.
mv "$source_dir/references/task-plan.md" "$source_dir/references/renamed.md"
rm "$source_dir/agents/openai.yaml"
for client in .agents .claude; do
    installed=$user_dir/$client/skills/define-task
    ln -s "$temp_dir/missing reference" "$installed/references/personal.md"
done
# When: the selected skill update is previewed.
run_command update skill define-task
# Then: preview plans a wrapper refresh and leaves the pair and dangling links intact.
assert_skill_entry define-task
grep -F 'UPDATE:' "$output" | grep -Fq "$wrapper.ai-config"
cmp "$temp_dir/old-wrapper" "$wrapper"
cmp "$temp_dir/old-wrapper-receipt" "$wrapper.ai-config"
grep -qx 'description: Updated discovery description.' "$user_dir/.claude/skills/define-task/SKILL.md"
grep -qx 'Runtime change' "$user_dir/.claude/skills/define-task/SKILL.md"
for client in .agents .claude; do
    installed=$user_dir/$client/skills/define-task
    assert_link "$installed/references/task-plan.md" "$source_dir/references/task-plan.md"
    assert_link "$installed/agents/openai.yaml" "$source_dir/agents/openai.yaml"
    assert_absent "$installed/references/renamed.md"
done
# When: the selected skill is updated.
run_command update skill define-task --apply
# Then: the wrapper header and receipt are refreshed along with the runtime links.
assert_skill_entry define-task
cmp <(skill_frontmatter "$source_dir/SKILL.md") <(skill_frontmatter "$wrapper")
if grep -Fq 'Runtime change' "$wrapper"; then exit 1; fi
for client in .agents .claude; do
    installed=$user_dir/$client/skills/define-task
    assert_absent "$installed/references/task-plan.md"
    assert_absent "$installed/agents/openai.yaml"
    assert_link "$installed/references/renamed.md" "$source_dir/references/renamed.md"
    assert_link "$installed/references/personal.md" "$temp_dir/missing reference"
done
# When: the skill is removed after another reference source vanishes.
rm "$source_dir/references/renamed.md"
run_command remove skill define-task --apply
# Then: all owned members disappear while the foreign dangling links survive.
for client in .agents .claude; do
    installed=$user_dir/$client/skills/define-task
    assert_absent "$installed/SKILL.md"
    assert_absent "$installed/SKILL.md.ai-config"
    assert_absent "$installed/references/renamed.md"
    assert_absent "$installed/references/plan-one-service.md"
    assert_link "$installed/references/personal.md" "$temp_dir/missing reference"
done

start_case update_empty_selected_sources
# Given: an installed skill becomes whitespace-only and a rule becomes empty.
run_command install --apply
printf ' \n\t\n' >"$fixture/skills/define-task/SKILL.md"
: >"$fixture/rules/testing.md"
# When: only the skill is updated.
run_command update skill define-task --apply
# Then: its links are removed without reconciling the unselected rule.
assert_skill_runtime_removed define-task
assert_link "$user_dir/.ai/rules/testing.md" "$fixture/rules/testing.md"
# When: the empty rule is selected for update.
run_command update rule testing --apply
# Then: its link disappears while collaboration remains installed.
assert_absent "$user_dir/.ai/rules/testing.md"
assert_link "$codex_dir/AGENTS.md" "$fixture/rules/collaboration.md"

start_case update_creates_new_sources
# Given: the checkout contains a new usable skill and rule.
mkdir -p "$fixture/skills/new-skill"
printf '%s\n' '---' 'name: new-skill' 'description: |' '  A fixture skill.' '  With multiline metadata.' \
    '---' 'Test instructions.' >"$fixture/skills/new-skill/SKILL.md"
printf '# New rule\n' >"$fixture/rules/new-rule.md"
# When: the new skill is selected for update.
run_command update skill new-skill --apply
# Then: it is installed for both clients.
assert_skill_entry new-skill
wrapper=$user_dir/.agents/skills/new-skill/SKILL.md
cmp <(skill_frontmatter "$fixture/skills/new-skill/SKILL.md") <(skill_frontmatter "$wrapper")
if grep -Fq 'Test instructions.' "$wrapper"; then exit 1; fi
# When: the new rule is selected for update.
run_command update rule new-rule --apply
# Then: its library link is created.
assert_link "$user_dir/.ai/rules/new-rule.md" "$fixture/rules/new-rule.md"

start_case install_empty_does_not_clean_up
# Given: an installed skill has become empty.
run_command install skill define-task --apply
: >"$fixture/skills/define-task/SKILL.md"
# When: install is requested for that skill again.
run_command install skill define-task --apply
# Then: install reports the skip and preserves the wrapper pair and links.
grep -q 'SKIP:' "$output"
assert_skill_entry define-task
# When: update is requested instead.
run_command update skill define-task --apply
# Then: update removes the stale wrapper pair and links.
assert_skill_runtime_removed define-task
