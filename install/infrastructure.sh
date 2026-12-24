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

copy_receipt() { printf '%s\n%s\n' "$1" "$2"; }

owned_copy() {
    local digest receipt=${3:-$2.ai-config} recorded_source recorded_digest
    regular_file "$2" && regular_file "$receipt" || return 1
    digest=$(file_digest "$2") || return 1
    {
        IFS= read -r recorded_source && IFS= read -r recorded_digest
    } < "$receipt" || return 1
    copy_is_owned "$1" "$digest" "$recorded_source" "$recorded_digest" || return 1
    # Match the entire receipt, including its terminating newline.
    copy_receipt "$1" "$digest" | cmp -s - "$receipt"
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
        '') print_paths "$1/SKILL.md" "$1/run.sh" "$1/state.py" "$1/execution.py" "$1/loop.py" ;;
        agents) print_paths "$1/agents/openai.yaml" ;;
        references) print_paths "$1"/references/*.md ;;
    esac
}

usable_skill_source() {
    [ "$(path_kind "$1")" = directory ] &&
        regular_file "$1/SKILL.md" && active_file "$1/SKILL.md"
}

skill_frontmatter() {
    LC_ALL=C awk '
        NR == 1 && $0 !~ /^---\r?$/ { exit }
        { print }
        NR > 1 && $0 ~ /^---\r?$/ { closed = 1; exit }
        END { if (!closed) exit 1 }
    ' "$1"
}

render_skill_wrapper() {
    skill_frontmatter "$1" || return 1
    printf '\n%s\n' 'Read the absolute source path on the first line of the adjacent `SKILL.md.ai-config` file. Read and follow the live skill procedure at that path. Resolve relative paths from the source file’s directory.'
}

copy_matches_source() {
    if [ "$1" = skill_copy ]; then
        render_skill_wrapper "$2" | cmp -s - "$3"
    else
        same_contents "$2" "$3"
    fi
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

prepare_copy_stage() {
    local directory
    if [ "$1" = skill_copy ]; then
        directory=$user_dir/.agents/skills
        ! unusable_skill_parent "$directory/check" >/dev/null && is_directory "$directory" || return 1
    else
        directory=$codex_dir/agents
        ! is_symlink "$directory" || return 1
        mkdir -p -- "$directory" || return 1
    fi
    if [ -z "$stage" ]; then
        stage=$(mktemp -d "$directory/.ai-config.XXXXXXXX") || return 1
    fi
}

apply_copy() {
    local index=$1 source=$2 destination=$3 action=$4 kind=$5
    local new=$stage/$1.new old=$stage/$1.old digest
    if [ "$action" != delete_copy ]; then
        if [ "$kind" = skill_copy ]; then
            render_skill_wrapper "$source" >"$new" || return 1
        else
            cp "$source" "$new" && active_file "$new" || return 1
        fi
        digest=$(file_digest "$new") || return 1
        new_digests[$index]=$digest
        copy_receipt "$source" "$digest" >"$new.ai-config" || return 1
    fi
    # Check ownership again before moving either original into the private directory.
    case "$action" in
        migrate_copy)
            owned_link "$source" "$destination" && ! exists "$destination.ai-config" || return 1
            mv "$destination" "$old" && owned_link "$source" "$old" || return 1 ;;
        refresh_copy|delete_copy)
            owned_copy "$source" "$destination" || return 1
            mv "$destination" "$old" && mv "$destination.ai-config" "$old.ai-config" || return 1
            owned_copy "$source" "$old" || return 1 ;;
    esac
    if [ "$action" != delete_copy ]; then
        # link(1) fails on an occupied path, even if a directory appears during publication.
        ! exists "$destination" && ! exists "$destination.ai-config" || return 1
        link "$new.ai-config" "$destination.ai-config" && link "$new" "$destination" || return 1
        owned_copy "$source" "$destination" || return 1
    fi
}

restore_copy() {
    local source=$2 destination=$3 new=$stage/$1.new old=$stage/$1.old
    local digest=${new_digests[$1]}
    # The current pair can be only half installed. Undo only files we published.
    if regular_file "$destination" && [ "$destination" -ef "$new" ]; then
        [ "$(file_digest "$destination")" = "$digest" ] || return 1
        rm -- "$destination" || return 1
    fi
    if regular_file "$destination.ai-config" && [ "$destination.ai-config" -ef "$new.ai-config" ]; then
        copy_receipt "$source" "$digest" | cmp -s - "$destination.ai-config" || return 1
        rm -- "$destination.ai-config" || return 1
    fi
    if ! exists "$old"; then
        ! exists "$old.ai-config"
        return
    fi
    ! exists "$destination" || return 1
    if owned_link "$source" "$old"; then
        # link(1) follows symlinks on macOS. Recreate the original link by basename.
        [ "${source##*/}" = "${destination##*/}" ] &&
            ln -sn -- "$source" "${destination%/*}/" && owned_link "$source" "$destination"
        return
    fi
    if exists "$old.ai-config"; then
        owned_copy "$source" "$old" && link "$old.ai-config" "$destination.ai-config" || return 1
    else
        # The first backup move may have succeeded while the receipt move failed.
        owned_copy "$source" "$old" "$destination.ai-config" || return 1
    fi
    link "$old" "$destination"
}

discard_stage() {
    [ -n "$stage" ] || return 0
    if [ "$selection" != codex ] && unusable_skill_parent "$stage" >/dev/null; then return 1; fi
    rm -rf -- "$stage"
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
            if [[ "$action" = *_copy ]]; then
                keep_stage=true
                rollback_failures[$index]=restore_copy
            else
                rollback_failures[$index]=changed_link
            fi
            continue
        fi
        case "$action" in
            create_directory)
                remove_empty_skill_directory "$destination" || rollback_failures[$index]=remove_link ;;
            *_copy)
                if ! restore_copy "$index" "$source" "$destination"; then
                    keep_stage=true
                    rollback_failures[$index]=restore_copy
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
