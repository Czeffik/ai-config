#!/bin/bash
set -eE -o pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/fixtures.sh"

start_case preview
for command in install update remove; do
    # When: a lifecycle command runs without --apply.
    run_command "$command"
    # Then: it reports a preview and creates no home directory.
    grep -q 'Preview only' "$output"
    assert_absent "$user_dir"
done

start_case rules_and_standalone_skills_without_node
# Given: a rules-and-skills checkout and a PATH with only the installer's shell tools.
installer_bin=$temp_dir/$case_name/installer-bin
mkdir "$installer_bin"
for utility in awk cat chmod cmp dirname grep link ln mkdir mktemp mv readlink rm rmdir shasum; do
    ln -s "$(command -v "$utility")" "$installer_bin/$utility"
done
# When: installing from another directory with no Node or npm on PATH.
(
    cd -- "$temp_dir"
    export PATH="$installer_bin"
    if command -v node || command -v npm; then exit 1; fi
    run_command install rule architecture --apply
    run_command install skill define-task --apply
    run_command install skill define-experiment --apply
    run_command install skill implement-change --apply
)
# Then: both clients can reach standalone procedures and the shared rule.
assert_link "$user_dir/.ai/rules/architecture.md" "$fixture/rules/architecture.md"
assert_skill_entry define-task
assert_skill_entry define-experiment
assert_skill_entry implement-change
assert_absent "$fixture/ai-runner"
assert_absent "$fixture/bin/ai-runner"

start_case install_all
# Given: the checkout has runtime and maintainer files side by side.
cp -R "$repo/documentation" "$repo/bin" "$fixture/"
mkdir -p "$fixture/tests/evals/experiments/wallet"
cp "$repo/tests/evals/experiments/AGENTS.md" "$fixture/tests/evals/experiments/"
cp "$repo/tests/evals/experiments/wallet/experiment.json" "$fixture/tests/evals/experiments/wallet/"
for directory in "$fixture/rules" "$fixture/config" "$fixture/skills"; do
    printf '# Maintainer guidance\n' >"$directory/AGENTS.md"
done
for directory in "$fixture"/skills/*/; do
    printf '# Maintainer guidance\n' >"$directory/AGENTS.md"
done
printf '# Reference maintainer guidance\n' >"$fixture/skills/define-task/references/AGENTS.md"
printf '[rule](../../../rules/testing.md)\n' >"$fixture/skills/define-task/references/extra.md"
printf 'Internal data\n' >"$fixture/skills/define-task/references/data.txt"
printf 'Internal data\n' >"$fixture/skills/define-task/agents/extra.yaml"
printf '# Unpublished Markdown\n' >"$fixture/skills/define-task/NOTES.md"
printf '#!/bin/bash\n' >"$fixture/skills/define-task/run.sh"
printf '# Internal script\n' >"$fixture/skills/deliver-task/debug.py"
printf '# Formerly published script\n' >"$fixture/skills/deliver-task/run.sh"
mkdir -p "$fixture/skills/define-task/references/archive"
printf '# Archived reference\n' >"$fixture/skills/define-task/references/archive/old.md"
# When: the default selection is installed.
run_command install --apply
# Then: rules and implemented skills are published with usable references.
[ -d "$user_dir/.ai" ] && [ ! -L "$user_dir/.ai" ]
check_references "$repo/README.md"
check_references "$repo/documentation/delivery.md"
check_references "$repo/documentation/ai-runner.md"
check_references "$repo/tests/evals/experiments/AGENTS.md"
assert_link "$codex_dir/AGENTS.md" "$fixture/rules/collaboration.md"
assert_absent "$codex_dir/agents"
assert_absent "$codex_dir/review.config.toml"
assert_link "$user_dir/.claude/CLAUDE.md" "$fixture/rules/collaboration.md"
assert_link "$user_dir/.ai/config/agent-tiers.md" "$fixture/config/agent-tiers.md"
assert_link "$user_dir/.ai/config/models.json" "$fixture/config/models.json"
assert_absent "$user_dir/.ai/rules/AGENTS.md"
assert_absent "$user_dir/.ai/config/AGENTS.md"
for rule in "$fixture"/rules/*.md; do
    [ "${rule##*/}" != AGENTS.md ] || continue
    assert_link "$user_dir/.ai/rules/${rule##*/}" "$rule"
    check_references "$user_dir/.ai/rules/${rule##*/}"
done
check_references "$user_dir/.ai/config/agent-tiers.md"
for skill in "$fixture"/skills/*/SKILL.md; do
    directory=${skill%/SKILL.md}; name=${directory##*/}
    check_skill_completion "$skill"
    if ! grep -q '[^[:space:]]' "$skill"; then
        assert_absent "$user_dir/.agents/skills/$name"
        assert_absent "$user_dir/.claude/skills/$name"
        grep -Fq "SKIP: Missing or empty skill: $name" "$output"
        continue
    fi
    assert_skill_entry "$name"
    wrapper=$user_dir/.agents/skills/$name/SKILL.md
    cmp <(skill_frontmatter "$skill") <(skill_frontmatter "$wrapper")
    grep -Fq 'SKILL.md.ai-config' "$wrapper"
    IFS= read -r source <"$wrapper.ai-config"
    check_references "$source"
    for client in .agents .claude; do
        installed=$user_dir/$client/skills/$name
        runtime_skill_files "$directory" "$client" | LC_ALL=C sort >"$temp_dir/expected-runtime"
        (cd -- "$installed" && find . ! -type d | LC_ALL=C sort) >"$temp_dir/installed-runtime"
        diff -u "$temp_dir/expected-runtime" "$temp_dir/installed-runtime"
        while IFS= read -r file; do
            case "$client:$file" in .agents:./SKILL.md|.agents:./SKILL.md.ai-config) continue ;; esac
            assert_link "$installed/${file#./}" "$directory/${file#./}"
            case "$file" in *.md) check_references "$installed/${file#./}" ;; esac
        done <"$temp_dir/expected-runtime"
    done
done
# And: both clients reach standalone planning and execution without a delivery runtime.
for name in deliver-task implement-change; do
    IFS= read -r codex_source <"$user_dir/.agents/skills/$name/SKILL.md.ai-config"
    claude_source=$(source_file "$user_dir/.claude/skills/$name/SKILL.md")
    for source in "$codex_source" "$claude_source"; do
        cmp "$source" "$fixture/skills/$name/SKILL.md"
        grep -Fq "skills.$name.roles" "$source"
        if grep -Eq 'bin/ai-runner|manual-command-matrix|--json resume' "$source"; then
            echo "Unexpected delivery command in $name." >&2
            exit 1
        fi
    done
done
# And: each installed operator entry reaches the checkout's runner from another directory.
IFS= read -r codex_source <"$user_dir/.agents/skills/ai-runner/SKILL.md.ai-config"
claude_source=$(source_file "$user_dir/.claude/skills/ai-runner/SKILL.md")
for source in "$codex_source" "$claude_source"; do
    runner_root=$(cd -- "$(dirname -- "$source")/../.." && pwd -P)
    [ "$runner_root" = "$fixture" ]
    if (cd -- "$user_dir" && PATH="$temp_dir/no-tools" "$runner_root/bin/ai-runner" --help) >"$output" 2>&1; then
        echo 'Expected the optional build to be absent.' >&2
        exit 1
    fi
    grep -Fq 'npm --prefix ai-runner ci' "$output"
    grep -Fq 'npm --prefix ai-runner run build' "$output"
    assert_absent "$runner_root/ai-runner"
done
# And: the published skills expose their explicit Codex discovery policies.
for name in define-task implement-change research-topic; do
    grep -qx '  allow_implicit_invocation: true' "$user_dir/.agents/skills/$name/agents/openai.yaml"
done
for name in ai-runner define-experiment deliver-task design-test-cases explore-architecture resolve-conflict review-change verify-change wallet-experiment; do
    grep -qx '  allow_implicit_invocation: false' "$user_dir/.agents/skills/$name/agents/openai.yaml"
    grep -qx 'disable-model-invocation: true' "$user_dir/.agents/skills/$name/SKILL.md"
    grep -qx 'disable-model-invocation: true' "$user_dir/.claude/skills/$name/SKILL.md"
done
# When: the same installation is requested again.
run_command install all --apply
# Then: no installed files need to change.
assert_no_planned_changes
# When: the current installation is reconciled.
run_command update all --apply
# Then: reconciliation is also idempotent.
assert_no_planned_changes
