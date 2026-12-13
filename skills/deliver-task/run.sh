#!/bin/bash
# Keep Git on the host. Only the program and the observations enter the container.
set -euo pipefail

fail() { echo "ai-runner: $*" >&2; exit 1; }
identifier() { [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ]] || fail "Invalid ID or worker name: $1"; }

action=${1:-}
if [ "$action" = list ]; then
    [ "$#" -eq 1 ] || fail "Expected list without arguments."
    id=-
    shift
else
    [ "$#" -ge 2 ] || fail "Expected ACTION ID. See ai-runner --help."
    id=$2
    identifier "$id"
    shift 2
fi
volume=${AI_DELIVERY_VOLUME:-ai-config-delivery}
[[ "$volume" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]+$ ]] || fail "Expected a named Docker volume."

root=- head=- parents=- head_tree=- staged_tree=- plan_blob=- path_ok=-
inspect_integration() {
    root=$(git rev-parse --show-toplevel)
    common=$(git rev-parse --path-format=absolute --git-common-dir)
    git_dir=$(git rev-parse --absolute-git-dir)
    [ "$root" = "$(pwd -P)" ] && [ "$git_dir" != "$common" ] || fail "Use the linked integration worktree root."
    lock="$git_dir/deliver-task.lock"
    mkdir "$lock" 2>/dev/null || fail "Cannot acquire $lock. Check host and container processes before stale lock recovery."
    trap 'rmdir "$lock"' EXIT
    branch=$(git symbolic-ref --quiet HEAD) || fail "Detached HEAD. Use codex/delivery-$id."
    [ "$branch" = "refs/heads/codex/delivery-$id" ] || fail "Use branch codex/delivery-$id."
    git diff --quiet --ignore-submodules=none || fail "Resolve unstaged changes before $action."
    untracked=$(git ls-files --others --exclude-standard)
    [ -z "$untracked" ] || fail "Resolve untracked files before $action."
    head=$(git rev-parse HEAD)
    parents=$(git log -1 --format=%P)
    head_tree=$(git rev-parse 'HEAD^{tree}')
    staged_tree=$(git write-tree)
    plan_path="documentation/tasks/$id/plan.md"
    staged_paths=$(git diff --cached --no-renames --name-only)
    if [ "$staged_paths" = "$plan_path" ]; then path_ok=yes; else path_ok=no; fi
    plan_blob=$(git ls-files -s -- "$plan_path" | awk '$1 == "100644" && $3 == 0 {print $2}')
    plan_blob=${plan_blob:--}
}

case "$action" in
    list|status|resume|preflight) ;;
    compare) identifier "${1:-}" ;;
    *) inspect_integration ;;
esac
if [ "$action" = eligible ] || [ "$action" = worker ]; then identifier "${1:-}"; fi
if [ "$action" = worker ]; then
    [ "$#" -eq 2 ] || fail "Expected worker ID NAME PATH."
    worker_path=$(cd -- "$2" && pwd -P)
    worker_root=$(git -C "$worker_path" rev-parse --show-toplevel)
    worker_common=$(git -C "$worker_path" rev-parse --path-format=absolute --git-common-dir)
    worker_git=$(git -C "$worker_path" rev-parse --absolute-git-dir)
    [ "$worker_common" = "$common" ] && [ "$worker_git" != "$common" ] &&
        [ "$worker_root" = "$worker_path" ] && [ "$worker_root" != "$root" ] ||
        fail "Use a separate linked worktree of this repository."
    branch=$(git -C "$worker_path" symbolic-ref --quiet HEAD) || fail "Detached worker."
    [ "$branch" = "refs/heads/codex/worker-$id-$1" ] || fail "Wrong worker branch."
    [ "$(git -C "$worker_path" rev-parse HEAD)" = "$head" ] || fail "Worker must start at the integration HEAD."
    changes=$(git -C "$worker_path" status --porcelain --untracked-files=all --ignore-submodules=none)
    [ -z "$changes" ] || fail "Worker must start clean."
    set -- "$1" "$worker_path"
fi

revision=unknown
if [ "$action" = init ]; then
    config=$(cd -- "$(dirname "$0")/../.." && pwd -P)
    if [ -e "$config/.git" ] && commit=$(git -C "$config" rev-parse --verify HEAD 2>/dev/null); then
        changes=$(git --no-optional-locks -C "$config" status --porcelain -- ai-runner config rules skills) || changes=unknown
        revision=$commit
        if [ -n "$changes" ]; then revision="$commit+unverified"; fi
    fi
fi

docker run --pull=never -i --rm --network none --read-only \
    -e "AI_CONFIG_REVISION=$revision" \
    -e "AI_DELIVERY_FORMAT=${AI_DELIVERY_FORMAT:-json}" \
    -v "$volume:/state" python:3.12-slim python -B - \
    "$action" "$id" "$root" "$head" "$parents" "$head_tree" "$staged_tree" "$plan_blob" "$path_ok" "$@" \
    < "$(dirname "$0")/state.py"
