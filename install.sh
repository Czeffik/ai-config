#!/bin/bash
# Manage shared links and Codex role copies. Preview by default.
set -e

if [ "${BASH_SOURCE[0]}" = "$0" ]; then operation=install; fi
case "${operation:-}" in install|update|remove) ;; *) echo 'Invalid lifecycle operation.' >&2; exit 1 ;; esac

usage() {
    echo "Usage: bash $operation.sh [all | skill NAME | rule NAME | codex] [--apply] [--home PATH] [--codex-home PATH]"
    echo 'all selects the shared package. Select codex separately for its agents and profiles.'
    echo 'Preview by default. Add --apply to make changes. Empty directories are preserved.'
}
fail() { echo "ERROR: $*" >&2; exit 1; }
valid_name() { case "$1" in ''|-*|*[!a-z0-9-]*) return 1 ;; esac; }
active_file() { [ -f "$1" ] && grep -q '[^[:space:]]' "$1"; }
owned_link() { [ -L "$2" ] && [ "$(readlink "$2")" = "$1" ]; }
exists() { [ -e "$1" ] || [ -L "$1" ]; }
regular_file() { [ -f "$1" ] && [ ! -L "$1" ]; }
file_digest() {
    local result
    result=$(shasum -a 256 < "$1") || return 1
    printf '%s\n' "${result%% *}"
}
agent_receipt() { printf '%s\n%s\n' "$1" "$2"; }
owned_agent() {
    local digest
    regular_file "$2" && regular_file "$2.ai-config" || return 1
    digest=$(file_digest "$2") || return 1
    agent_receipt "$1" "$digest" | cmp -s - "$2.ai-config"
}

apply=false
selection=all
selection_set=false
selected_name=
user_dir=$HOME
codex_dir=${CODEX_HOME:-}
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
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
library=$user_dir/.ai

# Keep the selected package out of linked library or agent directories.
if [ "$selection" = codex ]; then
    case "$repo" in *$'\n'*) fail 'A Codex agent source path cannot contain a newline.' ;; esac
    directories=("$codex_dir/agents")
else
    directories=("$library" "$library/rules" "$library/config")
fi
for directory in "${directories[@]}"; do
    [ ! -L "$directory" ] || fail "Directory is a symlink: $directory. Preserve it and migrate deliberately before running this command."
    if exists "$directory" && [ ! -d "$directory" ]; then
        fail "Path is not a directory: $directory"
    fi
done

sources=(); destinations=(); wanted=(); actions=(); kinds=()
seen_rules=; seen_skills=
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
    local folder=$repo/clients/codex/$1 target=$2 suffix=$3 path filename source
    for path in "$folder"/*"$suffix"; do
        filename=${path##*/}
        valid_name "${filename%"$suffix"}" || continue
        if [ "$operation" != remove ] && ! active_file "$path"; then
            fail "Missing or empty Codex configuration: $path"
        fi
        add_entry "$path" "$target/$filename" true "$1"
    done
    # Include old roles and profiles when their source disappears.
    for path in "$target"/*"$suffix"; do
        filename=${path##*/}
        valid_name "${filename%"$suffix"}" || continue
        source=$folder/$filename
        if exists "$source"; then continue; fi
        if owned_link "$source" "$path" || { [ "$1" = agents ] && exists "$path.ai-config"; }; then
            add_entry "$source" "$path" false "$1"
        fi
    done
}
shopt -s nullglob
case "$selection" in
    codex)
        add_codex_files agents "$codex_dir/agents" .toml
        add_codex_files profiles "$codex_dir" .config.toml ;;
    all)
        for path in "$repo"/rules/*.md "$library"/rules/*.md; do
            name=${path##*/}; name=${name%.md}
            valid_name "$name" && add_rule "$name"
        done
        # Include client links even if the collaboration source has been removed.
        add_rule collaboration
        for path in "$repo"/skills/*/SKILL.md; do
            directory=${path%/SKILL.md}; name=${directory##*/}
            valid_name "$name" && add_skill "$name"
        done
        for path in "$user_dir"/.agents/skills/* "$user_dir"/.claude/skills/*; do
            name=${path##*/}
            valid_name "$name" && add_skill "$name"
        done ;;
    rule)
        if [ "$operation" = install ] && [ ! -f "$repo/rules/$selected_name.md" ]; then fail "Unknown rule: $selected_name"; fi
        add_rule "$selected_name" ;;
    skill)
        if [ "$operation" = install ] && [ ! -f "$repo/skills/$selected_name/SKILL.md" ]; then fail "Unknown skill: $selected_name"; fi
        add_skill "$selected_name" ;;
esac
# Keep the shared model settings and their guide together for review installations.
if [ "$selection" = all ] || { [ "$selection" = rule ] && [ "$selected_name" = review ]; }; then
    for name in agent-tiers.md models.json; do
        available=false
        active_file "$repo/config/$name" && available=true
        add_entry "$repo/config/$name" "$library/config/$name" "$available"
    done
fi

plan_agent() {
    local source=$1 destination=$2 available=$3 receipt=$2.ai-config
    if [ "$operation" = remove ] || { [ "$operation" = update ] && ! "$available"; }; then
        if owned_agent "$source" "$destination"; then
            action=delete_agent; echo "REMOVE: $destination and $receipt"
        elif owned_link "$source" "$destination" && ! exists "$receipt"; then
            action=remove; echo "REMOVE: $destination -> $source"
        elif exists "$destination" || exists "$receipt"; then
            echo "KEEP: Modified or unmanaged agent: $destination"
        fi
    elif ! "$available"; then
        return 0
    elif ! exists "$destination" && ! exists "$receipt"; then
        action=copy_agent; echo "COPY: $source -> $destination and $receipt"
    elif owned_link "$source" "$destination" && ! exists "$receipt"; then
        action=migrate_agent; echo "MIGRATE: $destination to a regular file with $receipt"
    elif owned_agent "$source" "$destination"; then
        if cmp -s "$source" "$destination"; then
            echo "OK: $destination"
        elif [ "$operation" = update ]; then
            action=refresh_agent; echo "UPDATE: $destination and $receipt"
        else
            echo "KEEP: Run update.sh codex to refresh $destination"
        fi
    else
        echo "CONFLICT: Modified or unmanaged agent or receipt: $destination, $receipt"
        conflicts=true
    fi
}

# Complete the preflight before creating directories or changing any files.
conflicts=false
for i in "${!sources[@]}"; do
    source=${sources[$i]}; destination=${destinations[$i]}; action=none
    if [ "${kinds[$i]}" = agents ]; then
        plan_agent "$source" "$destination" "${wanted[$i]}"
    elif [ "$operation" = remove ] || { [ "$operation" = update ] && ! "${wanted[$i]}"; }; then
        if owned_link "$source" "$destination"; then
            action=remove; echo "REMOVE: $destination -> $source"
        elif exists "$destination"; then
            echo "KEEP: Not owned by this checkout: $destination"
        fi
    elif "${wanted[$i]}"; then
        if owned_link "$source" "$destination"; then
            echo "OK: $destination -> $source"
        elif exists "$destination"; then
            echo "CONFLICT: Existing path would be replaced: $destination"; conflicts=true
        else
            action=create; echo "LINK: $destination -> $source"
        fi
    fi
    actions+=("$action")
    if [ "$action" != none ]; then
        parent=$(dirname -- "$destination")
        while [ "$parent" != / ]; do
            if exists "$parent" && [ ! -d "$parent" ]; then
                echo "CONFLICT: Parent is not a usable directory: $parent"; conflicts=true; break
            fi
            parent=$(dirname -- "$parent")
        done
    fi
    if [ "$destination" = "$codex_dir/AGENTS.md" ] && [ "$operation" != remove ] && "${wanted[$i]}" && [ -s "$codex_dir/AGENTS.override.md" ]; then
        echo "CONFLICT: Codex override would hide the global rules: $codex_dir/AGENTS.override.md"; conflicts=true
    fi
done
$conflicts && fail 'No changes made. Resolve the conflicts before applying.'
if ! $apply; then echo 'Preview only. Run with --apply to make these changes.'; exit 0; fi

stage=
new_digests=()
prepare_agent_stage() {
    [ ! -L "$codex_dir/agents" ] || return 1
    if [ -z "$stage" ]; then
        mkdir -p -- "$codex_dir/agents" || return 1
        stage=$(mktemp -d "$codex_dir/agents/.ai-config.XXXXXXXX") || return 1
    fi
}

apply_agent() {
    local index=$1 source=$2 destination=$3 action=${actions[$1]}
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

clean_stage() {
    if [ -n "$stage" ]; then
        rm -rf -- "$stage" || fail "Could not clean up temporary files at $stage"
    fi
}

changed=()
rollback() {
    local n index source destination keep_stage=false
    trap - INT TERM
    for ((n=${#changed[@]}-1; n>=0; n--)); do
        index=${changed[$n]}; source=${sources[$index]}; destination=${destinations[$index]}
        if [[ ${actions[$index]} == *_agent ]]; then
            if ! restore_agent "$index" "$source" "$destination"; then
                keep_stage=true
                echo "Could not restore $destination. Inspect $stage/$index.old and its receipt." >&2
            fi
        elif [ "${actions[$index]}" = create ]; then
            if owned_link "$source" "$destination"; then
                rm -- "$destination" || echo "Could not roll back: $destination" >&2
            else
                echo "Could not roll back changed path: $destination" >&2
            fi
        elif ! exists "$destination"; then
            ln -sn -- "$source" "$destination" || echo "Could not restore: $destination" >&2
        else
            echo "Could not restore occupied path: $destination" >&2
        fi
    done
    if ! $keep_stage; then clean_stage; fi
    echo 'Rollback attempted for changed entries. Empty directories may remain.' >&2
}
trap 'rollback; exit 1' INT TERM
for i in "${!sources[@]}"; do
    source=${sources[$i]}; destination=${destinations[$i]}
    case "${actions[$i]}" in
        *_agent)
            prepare_agent_stage || { rollback; fail "Could not prepare agent directory: $codex_dir/agents"; }
            changed+=("$i")
            if ! apply_agent "$i" "$source" "$destination"; then
                rollback; fail "Could not apply agent change: $destination"
            fi
            continue ;;
        create)
            if exists "$destination" || ! mkdir -p -- "$(dirname -- "$destination")" || ! ln -sn -- "$source" "$destination"; then
                rollback; fail "Could not create link: $destination"
            fi ;;
        remove)
            if ! owned_link "$source" "$destination" || ! rm -- "$destination"; then
                rollback; fail "Could not remove owned link: $destination"
            fi ;;
        none) continue ;;
    esac
    changed+=("$i")
done
trap - INT TERM
clean_stage
echo "Completed $operation. Start new client sessions to verify discovery."
