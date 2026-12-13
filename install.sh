#!/bin/bash
# Manage links to this checkout; preview by default and never replace user files.
set -e

if [ "${BASH_SOURCE[0]}" = "$0" ]; then operation=install; fi
case "${operation:-}" in install|update|remove) ;; *) echo 'Invalid lifecycle operation.' >&2; exit 1 ;; esac

usage() {
    echo "Usage: bash $operation.sh [all | skill NAME | rule NAME | codex] [--apply] [--home PATH] [--codex-home PATH]"
    echo 'all selects the shared package. Select codex separately for its agents and profiles.'
    echo 'Preview by default. Add --apply to change links. Empty directories are preserved.'
}
fail() { echo "ERROR: $*" >&2; exit 1; }
valid_name() { case "$1" in ''|-*|*[!a-z0-9-]*) return 1 ;; esac; }
active_file() { [ -f "$1" ] && grep -q '[^[:space:]]' "$1"; }
owned_link() { [ -L "$2" ] && [ "$(readlink "$2")" = "$1" ]; }
exists() { [ -e "$1" ] || [ -L "$1" ]; }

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

sources=(); destinations=(); wanted=(); actions=()
seen_rules=; seen_skills=
add_link() {
    sources+=("$1"); destinations+=("$2"); wanted+=("$3")
}
add_rule() {
    local name=$1 source available=false
    case " $seen_rules " in *" $name "*) return ;; esac
    seen_rules="$seen_rules $name"
    source=$repo/rules/$name.md
    if active_file "$source"; then available=true; else echo "SKIP: Missing or empty rule: $name"; fi
    add_link "$source" "$library/rules/$name.md" "$available"
    if [ "$name" = collaboration ]; then
        add_link "$source" "$codex_dir/AGENTS.md" "$available"
        add_link "$source" "$user_dir/.claude/CLAUDE.md" "$available"
    fi
}
add_skill() {
    local name=$1 source available=false
    case " $seen_skills " in *" $name "*) return ;; esac
    seen_skills="$seen_skills $name"
    source=$repo/skills/$name
    if active_file "$source/SKILL.md"; then available=true; else echo "SKIP: Missing or empty skill: $name"; fi
    add_link "$source" "$user_dir/.agents/skills/$name" "$available"
    add_link "$source" "$user_dir/.claude/skills/$name" "$available"
}
add_codex_files() {
    local folder=$repo/clients/codex/$1 target=$2 suffix=$3 path filename source
    for path in "$folder"/*"$suffix"; do
        filename=${path##*/}
        valid_name "${filename%"$suffix"}" || continue
        if [ "$operation" != remove ] && ! active_file "$path"; then
            fail "Missing or empty Codex configuration: $path"
        fi
        add_link "$path" "$target/$filename" true
    done
    # Include stale links after removing or renaming a file in this checkout.
    for path in "$target"/*"$suffix"; do
        filename=${path##*/}
        valid_name "${filename%"$suffix"}" || continue
        source=$folder/$filename
        if ! exists "$source" && owned_link "$source" "$path"; then
            add_link "$source" "$path" false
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
        add_link "$repo/config/$name" "$library/config/$name" "$available"
    done
fi

# Complete the preflight before creating directories or changing any link.
conflicts=false
for i in "${!sources[@]}"; do
    source=${sources[$i]}; destination=${destinations[$i]}; action=none
    if [ "$operation" = remove ] || { [ "$operation" = update ] && ! "${wanted[$i]}"; }; then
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
if ! $apply; then echo 'Preview only. Run with --apply to change these links.'; exit 0; fi

changed=()
rollback() {
    local n index source destination
    for ((n=${#changed[@]}-1; n>=0; n--)); do
        index=${changed[$n]}; source=${sources[$index]}; destination=${destinations[$index]}
        if [ "${actions[$index]}" = create ]; then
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
    echo 'Rollback attempted for changed links. Empty directories may remain.' >&2
}
trap 'rollback; exit 1' INT TERM
for i in "${!sources[@]}"; do
    source=${sources[$i]}; destination=${destinations[$i]}
    case "${actions[$i]}" in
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
echo "Completed $operation. Start new client sessions to verify discovery."
