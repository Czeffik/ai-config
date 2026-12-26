# CLI arguments, lifecycle orchestration and user-facing messages.
source "$(dirname -- "${BASH_SOURCE[0]}")/domain.sh"
source "$(dirname -- "${BASH_SOURCE[0]}")/infrastructure.sh"

usage() {
    echo "Usage: bash $operation.sh [all | skill NAME | rule NAME | codex] [--apply] [--home PATH] [--codex-home PATH]"
    echo 'all selects the shared package. Select codex separately for its agents and profiles.'
    echo 'Preview by default. Add --apply to make changes.'
}

fail() { echo "ERROR: $*" >&2; exit 1; }

parse_args() {
    local selection_set=false
    while [ "$#" -gt 0 ]; do
        case "$1" in
            --apply) apply=true; shift ;;
            --home|--codex-home)
                [ "$#" -ge 2 ] && [ -n "$2" ] || fail "$1 requires a path."
                case "$1" in --home) user_dir=$2 ;; --codex-home) codex_dir=$2 ;; esac
                shift 2 ;;
            all|skill|rule|codex)
                ! $selection_set || fail 'Choose only one selector.'
                selection=$1; selection_set=true; shift
                if [ "$selection" = skill ] || [ "$selection" = rule ]; then
                    [ "$#" -gt 0 ] || fail "$selection requires a name."
                    selected_name=$1; shift
                    [ "$selection" != rule ] || selected_name=${selected_name%.md}
                    valid_name "$selected_name" || fail "Invalid $selection name: $selected_name"
                fi ;;
            --help|-h) usage; exit 0 ;;
            *) usage >&2; fail "Unknown argument: $1" ;;
        esac
    done
    case "$user_dir" in /*) ;; *) user_dir=$PWD/$user_dir ;; esac
    while [ "$user_dir" != / ] && [[ "$user_dir" = */ ]]; do user_dir=${user_dir%/}; done
    codex_dir=${codex_dir:-$user_dir/.codex}
    case "$codex_dir" in /*) ;; *) codex_dir=$PWD/$codex_dir ;; esac
}

check_package_directories() {
    local directory conflict
    local -a directories
    if [ "$selection" = codex ]; then
        case "$repo" in *$'\n'*) fail 'A Codex agent source path cannot contain a newline.' ;; esac
        directories=("$codex_dir/agents")
    else
        directories=("$library" "$library/rules" "$library/config")
        case "$selection:$repo" in
            all:*$'\n'*|skill:*$'\n'*) fail 'A Codex skill source path cannot contain a newline.' ;;
        esac
    fi
    for directory in "${directories[@]}"; do
        conflict=$(protected_directory_conflict "$(path_kind "$directory")")
        case "$conflict" in
            symlink) fail "Directory is a symlink: $directory. Preserve it and migrate deliberately before running this command." ;;
            not_directory) fail "Path is not a directory: $directory" ;;
        esac
    done
}

add_entry() {
    sources+=("$1"); destinations+=("$2"); wanted+=("$3"); kinds+=("${4:-link}")
    outcomes+=("${5:-}"); legacy_roots+=("${6:-}")
}

add_rule() {
    local name=$1 source available=false
    case " $seen_rules " in *" $name "*) return ;; esac
    seen_rules="$seen_rules $name"
    source=$repo/rules/$name.md
    if active_file "$source"; then available=true; else echo "SKIP: Missing or empty rule: $name"; fi
    add_entry "$source" "$library/rules/$name.md" "$available"
    if [ "$name" = collaboration ]; then
        add_entry "$source" "$codex_dir/AGENTS.md" "$available"
        add_entry "$source" "$user_dir/.claude/CLAUDE.md" "$available"
    fi
}

add_skill_members() {
    local source=$1 destination=$2 folder=$3 available=$4 legacy=$5 client=$6
    local source_folder=$source${folder:+/$folder} target_folder=$destination${folder:+/$folder}
    local name=${source##*/} path member kind desired=false target_kind=missing
    if [ -z "$legacy" ]; then target_kind=$(path_kind "$target_folder"); fi

    if [ "$operation" != remove ] && [ "$available" = true ] &&
       [ "$(path_kind "$source_folder")" = directory ]; then
        while IFS= read -r -d '' path; do
            member=${path#"$source/"}
            skill_member_is_publishable "$member" && regular_file "$path" || continue
            if ! $desired && [ -n "$folder" ]; then
                case "$target_kind" in
                    missing) add_entry "$source_folder" "$target_folder" true skill_dir create_directory "$legacy" ;;
                    directory) ;;
                    *) add_entry "$source_folder" "$target_folder" true skill_dir conflict_link; return ;;
                esac
            fi
            desired=true
            kind=skill_file
            if [ "$client:$member" = codex:SKILL.md ]; then kind=skill_copy; fi
            add_entry "$path" "$destination/$member" true "$kind" '' "$legacy"
        done < <(discover_skill_members "$source" "$folder")
    fi

    if [ "$operation" = install ] || [ "$target_kind" != directory ]; then return; fi
    while IFS= read -r -d '' path; do
        member=${path#"$destination/"}
        if skill_member_is_retired "$name" "$member"; then
            if owned_link "$source/$member" "$path"; then
                add_entry "$source/$member" "$path" false skill_file
            fi
            continue
        fi
        skill_member_is_publishable "$member" || continue
        if [ "$operation" = update ] && [ "$available" = true ] &&
           [ "$(path_kind "$source_folder")" = directory ] && regular_file "$source/$member"; then
            continue
        fi
        if [ "$client:$member" = codex:SKILL.md ]; then
            if exists "$path" || exists "$path.ai-config"; then
                add_entry "$source/$member" "$path" false skill_copy
            fi
        elif owned_link "$source/$member" "$path"; then
            add_entry "$source/$member" "$path" false skill_file
        fi
    done < <(discover_skill_members "$destination" "$folder")
}

add_skill_client() {
    local source=$1 destination=$2 available=$3 client=$4 directory_action owned_legacy=false legacy= folder
    owned_link "$source" "$destination" && owned_legacy=true
    directory_action=$(decide_skill_directory_action "$operation" "$available" \
        "$(path_kind "$destination")" "$owned_legacy")
    case "$directory_action" in
        migrate_skill)
            legacy=$destination
            add_entry "$source" "$destination" "$available" skill_dir migrate_skill
            add_entry "$source" "$destination" "$available" skill_dir create_directory ;;
        create_directory) add_entry "$source" "$destination" "$available" skill_dir create_directory ;;
        scan_directory) ;;
        '') return ;;
        *) add_entry "$source" "$destination" "$available" skill_dir "$directory_action"; return ;;
    esac

    for folder in '' agents references; do
        add_skill_members "$source" "$destination" "$folder" "$available" "$legacy" "$client"
    done
}

add_skill() {
    local name=$1 source=$repo/skills/$1 available=false
    case " $seen_skills " in *" $name "*) return ;; esac
    seen_skills="$seen_skills $name"
    if usable_skill_source "$source"; then
        available=true
        if [ "$operation" != remove ] && ! skill_frontmatter "$source/SKILL.md" >/dev/null; then
            fail "Missing YAML frontmatter delimiters: $source/SKILL.md"
        fi
    else
        echo "SKIP: Missing or empty skill: $name"
    fi
    add_skill_client "$source" "$user_dir/.agents/skills/$name" "$available" codex
    add_skill_client "$source" "$user_dir/.claude/skills/$name" "$available" claude
}

add_codex_files() {
    local kind=$1 target=$2 suffix=$3 folder=$repo/clients/codex/$1
    local path filename source available link_owned receipt_exists
    while IFS= read -r -d '' path; do
        filename=${path##*/}
        valid_name "${filename%"$suffix"}" || continue
        available=false
        if [ "$operation" != remove ] && active_file "$path"; then available=true; fi
        codex_source_is_usable "$operation" "$available" || fail "Missing or empty Codex configuration: $path"
        add_entry "$path" "$target/$filename" true "$kind"
    done < <(discover_codex_files "$folder" "$suffix")

    # Include old roles and profiles when their source disappears.
    while IFS= read -r -d '' path; do
        filename=${path##*/}
        valid_name "${filename%"$suffix"}" || continue
        source=$folder/$filename
        if exists "$source"; then continue; fi
        link_owned=false; receipt_exists=false
        owned_link "$source" "$path" && link_owned=true
        exists "$path.ai-config" && receipt_exists=true
        if include_stale_codex_entry "$kind" false "$link_owned" "$receipt_exists"; then
            add_entry "$source" "$path" false "$kind"
        fi
    done < <(discover_codex_files "$target" "$suffix")
}

collect_entries() {
    local path name directory parent present=false available
    local seen_rules= seen_skills=
    if [ "$selection" = all ] || [ "$selection" = skill ]; then
        for directory in .agents .claude; do
            if parent=$(unusable_skill_parent "$user_dir/$directory/skills/check"); then
                fail "Parent is not a usable directory: $parent"
            fi
        done
    fi
    case "$selection" in
        codex)
            add_codex_files agents "$codex_dir/agents" .toml
            add_codex_files profiles "$codex_dir" .config.toml ;;
        all)
            while IFS= read -r -d '' path; do
                name=${path##*/}; name=${name%.md}
                if valid_name "$name"; then add_rule "$name"; fi
            done < <(discover_rules "$repo" "$library")
            # Include client links even if the collaboration source has been removed.
            add_rule collaboration
            while IFS= read -r -d '' path; do
                directory=${path%/SKILL.md}; name=${directory##*/}
                if valid_name "$name"; then add_skill "$name"; fi
            done < <(discover_skill_sources "$repo")
            while IFS= read -r -d '' path; do
                name=${path##*/}
                if valid_name "$name"; then add_skill "$name"; fi
            done < <(discover_installed_skills "$user_dir") ;;
        rule)
            is_file "$repo/rules/$selected_name.md" && present=true
            selected_source_is_known "$operation" "$present" || fail "Unknown rule: $selected_name"
            add_rule "$selected_name" ;;
        skill)
            is_file "$repo/skills/$selected_name/SKILL.md" && present=true
            selected_source_is_known "$operation" "$present" || fail "Unknown skill: $selected_name"
            add_skill "$selected_name" ;;
    esac
    if include_shared_model_settings "$selection" "$selected_name"; then
        for name in agent-tiers.md models.json; do
            available=false
            active_file "$repo/config/$name" && available=true
            add_entry "$repo/config/$name" "$library/config/$name" "$available"
        done
    fi
}

entry_outcome() {
    local source=$1 destination=$2 available=$3 kind=$4 legacy=$5
    local destination_exists=false link_owned=false receipt_exists=false copy_owned=false source_matches=false
    if [ -z "$legacy" ]; then
        exists "$destination" && destination_exists=true
        owned_link "$source" "$destination" && link_owned=true
    fi
    if [ "$kind" = agents ] || [ "$kind" = skill_copy ]; then
        if [ -z "$legacy" ]; then
            exists "$destination.ai-config" && receipt_exists=true
            if { removing_entry "$operation" "$available" || [ "$available" = true ]; } &&
               owned_copy "$source" "$destination"; then
                copy_owned=true
                if ! removing_entry "$operation" "$available" && copy_matches_source "$kind" "$source" "$destination"; then
                    source_matches=true
                fi
            fi
        fi
        decide_copy_action "$operation" "$available" "$destination_exists" "$receipt_exists" \
            "$link_owned" "$copy_owned" "$source_matches"
    else
        decide_link_action "$operation" "$available" "$destination_exists" "$link_owned"
    fi
}

plan_entries() {
    local i source destination receipt outcome action parent checked_path parent_check override_present conflicts=false
    local kind copy_label refresh_selector
    for i in "${!sources[@]}"; do
        source=${sources[$i]}; destination=${destinations[$i]}; receipt=$destination.ai-config
        kind=${kinds[$i]}
        outcome=${outcomes[$i]}
        if [ -z "$outcome" ]; then
            outcome=$(entry_outcome "$source" "$destination" "${wanted[$i]}" "$kind" "${legacy_roots[$i]}")
        fi
        copy_label=agent; refresh_selector=codex
        if [ "$kind" = skill_copy ]; then
            copy_label='skill wrapper'
            parent=${source%/SKILL.md}
            refresh_selector="skill ${parent##*/}"
        fi
        action=none
        case "$outcome" in
            create) action=create; echo "LINK: $destination -> $source" ;;
            create_directory) action=create_directory; echo "DIRECTORY: $destination" ;;
            migrate_skill) action=migrate_skill; echo "MIGRATE: $destination to a directory of runtime files" ;;
            migration_required) conflicts=true; echo "CONFLICT: Legacy skill link: $destination. Use update.sh --apply to migrate." ;;
            remove) action=remove; echo "REMOVE: $destination -> $source" ;;
            keep_link) echo "KEEP: Not owned by this checkout: $destination" ;;
            ok_link) echo "OK: $destination -> $source" ;;
            conflict_link) conflicts=true; echo "CONFLICT: Existing path would be replaced: $destination" ;;
            create_copy) action=create_copy; echo "COPY: $source -> $destination and $receipt" ;;
            migrate_copy) action=migrate_copy; echo "MIGRATE: $destination to a regular file with $receipt" ;;
            delete_copy) action=delete_copy; echo "REMOVE: $destination and $receipt" ;;
            refresh_copy) action=refresh_copy; echo "UPDATE: $destination and $receipt" ;;
            keep_copy) echo "KEEP: Modified or unmanaged $copy_label: $destination" ;;
            ok_copy) echo "OK: $destination" ;;
            keep_stale_copy) echo "KEEP: Run update.sh $refresh_selector to refresh $destination" ;;
            conflict_copy) conflicts=true; echo "CONFLICT: Modified or unmanaged $copy_label or receipt: $destination, $receipt" ;;
        esac
        actions+=("$action")
        checked_path=${legacy_roots[$i]:-$destination}
        parent_check=unusable_parent
        if [[ "$kind" = skill_* ]]; then parent_check=unusable_skill_parent; fi
        if [ "$action" != none ] && parent=$("$parent_check" "$checked_path"); then
            echo "CONFLICT: Parent is not a usable directory: $parent"
            conflicts=true
        fi
        if [ "$destination" = "$codex_dir/AGENTS.md" ]; then
            override_present=false
            has_content "$codex_dir/AGENTS.override.md" && override_present=true
            if override_blocks_entry "$operation" "${wanted[$i]}" "$override_present"; then
                echo "CONFLICT: Codex override would hide the global rules: $codex_dir/AGENTS.override.md"
                conflicts=true
            fi
        fi
    done
    if $conflicts; then fail 'No changes made. Resolve the conflicts before applying.'; fi
}

clean_stage() {
    discard_stage || fail "Could not clean up temporary files at $stage"
}

rollback() {
    local n index destination keep_stage=false
    local -a rollback_failures=()
    trap '' INT TERM
    rollback_files
    for ((n=${#changed[@]}-1; n>=0; n--)); do
        index=${changed[$n]}; destination=${destinations[$index]}
        case "${rollback_failures[$index]}" in
            restore_copy) echo "Could not restore $destination. Inspect $stage/$index.old and its receipt." >&2 ;;
            remove_link) echo "Could not roll back: $destination" >&2 ;;
            changed_link) echo "Could not roll back changed path: $destination" >&2 ;;
            restore_link) echo "Could not restore: $destination" >&2 ;;
            occupied_link) echo "Could not restore occupied path: $destination" >&2 ;;
        esac
    done
    if ! $keep_stage; then clean_stage; fi
    echo 'Rollback attempted for changed entries. Empty directories may remain.' >&2
}

apply_entries() {
    local i source destination kind link_creator copy_label stage= interrupted=false
    local -a changed=() new_digests=()
    # Finish recording the active change before reacting to an interrupt.
    trap 'interrupted=true' INT TERM
    for i in "${!sources[@]}"; do
        if $interrupted; then break; fi
        source=${sources[$i]}; destination=${destinations[$i]}; kind=${kinds[$i]}
        if [ "${actions[$i]}" = none ]; then continue; fi
        if [[ "$kind" = skill_* ]] && unusable_skill_parent "$destination" >/dev/null; then
            rollback; fail "Parent is not a usable directory: $destination"
        fi
        case "${actions[$i]}" in
            *_copy)
                copy_label=agent
                if [ "$kind" = skill_copy ]; then copy_label='skill wrapper'; fi
                prepare_copy_stage "$kind" || { rollback; fail "Could not prepare $copy_label staging for: $destination"; }
                changed+=("$i")
                if ! apply_copy "$i" "$source" "$destination" "${actions[$i]}" "$kind"; then
                    rollback; fail "Could not apply $copy_label change: $destination"
                fi
                continue ;;
            create_directory)
                if ! create_skill_directory "$destination"; then
                    rollback; fail "Could not create skill directory: $destination"
                fi ;;
            create)
                link_creator=create_link
                if [ "$kind" = skill_file ]; then link_creator=create_skill_link; fi
                if ! "$link_creator" "$source" "$destination"; then
                    rollback; fail "Could not create link: $destination"
                fi ;;
            remove|migrate_skill)
                if ! remove_link "$source" "$destination"; then
                    rollback; fail "Could not remove owned link: $destination"
                fi ;;
        esac
        changed+=("$i")
    done
    trap '' INT TERM
    if $interrupted; then
        rollback; fail 'Interrupted while applying changes.'
    fi
    clean_stage
    trap - INT TERM
}

installer_main() {
    local operation=$1
    shift
    local apply=false selection=all selected_name= user_dir=$HOME codex_dir=${CODEX_HOME:-}
    local repo library
    # Bash 3.2 functions share the current plan through these locally scoped arrays.
    local -a sources=() destinations=() wanted=() kinds=() actions=() outcomes=() legacy_roots=()
    parse_args "$@"
    # Keep path newlines visible to receipt validation.
    repo=$(checkout_root && printf '.')
    repo=${repo%$'\n.'}
    library=$user_dir/.ai
    check_package_directories
    shopt -s nullglob
    collect_entries
    plan_entries
    if ! $apply; then echo 'Preview only. Run with --apply to make these changes.'; return 0; fi
    apply_entries
    echo "Completed $operation. Start new client sessions to verify discovery."
}
