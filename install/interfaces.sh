# CLI arguments, lifecycle orchestration and user-facing messages.
source "$(dirname -- "${BASH_SOURCE[0]}")/domain.sh"
source "$(dirname -- "${BASH_SOURCE[0]}")/infrastructure.sh"

usage() {
    echo "Usage: bash $operation.sh [all | skill NAME | rule NAME | codex] [--apply] [--home PATH] [--codex-home PATH]"
    echo 'all selects the shared package. Select codex separately for its agents and profiles.'
    echo 'Preview by default. Add --apply to make changes. Empty directories are preserved.'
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

add_skill() {
    local name=$1 source available=false
    case " $seen_skills " in *" $name "*) return ;; esac
    seen_skills="$seen_skills $name"
    source=$repo/skills/$name
    if active_file "$source/SKILL.md"; then available=true; else echo "SKIP: Missing or empty skill: $name"; fi
    add_entry "$source" "$user_dir/.agents/skills/$name" "$available"
    add_entry "$source" "$user_dir/.claude/skills/$name" "$available"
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
    local path name directory present=false available
    local seen_rules= seen_skills=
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
    local source=$1 destination=$2 available=$3 kind=$4
    local destination_exists=false link_owned=false receipt_exists=false agent_owned=false source_matches=false
    exists "$destination" && destination_exists=true
    owned_link "$source" "$destination" && link_owned=true
    if [ "$kind" = agents ]; then
        exists "$destination.ai-config" && receipt_exists=true
        if { removing_entry "$operation" "$available" || [ "$available" = true ]; } &&
           owned_agent "$source" "$destination"; then
            agent_owned=true
            if ! removing_entry "$operation" "$available" && same_contents "$source" "$destination"; then
                source_matches=true
            fi
        fi
        decide_agent_action "$operation" "$available" "$destination_exists" "$receipt_exists" \
            "$link_owned" "$agent_owned" "$source_matches"
    else
        decide_link_action "$operation" "$available" "$destination_exists" "$link_owned"
    fi
}

plan_entries() {
    local i source destination receipt outcome action parent override_present conflicts=false
    for i in "${!sources[@]}"; do
        source=${sources[$i]}; destination=${destinations[$i]}; receipt=$destination.ai-config
        outcome=$(entry_outcome "$source" "$destination" "${wanted[$i]}" "${kinds[$i]}")
        action=none
        case "$outcome" in
            create) action=create; echo "LINK: $destination -> $source" ;;
            remove) action=remove; echo "REMOVE: $destination -> $source" ;;
            keep_link) echo "KEEP: Not owned by this checkout: $destination" ;;
            ok_link) echo "OK: $destination -> $source" ;;
            conflict_link) conflicts=true; echo "CONFLICT: Existing path would be replaced: $destination" ;;
            copy_agent) action=copy_agent; echo "COPY: $source -> $destination and $receipt" ;;
            migrate_agent) action=migrate_agent; echo "MIGRATE: $destination to a regular file with $receipt" ;;
            delete_agent) action=delete_agent; echo "REMOVE: $destination and $receipt" ;;
            refresh_agent) action=refresh_agent; echo "UPDATE: $destination and $receipt" ;;
            keep_agent) echo "KEEP: Modified or unmanaged agent: $destination" ;;
            ok_agent) echo "OK: $destination" ;;
            keep_stale_agent) echo "KEEP: Run update.sh codex to refresh $destination" ;;
            conflict_agent) conflicts=true; echo "CONFLICT: Modified or unmanaged agent or receipt: $destination, $receipt" ;;
        esac
        actions+=("$action")
        if [ "$action" != none ] && parent=$(unusable_parent "$destination"); then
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
    trap - INT TERM
    rollback_files
    for ((n=${#changed[@]}-1; n>=0; n--)); do
        index=${changed[$n]}; destination=${destinations[$index]}
        case "${rollback_failures[$index]}" in
            restore_agent) echo "Could not restore $destination. Inspect $stage/$index.old and its receipt." >&2 ;;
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
    local i source destination stage=
    local -a changed=() new_digests=()
    trap 'rollback; exit 1' INT TERM
    for i in "${!sources[@]}"; do
        source=${sources[$i]}; destination=${destinations[$i]}
        case "${actions[$i]}" in
            *_agent)
                prepare_agent_stage || { rollback; fail "Could not prepare agent directory: $codex_dir/agents"; }
                changed+=("$i")
                if ! apply_agent "$i" "$source" "$destination" "${actions[$i]}"; then
                    rollback; fail "Could not apply agent change: $destination"
                fi
                continue ;;
            create)
                if ! create_link "$source" "$destination"; then
                    rollback; fail "Could not create link: $destination"
                fi ;;
            remove)
                if ! remove_link "$source" "$destination"; then
                    rollback; fail "Could not remove owned link: $destination"
                fi ;;
            none) continue ;;
        esac
        changed+=("$i")
    done
    trap - INT TERM
    clean_stage
}

installer_main() {
    local operation=$1
    shift
    local apply=false selection=all selected_name= user_dir=$HOME codex_dir=${CODEX_HOME:-}
    local repo library
    # Bash 3.2 functions share the current plan through these locally scoped arrays.
    local -a sources=() destinations=() wanted=() kinds=() actions=()
    parse_args "$@"
    repo=$(checkout_root)
    library=$user_dir/.ai
    check_package_directories
    shopt -s nullglob
    collect_entries
    plan_entries
    if ! $apply; then echo 'Preview only. Run with --apply to make these changes.'; return 0; fi
    apply_entries
    echo "Completed $operation. Start new client sessions to verify discovery."
}
