#!/bin/bash
# All lifecycle mutations use fixture checkouts and disposable homes.
set -eE -o pipefail
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
temp_dir=$(mktemp -d)
temp_dir=$(cd -- "$temp_dir" && pwd -P)
trap 'rm -rf -- "$temp_dir"' EXIT
case_name=setup
output=$temp_dir/output
: >"$output"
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
    if grep -Eq '^(DIRECTORY|LINK|COPY|UPDATE|REMOVE|CONFLICT):' "$output"; then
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
