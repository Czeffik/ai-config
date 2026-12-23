# Filesystem discovery, ownership evidence and reversible mutations.

checkout_root() { cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P; }
path_parent() {
    local parent=${1%/*}
    printf '%s\n' "${parent:-/}"
}
exists() { [ -e "$1" ] || [ -L "$1" ]; }
is_symlink() { [ -L "$1" ]; }
is_directory() { [ -d "$1" ]; }
is_file() { [ -f "$1" ]; }
has_content() { [ -s "$1" ]; }
active_file() { is_file "$1" && grep -q '[^[:space:]]' "$1"; }
regular_file() { is_file "$1" && ! is_symlink "$1"; }
same_contents() { cmp -s "$1" "$2"; }

path_kind() {
    if is_symlink "$1"; then
        printf '%s\n' symlink
    elif is_directory "$1"; then
        printf '%s\n' directory
    elif exists "$1"; then
        printf '%s\n' other
    else
        printf '%s\n' missing
    fi
}

owned_link() {
    local target
    # A sentinel preserves trailing newlines in the target through command substitution.
    is_symlink "$2" && target=$(readlink -n "$2" && printf '.') &&
        link_is_owned "$1" "${target%.}"
}

file_digest() {
    local result
    result=$(shasum -a 256 < "$1") || return 1
    printf '%s\n' "${result%% *}"
}

agent_receipt() { printf '%s\n%s\n' "$1" "$2"; }

owned_agent() {
    local digest receipt=$2.ai-config recorded_source recorded_digest
    regular_file "$2" && regular_file "$receipt" || return 1
    digest=$(file_digest "$2") || return 1
    {
        IFS= read -r recorded_source && IFS= read -r recorded_digest
    } < "$receipt" || return 1
    agent_is_owned "$1" "$digest" "$recorded_source" "$recorded_digest" || return 1
    # Match the entire receipt, including its terminating newline.
    agent_receipt "$1" "$digest" | cmp -s - "$receipt"
}

print_paths() {
    if [ "$#" -gt 0 ]; then printf '%s\0' "$@"; fi
}

discover_rules() { print_paths "$1"/rules/*.md "$2"/rules/*.md; }
discover_skill_sources() { print_paths "$1"/skills/*/SKILL.md; }
discover_installed_skills() { print_paths "$1"/.agents/skills/* "$1"/.claude/skills/*; }
discover_codex_files() { print_paths "$1"/*"$2"; }

# Consult the runtime allowlist after discovering files within a single folder.
discover_skill_members() {
    case "$2" in
        '') print_paths "$1/SKILL.md" "$1/run.sh" "$1/state.py" ;;
        agents) print_paths "$1/agents/openai.yaml" ;;
        references) print_paths "$1"/references/*.md ;;
    esac
}

usable_skill_source() {
    [ "$(path_kind "$1")" = directory ] &&
        regular_file "$1/SKILL.md" && active_file "$1/SKILL.md"
}

# Guard the selected home and every installer-managed component below it.
unusable_skill_parent() {
    local parent=${1%/*}
    while [ -n "$parent" ]; do
        if { [[ "$parent" = "$user_dir" || "$parent" = "$user_dir/"* ]] && is_symlink "$parent"; } ||
           { exists "$parent" && ! is_directory "$parent"; }; then
            printf '%s\n' "$parent"
            return 0
        fi
        parent=${parent%/*}
    done
    return 1
}

create_skill_directory() {
    ! exists "$1" && ! unusable_skill_parent "$1" &&
        mkdir -p -- "$(path_parent "$1")" &&
        ! unusable_skill_parent "$1" && mkdir -- "$1"
}

remove_empty_skill_directory() {
    ! unusable_skill_parent "$1" && [ "$(path_kind "$1")" = directory ] &&
        rmdir -- "$1"
}

unusable_parent() {
    local parent=${1%/*}
    while [ -n "$parent" ]; do
        if exists "$parent" && ! is_directory "$parent"; then
            printf '%s\n' "$parent"
            return 0
        fi
        parent=${parent%/*}
    done
    return 1
}

create_link() {
    ! exists "$2" && mkdir -p -- "$(path_parent "$2")" && ln -sn -- "$1" "$2"
}

create_skill_link() {
    ! exists "$2" && is_directory "${2%/*}" &&
        ! unusable_skill_parent "$2" && ln -sn -- "$1" "$2"
}

remove_link() { owned_link "$1" "$2" && rm -- "$2"; }

prepare_agent_stage() {
    [ ! -L "$codex_dir/agents" ] || return 1
    if [ -z "$stage" ]; then
        mkdir -p -- "$codex_dir/agents" || return 1
        stage=$(mktemp -d "$codex_dir/agents/.ai-config.XXXXXXXX") || return 1
    fi
}

apply_agent() {
    local index=$1 source=$2 destination=$3 action=$4
    local new=$stage/$1.new old=$stage/$1.old digest
    if [ "$action" != delete_agent ]; then
        cp "$source" "$new" && active_file "$new" || return 1
        digest=$(file_digest "$new") || return 1
        new_digests[$index]=$digest
        agent_receipt "$source" "$digest" >"$new.ai-config" || return 1
    fi
    # Check ownership again before moving either original into the private directory.
    case "$action" in
        migrate_agent)
            owned_link "$source" "$destination" && ! exists "$destination.ai-config" || return 1
            mv "$destination" "$old" && owned_link "$source" "$old" || return 1 ;;
        refresh_agent|delete_agent)
            owned_agent "$source" "$destination" || return 1
            mv "$destination" "$old" && mv "$destination.ai-config" "$old.ai-config" || return 1
            owned_agent "$source" "$old" || return 1 ;;
    esac
    if [ "$action" != delete_agent ]; then
        # Publish complete regular files without overwriting an occupied destination.
        ! exists "$destination" && ! exists "$destination.ai-config" || return 1
        ln -n -- "$new" "$destination" && ln -n -- "$new.ai-config" "$destination.ai-config" || return 1
        owned_agent "$source" "$destination" || return 1
    fi
}

restore_agent() {
    local index=$1 source=$2 destination=$3 new=$stage/$1.new old=$stage/$1.old suffix
    local digest=${new_digests[$1]}
    # The current pair can be only half installed. Undo only files we published.
    if regular_file "$destination" && [ "$destination" -ef "$new" ]; then
        [ "$(file_digest "$destination")" = "$digest" ] || return 1
        rm -- "$destination" || return 1
    fi
    if regular_file "$destination.ai-config" && [ "$destination.ai-config" -ef "$new.ai-config" ]; then
        agent_receipt "$source" "$digest" | cmp -s - "$destination.ai-config" || return 1
        rm -- "$destination.ai-config" || return 1
    fi
    for suffix in '' .ai-config; do
        if exists "$old$suffix"; then
            ! exists "$destination$suffix" && mv "$old$suffix" "$destination$suffix" || return 1
        fi
    done
}

discard_stage() {
    [ -z "$stage" ] || rm -rf -- "$stage"
}

# Record rollback failures for the CLI to report in reverse application order.
rollback_files() {
    local n index source destination action kind
    for ((n=${#changed[@]}-1; n>=0; n--)); do
        index=${changed[$n]}
        source=${sources[$index]}
        destination=${destinations[$index]}
        action=${actions[$index]}
        kind=${kinds[$index]}
        if [[ "$kind" = skill_* ]] && unusable_skill_parent "$destination" >/dev/null; then
            rollback_failures[$index]=changed_link
            continue
        fi
        case "$action" in
            create_directory)
                remove_empty_skill_directory "$destination" || rollback_failures[$index]=remove_link ;;
            *_agent)
                if ! restore_agent "$index" "$source" "$destination"; then
                    keep_stage=true
                    rollback_failures[$index]=restore_agent
                fi ;;
            create)
                if owned_link "$source" "$destination"; then
                    rm -- "$destination" || rollback_failures[$index]=remove_link
                else
                    rollback_failures[$index]=changed_link
                fi ;;
            remove|migrate_skill)
                if ! exists "$destination"; then
                    ln -sn -- "$source" "$destination" || rollback_failures[$index]=restore_link
                else
                    rollback_failures[$index]=occupied_link
                fi ;;
        esac
    done
}
