# Installer decisions on supplied facts. Boolean facts are true or false.

valid_name() {
    case "$1" in ''|-*|*[!a-z0-9-]*) return 1 ;; esac
}

include_shared_model_settings() {
    [ "$1" = all ] || { [ "$1" = rule ] && [ "$2" = review ]; }
}

include_stale_codex_entry() {
    local kind=$1 source_exists=$2 owned_link=$3 receipt_exists=$4
    [ "$source_exists" = false ] &&
        { [ "$owned_link" = true ] || { [ "$kind" = agents ] && [ "$receipt_exists" = true ]; }; }
}

selected_source_is_known() {
    [ "$1" != install ] || [ "$2" = true ]
}

codex_source_is_usable() {
    [ "$1" = remove ] || [ "$2" = true ]
}

protected_directory_conflict() {
    case "$1" in
        symlink) printf '%s\n' symlink ;;
        other) printf '%s\n' not_directory ;;
    esac
}

override_blocks_entry() {
    [ "$1" != remove ] && [ "$2" = true ] && [ "$3" = true ]
}

link_is_owned() {
    [ "$1" = "$2" ]
}

copy_is_owned() {
    local expected_source=$1 actual_digest=$2 recorded_source=$3 recorded_digest=$4
    [ "$expected_source" = "$recorded_source" ] && [ "$actual_digest" = "$recorded_digest" ]
}

removing_entry() {
    [ "$1" = remove ] || { [ "$1" = update ] && [ "$2" = false ]; }
}

decide_link_action() {
    local operation=$1 available=$2 destination_exists=$3 owned_link=$4 outcome=none
    if removing_entry "$operation" "$available"; then
        if [ "$owned_link" = true ]; then
            outcome=remove
        elif [ "$destination_exists" = true ]; then
            outcome=keep_link
        fi
    elif [ "$available" = true ]; then
        if [ "$owned_link" = true ]; then
            outcome=ok_link
        elif [ "$destination_exists" = true ]; then
            outcome=conflict_link
        else
            outcome=create
        fi
    fi
    printf '%s\n' "$outcome"
}

decide_copy_action() {
    local operation=$1 available=$2 destination_exists=$3 receipt_exists=$4
    local owned_link=$5 owned_copy=$6 source_matches=$7 outcome=none
    if removing_entry "$operation" "$available"; then
        if [ "$owned_copy" = true ]; then
            outcome=delete_copy
        elif [ "$owned_link" = true ] && [ "$receipt_exists" = false ]; then
            outcome=remove
        elif [ "$destination_exists" = true ] || [ "$receipt_exists" = true ]; then
            outcome=keep_copy
        fi
    elif [ "$available" = true ]; then
        if [ "$destination_exists" = false ] && [ "$receipt_exists" = false ]; then
            outcome=create_copy
        elif [ "$owned_link" = true ] && [ "$receipt_exists" = false ]; then
            outcome=migrate_copy
        elif [ "$owned_copy" = true ]; then
            if [ "$source_matches" = true ]; then
                outcome=ok_copy
            elif [ "$operation" = update ]; then
                outcome=refresh_copy
            else
                outcome=keep_stale_copy
            fi
        else
            outcome=conflict_copy
        fi
    fi
    printf '%s\n' "$outcome"
}

skill_member_is_publishable() {
    case "$1" in
        references/AGENTS.md|references/*/*) return 1 ;;
        SKILL.md|agents/openai.yaml|references/*.md) return 0 ;;
        *) return 1 ;;
    esac
}

skill_member_is_retired() {
    case "$1:$2" in
        deliver-task:run.sh|deliver-task:state.py|deliver-task:execution.py|deliver-task:loop.py) return 0 ;;
        *) return 1 ;;
    esac
}

decide_skill_directory_action() {
    local operation=$1 available=$2 kind=$3 owned_legacy=$4
    if removing_entry "$operation" "$available"; then
        if [ "$owned_legacy" = true ]; then
            printf '%s\n' remove
        elif [ "$kind" = directory ]; then
            printf '%s\n' scan_directory
        elif [ "$kind" != missing ]; then
            printf '%s\n' keep_link
        fi
    elif [ "$available" = true ]; then
        case "$kind:$owned_legacy:$operation" in
            directory:*) printf '%s\n' scan_directory ;;
            missing:*) printf '%s\n' create_directory ;;
            symlink:true:update) printf '%s\n' migrate_skill ;;
            symlink:true:install) printf '%s\n' migration_required ;;
            *) printf '%s\n' conflict_link ;;
        esac
    fi
}
