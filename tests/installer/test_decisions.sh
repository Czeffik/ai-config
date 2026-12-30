#!/bin/bash
set -eE -o pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/fixtures.sh"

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
    assert_status 0 include_stale_codex_entry profiles true false
    assert_status 0 include_stale_codex_entry agents false true
    assert_status 1 include_stale_codex_entry agents true false
    assert_status 1 include_stale_codex_entry agents false false
    assert_status 1 include_stale_codex_entry profiles false true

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
    # and receipt existence, copy ownership, and whether source bytes match.
    assert_action create_copy decide_copy_action install true false false false false
    assert_action ok_copy decide_copy_action install true true true true true
    assert_action refresh_copy decide_copy_action update true true true true false
    assert_action keep_stale_copy decide_copy_action install true true true true false
    assert_action conflict_copy decide_copy_action install true true false false false
    assert_action conflict_copy decide_copy_action update true true true false true
    assert_action conflict_copy decide_copy_action update true false true false false
    assert_action none decide_copy_action install false true true true true
    assert_action delete_copy decide_copy_action update false true true true false
    assert_action keep_copy decide_copy_action remove true true false false false
    assert_action keep_copy decide_copy_action remove true true true false false
    assert_action keep_copy decide_copy_action remove true false true false false
    assert_action none decide_copy_action remove true false false false false

    # When/Then: only the current procedure inventory is managed.
    assert_status 0 skill_member_is_publishable SKILL.md
    assert_status 0 skill_member_is_publishable agents/openai.yaml
    assert_status 0 skill_member_is_publishable references/task-plan.md
    assert_status 1 skill_member_is_publishable run.sh
    assert_status 1 skill_member_is_publishable state.py
    assert_status 1 skill_member_is_publishable execution.py
    assert_status 1 skill_member_is_publishable loop.py
    assert_status 1 skill_member_is_publishable other.py
    assert_status 1 skill_member_is_publishable AGENTS.md
    assert_status 1 skill_member_is_publishable references/AGENTS.md
    assert_status 1 skill_member_is_publishable references/archive/old.md
    assert_status 1 skill_member_is_publishable agents/other.yaml

    # When/Then: only a real directory can be scanned for managed entries.
    assert_action create_directory decide_skill_directory_action install true missing
    assert_action scan_directory decide_skill_directory_action update true directory
    assert_action conflict_link decide_skill_directory_action install true symlink
    assert_action conflict_link decide_skill_directory_action update true symlink
    assert_action keep_link decide_skill_directory_action update false symlink
    assert_action keep_link decide_skill_directory_action remove true symlink
    assert_action scan_directory decide_skill_directory_action remove true directory
)
