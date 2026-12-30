#!/bin/bash
# All lifecycle mutations use fixture checkouts and disposable homes.
set -eE -o pipefail
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
temp_dir=$(mktemp -d)
temp_dir=$(cd -- "$temp_dir" && pwd -P)
trap 'rm -rf -- "$temp_dir"' EXIT
case_name=setup
output=$temp_dir/output
trap 'echo "FAIL: $case_name (line $LINENO)" >&2; cat "$output" >&2' ERR

start_case() {
    # Given: each scenario has its own checkout and an unused home directory.
    case_name=$1
    echo "Testing: $case_name"
    : >"$output"
    fixture=$temp_dir/$case_name/checkout\ directory
    user_dir=$temp_dir/$case_name/user\ directory
    codex_dir=$user_dir/.codex
    mkdir -p "$fixture"
    cp "$repo/install.sh" "$repo/update.sh" "$repo/remove.sh" "$fixture/"
    cp -R "$repo/install" "$repo/rules" "$repo/skills" "$repo/config" "$repo/clients" "$fixture/"
}
run_command() {
    local command=$1; shift
    /bin/bash "$fixture/$command.sh" --home "$user_dir" --codex-home "$codex_dir" "$@" >"$output" 2>&1
}
expect_failure() {
    if run_command "$@"; then echo 'Expected failure.' >&2; return 1; fi
}
assert_link() {
    [ -L "$1" ] && readlink -n "$1" | cmp - <(printf '%s' "$2")
}
assert_absent() { [ ! -e "$1" ] && [ ! -L "$1" ]; }
assert_copy_receipt() {
    local source=$1 installed=$2 digest
    [ -f "$installed" ] && [ ! -L "$installed" ] || return 1
    [ -f "$installed.ai-config" ] && [ ! -L "$installed.ai-config" ] || return 1
    digest=$(shasum -a 256 <"$installed") || return 1
    printf '%s\n%s\n' "$source" "${digest%% *}" | cmp - "$installed.ai-config"
}
assert_skill_entry() {
    local name=$1 source=$fixture/skills/$1/SKILL.md directory
    for directory in "$user_dir/.agents/skills/$name" "$user_dir/.claude/skills/$name"; do
        [ -d "$directory" ] && [ ! -L "$directory" ] || return 1
    done
    assert_copy_receipt "$source" "$user_dir/.agents/skills/$name/SKILL.md" || return 1
    assert_link "$user_dir/.claude/skills/$name/SKILL.md" "$source"
}
skill_frontmatter() {
    awk '{ print } /^---$/ && ++delimiters == 2 { exit }' "$1"
}
assert_skill_runtime_removed() {
    local name=$1 client directory remaining
    for client in .agents .claude; do
        directory=$user_dir/$client/skills/$name
        if assert_absent "$directory"; then continue; fi
        [ -d "$directory" ] && [ ! -L "$directory" ] || return 1
        remaining=$(find "$directory" ! -type d -print) || return 1
        [ -z "$remaining" ] || return 1
    done
}
link_legacy_skill() {
    local name=$1 client
    for client in .agents .claude; do
        mkdir -p "$user_dir/$client/skills"
        ln -s "$fixture/skills/$name" "$user_dir/$client/skills/$name"
    done
}
assert_legacy_skill() {
    local name=$1 client
    for client in .agents .claude; do
        assert_link "$user_dir/$client/skills/$name" "$fixture/skills/$name" || return 1
    done
}

runtime_skill_files() {
    local source=$1 client=$2 file
    printf '%s\n' './SKILL.md'
    if [ "$client" = .agents ]; then printf '%s\n' './SKILL.md.ai-config'; fi
    if [ -f "$source/agents/openai.yaml" ]; then printf '%s\n' './agents/openai.yaml'; fi
    for file in "$source"/references/*.md; do
        if [ -f "$file" ] && [ "${file##*/}" != AGENTS.md ]; then
            printf './references/%s\n' "${file##*/}"
        fi
    done
}

assert_agent() {
    local installed=$codex_dir/agents/$1.toml source=$fixture/clients/codex/agents/$1.toml
    assert_copy_receipt "$source" "$installed" || return 1
    cmp "$source" "$installed"
}
assert_no_agent() {
    assert_absent "$codex_dir/agents/$1.toml"
    assert_absent "$codex_dir/agents/$1.toml.ai-config"
}

check_skill_completion() {
    # Check the final section of each published procedure, skipping empty placeholders.
    awk '
        /[^[:space:]]/ { implemented = 1 }
        /^## / { completion = blocked = 0 }
        /^Finish when [[:alnum:]]/ { completion = 1 }
        /[Ii]f .*blocked[, ]/ { blocked = 1 }
        END {
            if (implemented && !(completion && blocked)) {
                print "Missing completion or blocked outcome in " FILENAME
                exit 1
            }
        }
    ' "$1"
}

# Rule links use unique, plain English headings.
has_rule_heading() {
    awk -v fragment="$2" '
        /^#+ / {
            sub(/^#+ +/, "")
            gsub(/[^a-zA-Z0-9 -]/, "")
            gsub(/ /, "-")
            if (tolower($0) == fragment) found = 1
        }
        END { exit !found }
    ' "$1"
}

source_file() {
    local file=$1 target directory
    while [ -L "$file" ]; do
        target=$(readlink "$file") || return 1
        case "$target" in
            /*) file=$target ;;
            *) file=$(dirname -- "$file")/$target ;;
        esac
    done
    directory=$(cd -- "$(dirname -- "$file")" && pwd -P) || return 1
    printf '%s/%s\n' "$directory" "${file##*/}"
}

# Extract every simple Markdown link, including multiple links on the same line.
# These repository links use plain paths, without titles or nested parentheses.
check_references() {
    local file=$1 reference path directory status=0
    file=$(source_file "$file") || return 1
    directory=$(dirname -- "$file")
    while IFS= read -r reference; do
        case "$reference" in *://*|mailto:*|/*|~/*) continue ;; esac
        path=${reference%%#*}
        [ -n "$path" ] || path=${file##*/}
        if [ ! -e "$directory/$path" ]; then
            echo "Missing reference in $file: $reference" >&2; status=1
        elif [[ "$directory/$path" == */rules/*.md && "$reference" == *#* ]] &&
             ! has_rule_heading "$directory/$path" "${reference#*#}"; then
            echo "Missing rule heading in $file: $reference" >&2; status=1
        fi
    done < <(awk '{ line=$0; while (match(line, /\]\([^)]*\)/)) { print substr(line, RSTART+2, RLENGTH-3); line=substr(line, RSTART+RLENGTH) } }' "$file")
    return "$status"
}

assert_status() {
    local expected=$1 status=0
    shift
    "$@" || status=$?
    if [ "$status" -ne "$expected" ]; then
        printf 'Expected status %s from %s, got %s\n' "$expected" "$*" "$status" >&2
        return 1
    fi
}

assert_action() {
    local expected=$1 actual
    shift
    actual=$("$@")
    if [ "$actual" != "$expected" ]; then
        printf 'Expected %s from %s, got %s\n' "$expected" "$*" "$actual" >&2
        return 1
    fi
}

assert_no_planned_changes() {
    if grep -Eq '^(DIRECTORY|LINK|COPY|MIGRATE|UPDATE|REMOVE|CONFLICT):' "$output"; then
        return 1
    fi
}

shell_imports() {
    awk '
        /^[[:space:]]*(source|\.)[[:space:]]/ {
            sub(/.*\//, "")
            sub(/["\047[:space:]].*$/, "")
            print
        }
    ' "$1" | sort
}

start_case installer_shell_imports
for command in install update remove; do
    [ "$(shell_imports "$fixture/$command.sh")" = 'interfaces.sh' ]
done
[ "$(shell_imports "$fixture/install/interfaces.sh")" = "$(printf '%s\n' domain.sh infrastructure.sh)" ]
[ -z "$(shell_imports "$fixture/install/infrastructure.sh")" ]
[ -z "$(shell_imports "$fixture/install/domain.sh")" ]

start_case installer_domain_decisions
# Given: the domain module is available by itself, without checkout data or executables.
domain_dir=$temp_dir/domain\ only
mkdir "$domain_dir"
cp "$fixture/install/domain.sh" "$domain_dir/"
(
    cd -- "$domain_dir"
    PATH=$domain_dir
    source ./domain.sh

    # When/Then: selectors and discovered names are evaluated from the supplied facts.
    assert_status 0 valid_name review-change
    assert_status 1 valid_name ''
    assert_status 1 valid_name -review
    assert_status 1 valid_name Review
    assert_status 1 valid_name ../review
    assert_status 0 include_shared_model_settings all ''
    assert_status 0 include_shared_model_settings rule review
    assert_status 1 include_shared_model_settings rule architecture
    assert_status 1 include_shared_model_settings skill review
    assert_status 1 include_shared_model_settings codex ''
    assert_status 0 selected_source_is_known install true
    assert_status 1 selected_source_is_known install false
    assert_status 0 selected_source_is_known update false
    assert_status 0 selected_source_is_known remove false
    assert_status 0 codex_source_is_usable install true
    assert_status 1 codex_source_is_usable install false
    assert_status 1 codex_source_is_usable update false
    assert_status 0 codex_source_is_usable remove false
    # Stale Codex entry facts: source exists, owned link, receipt exists.
    assert_status 0 include_stale_codex_entry profiles false true false
    assert_status 0 include_stale_codex_entry agents false false true
    assert_status 1 include_stale_codex_entry agents true true true
    assert_status 1 include_stale_codex_entry agents false false false
    assert_status 1 include_stale_codex_entry profiles false false true

    # When/Then: ownership requires the exact recorded source and installed digest.
    expected_source='/checkout directory/clients/codex/agents/reviewer.toml'
    foreign_source='/other checkout/clients/codex/agents/reviewer.toml'
    assert_status 0 link_is_owned "$expected_source" "$expected_source"
    assert_status 1 link_is_owned "$expected_source" "$foreign_source"
    assert_status 0 copy_is_owned "$expected_source" installed-digest "$expected_source" installed-digest
    assert_status 1 copy_is_owned "$expected_source" installed-digest "$foreign_source" installed-digest
    assert_status 1 copy_is_owned "$expected_source" installed-digest "$expected_source" earlier-digest

    # When/Then: link actions follow the operation, source availability, destination
    # existence and link ownership, in that argument order.
    assert_action create decide_link_action install true false false
    assert_action ok_link decide_link_action install true true true
    assert_action conflict_link decide_link_action update true true false
    assert_action none decide_link_action install false true true
    assert_action remove decide_link_action update false true true
    assert_action remove decide_link_action remove true true true
    assert_action keep_link decide_link_action remove true true false
    assert_action none decide_link_action remove true false false

    # When/Then: copy actions follow the operation, source availability, destination
    # and receipt existence, link and copy ownership, and whether source bytes match.
    assert_action create_copy decide_copy_action install true false false false false false
    assert_action migrate_copy decide_copy_action update true true false true false false
    assert_action ok_copy decide_copy_action install true true true false true true
    assert_action refresh_copy decide_copy_action update true true true false true false
    assert_action keep_stale_copy decide_copy_action install true true true false true false
    assert_action conflict_copy decide_copy_action install true true false false false false
    assert_action conflict_copy decide_copy_action update true true true true false true
    assert_action conflict_copy decide_copy_action update true false true false false false
    assert_action none decide_copy_action install false true true false true true
    assert_action delete_copy decide_copy_action update false true true false true false
    assert_action remove decide_copy_action remove true true false true false false
    assert_action keep_copy decide_copy_action remove true true true true false false
    assert_action keep_copy decide_copy_action remove true false true false false false
    assert_action none decide_copy_action remove true false false false false false

    # When/Then: the procedure inventory uses relative paths and retired links are specific to deliver-task.
    assert_status 0 skill_member_is_publishable SKILL.md
    assert_status 0 skill_member_is_publishable agents/openai.yaml
    assert_status 0 skill_member_is_publishable references/task-plan.md
    assert_status 1 skill_member_is_publishable run.sh
    assert_status 1 skill_member_is_publishable state.py
    assert_status 1 skill_member_is_publishable execution.py
    assert_status 1 skill_member_is_publishable loop.py
    assert_status 0 skill_member_is_retired deliver-task run.sh
    assert_status 1 skill_member_is_retired define-task run.sh
    assert_status 1 skill_member_is_retired deliver-task other.py
    assert_status 1 skill_member_is_publishable other.py
    assert_status 1 skill_member_is_publishable AGENTS.md
    assert_status 1 skill_member_is_publishable references/AGENTS.md
    assert_status 1 skill_member_is_publishable references/archive/old.md
    assert_status 1 skill_member_is_publishable agents/other.yaml

    # When/Then: a skill directory action depends on operation, source availability,
    # destination kind and exact legacy ownership.
    assert_action create_directory decide_skill_directory_action install true missing false
    assert_action scan_directory decide_skill_directory_action update true directory false
    assert_action migration_required decide_skill_directory_action install true symlink true
    assert_action migrate_skill decide_skill_directory_action update true symlink true
    assert_action conflict_link decide_skill_directory_action update true symlink false
    assert_action remove decide_skill_directory_action update false symlink true
    assert_action remove decide_skill_directory_action remove true symlink true
    assert_action keep_link decide_skill_directory_action remove true symlink false
    assert_action scan_directory decide_skill_directory_action remove true directory false
)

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
    run_command install skill implement-change --apply
)
# Then: both clients can reach standalone procedures and the shared rule.
assert_link "$user_dir/.ai/rules/architecture.md" "$fixture/rules/architecture.md"
assert_skill_entry define-task
assert_skill_entry implement-change
assert_absent "$fixture/ai-runner"
assert_absent "$fixture/bin/ai-runner"

start_case install_all
# Given: the checkout has runtime and maintainer files side by side.
cp -R "$repo/documentation" "$repo/bin" "$fixture/"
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
for name in ai-runner deliver-task design-test-cases explore-architecture resolve-conflict review-change verify-change; do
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

for command in install update; do
    start_case "codex_migration_$command"
    # Given: the old installer linked this checkout's role.
    mkdir -p "$codex_dir/agents"
    source_role=$fixture/clients/codex/agents/eval-runner.toml
    agent=$codex_dir/agents/eval-runner.toml
    ln -s "$source_role" "$agent"
    # When: previewing migration.
    run_command "$command" codex
    # Then: the old link and source are untouched until explicitly applied.
    assert_link "$agent" "$source_role"
    assert_absent "$agent.ai-config"
    run_command "$command" codex --apply
    assert_agent eval-runner
    cmp "$source_role" "$repo/clients/codex/agents/eval-runner.toml"
done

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
# Then: only the old owned link disappears.
assert_no_agent obsolete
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

for command in install update; do
    start_case "codex_manifest_migration_$command"
    # Given: the previous installer linked the manifest inside a regular skill directory.
    run_command install skill define-task --apply
    manifest=$user_dir/.agents/skills/define-task/SKILL.md
    source=$fixture/skills/define-task/SKILL.md
    rm "$manifest" "$manifest.ai-config"
    ln -s "$source" "$manifest"
    # When: migration is previewed.
    run_command "$command" skill define-task
    # Then: migration is planned for the Codex manifest alone, without changing its link.
    grep -F 'MIGRATE:' "$output" | grep -Fq "$manifest"
    assert_link "$manifest" "$source"
    assert_absent "$manifest.ai-config"
    # When: the command is applied.
    run_command "$command" skill define-task --apply
    # Then: the Codex manifest becomes a wrapper and the source and other links are intact.
    assert_skill_entry define-task
    cmp <(skill_frontmatter "$source") <(skill_frontmatter "$manifest")
    cmp "$repo/skills/define-task/SKILL.md" "$source"
    assert_link "${manifest%/*}/agents/openai.yaml" "${source%/*}/agents/openai.yaml"
    assert_link "${manifest%/*}/references/task-plan.md" "${source%/*}/references/task-plan.md"
done

start_case legacy_skill_migration
# Given: both clients have exact checkout links for two skills.
link_legacy_skill define-task
link_legacy_skill implement-change
printf '# New maintainer guidance\n' >"$fixture/skills/define-task/AGENTS.md"
for client in .agents .claude; do
    [ -f "$user_dir/$client/skills/define-task/AGENTS.md" ]
done
# When: install is applied and update is previewed for one skill.
expect_failure install skill define-task --apply
grep -Fq 'update.sh' "$output"
grep -Fq -- '--apply' "$output"
assert_legacy_skill define-task
run_command update skill define-task
# Then: preview reports each migration and preserves both clients' old links.
for client in .agents .claude; do
    grep -F 'MIGRATE:' "$output" | grep -Fq "$user_dir/$client/skills/define-task"
done
grep -q 'Preview only' "$output"
assert_legacy_skill define-task
assert_legacy_skill implement-change
# When: the same update is applied to the selected skill.
run_command update skill define-task --apply
# Then: both clients have only its runtime files and the unselected skill stays linked.
assert_skill_entry define-task
assert_legacy_skill implement-change
for client in .agents .claude; do
    installed=$user_dir/$client/skills/define-task
    assert_link "$installed/agents/openai.yaml" "$fixture/skills/define-task/agents/openai.yaml"
    assert_link "$installed/references/task-plan.md" "$fixture/skills/define-task/references/task-plan.md"
    assert_absent "$installed/AGENTS.md"
done
assert_absent "$user_dir/.ai"
[ -f "$fixture/skills/define-task/AGENTS.md" ]
# When: update is repeated.
run_command update skill define-task --apply
# Then: there is no further migration or file change.
assert_no_planned_changes

start_case legacy_skill_migration_all
# Given: two usable legacy skills and one dangling link to a removed source.
link_legacy_skill define-task
link_legacy_skill implement-change
link_legacy_skill retired-skill
# When: all updates are previewed.
run_command update all
# Then: existing and dangling links are left in place.
grep -q 'Preview only' "$output"
assert_legacy_skill define-task
assert_legacy_skill implement-change
assert_legacy_skill retired-skill
assert_absent "$user_dir/.ai"
# When: all updates are applied.
run_command update all --apply
# Then: both skills migrate and the owned stale links disappear.
assert_skill_entry define-task
assert_skill_entry implement-change
assert_absent "$user_dir/.agents/skills/retired-skill"
assert_absent "$user_dir/.claude/skills/retired-skill"
assert_link "$codex_dir/AGENTS.md" "$fixture/rules/collaboration.md"
run_command update all --apply
assert_no_planned_changes

start_case remove_legacy_skill
# Given: both clients have a legacy link for an existing skill.
link_legacy_skill define-task
# When: removal is previewed then applied.
run_command remove skill define-task
assert_legacy_skill define-task
run_command remove skill define-task --apply
# Then: only the legacy links disappear.
assert_absent "$user_dir/.agents/skills/define-task"
assert_absent "$user_dir/.claude/skills/define-task"
cmp "$fixture/skills/define-task/SKILL.md" "$repo/skills/define-task/SKILL.md"

start_case legacy_skill_migration_conflict
# Given: the Codex-facing link is owned but Claude's link has a different spelling.
link_legacy_skill define-task
destination=$user_dir/.claude/skills/define-task
rm "$destination"
alias_path=../../../checkout\ directory/skills/define-task
ln -s "$alias_path" "$destination"
[ -f "$destination/SKILL.md" ]
# When: updates would migrate or replace these links.
expect_failure update skill define-task --apply
# Then: preflight detects the conflict before either destination changes.
assert_link "$user_dir/.agents/skills/define-task" "$fixture/skills/define-task"
assert_link "$destination" "$alias_path"
# When: removal is applied.
run_command remove skill define-task --apply
# Then: only the exact checkout link is removed.
assert_absent "$user_dir/.agents/skills/define-task"
assert_link "$destination" "$alias_path"
cmp "$fixture/skills/define-task/SKILL.md" "$repo/skills/define-task/SKILL.md"

start_case legacy_skill_link_trailing_newline
# Given: Claude's link payload differs from the exact checkout path by one byte.
link_legacy_skill define-task
destination=$user_dir/.claude/skills/define-task
foreign_target=$fixture/skills/define-task$'\n'
rm "$destination"
ln -s "$foreign_target" "$destination"
# When: the skill is selected for update.
expect_failure update skill define-task --apply
# Then: preflight preserves the foreign link and the other client's owned link.
assert_link "$destination" "$foreign_target"
assert_link "$user_dir/.agents/skills/define-task" "$fixture/skills/define-task"
# When: the same skill is removed.
run_command remove skill define-task --apply
# Then: only the owned link is removed.
assert_absent "$user_dir/.agents/skills/define-task"
assert_link "$destination" "$foreign_target"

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

start_case custom_codex_directory
# Given: Codex instructions have an explicitly selected location with spaces.
custom_codex_dir=$temp_dir/custom\ codex
# When: installation uses that location.
run_command install --apply --codex-home "$custom_codex_dir"
# Then: the custom entrypoint exists and the default location stays absent.
assert_link "$custom_codex_dir/AGENTS.md" "$fixture/rules/collaboration.md"
assert_absent "$codex_dir"
# When: removal uses the same location.
run_command remove --apply --codex-home "$custom_codex_dir"
# Then: the custom entrypoint is removed.
assert_absent "$custom_codex_dir/AGENTS.md"

start_case codex_environment
# Given: CODEX_HOME selects a custom instruction location.
custom_codex_dir=$temp_dir/environment\ codex
# When: installation runs without an explicit --codex-home override.
CODEX_HOME="$custom_codex_dir" /bin/bash "$fixture/install.sh" --home "$user_dir" --apply >"$output" 2>&1
# Then: CODEX_HOME is used and the default location stays absent.
assert_link "$custom_codex_dir/AGENTS.md" "$fixture/rules/collaboration.md"
assert_absent "$codex_dir"

start_case explicit_codex_overrides_environment
# When: an explicit --codex-home is supplied alongside a different CODEX_HOME.
CODEX_HOME="$temp_dir/unused-codex" run_command install --apply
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
    echo 'Sent TERM after unlinking the legacy skill' >&2
    exit 0
fi
exec /bin/rm "$@"
MOCK
chmod +x "$mock_bin/ln" "$mock_bin/mv" "$mock_bin/rm"

start_case retired_delivery_runtime
# Given: both clients hold exact checkout links to the old runtime, with user content nearby.
run_command install skill deliver-task --apply
runtime_members=(run.sh state.py execution.py loop.py)
foreign_dir=$temp_dir/foreign
mkdir "$foreign_dir"
printf 'Personal target\n' >"$foreign_dir/runtime"
for client in .agents .claude; do
    directory=$user_dir/$client/skills/deliver-task
    for member in "${runtime_members[@]}"; do
        ln -s "$fixture/skills/deliver-task/$member" "$directory/$member"
    done
done
codex_skill=$user_dir/.agents/skills/deliver-task
claude_skill=$user_dir/.claude/skills/deliver-task
rm "$codex_skill/execution.py" "$claude_skill/loop.py"
ln -s "$foreign_dir/runtime" "$codex_skill/execution.py"
printf 'Personal file\n' >"$claude_skill/loop.py"
ln -s "$fixture/skills/deliver-task/user.py" "$codex_skill/user.py"
assert_absent "$fixture/skills/deliver-task/state.py"

# When: install is repeated and update is only previewed.
run_command install skill deliver-task --apply
assert_link "$codex_skill/run.sh" "$fixture/skills/deliver-task/run.sh"
run_command update skill deliver-task
# Then: preview describes removal and changes no links.
grep -Fq "REMOVE: $codex_skill/run.sh -> $fixture/skills/deliver-task/run.sh" "$output"
assert_link "$codex_skill/run.sh" "$fixture/skills/deliver-task/run.sh"

# When: a failure removes one owned entry and then stops the lifecycle.
PATH="$mock_bin:$PATH" FAIL_REMOVE="$codex_skill/state.py" expect_failure update skill deliver-task --apply
# Then: the earlier dangling link is restored with its original target.
grep -Fq "Rollback attempted" "$output"
assert_link "$codex_skill/run.sh" "$fixture/skills/deliver-task/run.sh"
assert_link "$codex_skill/state.py" "$fixture/skills/deliver-task/state.py"

# When: update is applied without the injected failure, and a remaining stale entry is removed explicitly.
run_command update skill deliver-task --apply
ln -s "$fixture/skills/deliver-task/state.py" "$claude_skill/state.py"
run_command remove skill deliver-task
assert_link "$claude_skill/state.py" "$fixture/skills/deliver-task/state.py"
run_command remove skill deliver-task --apply
# Then: only exact retired links and the installed procedure entries are removed.
for member in run.sh state.py loop.py; do assert_absent "$codex_skill/$member"; done
for member in run.sh state.py execution.py; do assert_absent "$claude_skill/$member"; done
assert_link "$codex_skill/execution.py" "$foreign_dir/runtime"
assert_link "$codex_skill/user.py" "$fixture/skills/deliver-task/user.py"
grep -Fxq 'Personal target' "$foreign_dir/runtime"
grep -Fxq 'Personal file' "$claude_skill/loop.py"
assert_absent "$codex_skill/SKILL.md"
assert_absent "$claude_skill/SKILL.md"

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

start_case rollback_skill_migration
# Given: both clients still link to the checkout's skill directory.
link_legacy_skill define-task
cp -R "$fixture/skills/define-task" "$temp_dir/original-skill"
for destination in "$user_dir/.agents/skills/define-task/SKILL.md.ai-config" \
    "$user_dir/.claude/skills/define-task/SKILL.md"; do
    # When: publishing the Codex receipt or creating a later Claude link fails.
    PATH="$mock_bin:$PATH" FAIL_LINK="$destination" expect_failure update skill define-task --apply
    # Then: both legacy links are restored and the checkout is unchanged.
    grep -q 'Simulated link creation failure' "$output"
    grep -q 'Rollback attempted' "$output"
    assert_legacy_skill define-task
    diff -r "$fixture/skills/define-task" "$temp_dir/original-skill"
done
# When: the update is retried after the failure clears.
run_command update skill define-task --apply
# Then: both legacy links migrate successfully.
assert_skill_entry define-task

start_case rollback_cancelled_skill_migration
# Given: both clients still link to the checkout's skill directory.
link_legacy_skill define-task
# When: cancellation arrives after unlinking the first legacy directory.
destination=$user_dir/.agents/skills/define-task
if PATH="$mock_bin:$PATH" TERM_AFTER_REMOVE="$destination" INSTALLER_PID_FILE="$temp_dir/installer-pid" \
    /bin/bash -c 'printf "%s\n" "$$" >"$INSTALLER_PID_FILE"; exec /bin/bash "$@"' bash \
        "$fixture/update.sh" --home "$user_dir" --codex-home "$codex_dir" skill define-task --apply >"$output" 2>&1; then
    echo 'Expected cancellation to fail the migration.' >&2
    exit 1
fi
# Then: the installer reports rollback and preserves both original links.
grep -q 'Sent TERM after unlinking the legacy skill' "$output"
grep -q 'Rollback attempted' "$output"
assert_legacy_skill define-task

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
# Given: a migrated link, a refreshed copy and a new role would precede a profile link.
run_command install codex --apply
source_role=$fixture/clients/codex/agents/implementer.toml
agent=$codex_dir/agents/implementer.toml
rm "$agent" "$agent.ai-config" "$codex_dir/review.config.toml"
ln -s "$source_role" "$agent"
cp "$codex_dir/agents/planner.toml.ai-config" "$temp_dir/old-planner-receipt"
printf '\n# Refresh\n' >>"$fixture/clients/codex/agents/planner.toml"
printf 'name = "new-role"\n' >"$fixture/clients/codex/agents/new-role.toml"
# When: the later profile link fails.
PATH="$mock_bin:$PATH" FAIL_LINK="$codex_dir/review.config.toml" expect_failure update codex --apply
# Then: the original link and copy return and the new pair is gone.
assert_link "$agent" "$source_role"
assert_absent "$agent.ai-config"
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

echo 'All installer decision, dependency, lifecycle and reference checks passed.'
