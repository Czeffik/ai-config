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

root=- head=- parents=- head_tree=- staged_tree=- plan_blob=- path_ok=- worker_head=- worker_tree=- worker_base=- merged_tree=-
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

}

case "$action" in
    list|status|resume|preflight|plan) ;;
    compare) identifier "${1:-}" ;;
    *) inspect_integration ;;
esac
if [ "$action" = eligible ] || [ "$action" = worker ] || [ "$action" = claim ] || [ "$action" = register-claim ] || [ "$action" = release-claim ]; then identifier "${1:-}"; fi
if [ "$action" = claim ] || [ "$action" = register-claim ]; then identifier "${2:-}"; fi
if [ "$action" = block ] || [ "$action" = unblock ]; then identifier "${1:-}"; fi
if [ "$action" = worker ] || [ "$action" = register-claim ]; then
    if [ "$action" = register-claim ]; then worker_arg=$3; else worker_arg=$2; fi
    [ "$#" -eq 2 ] || [ "$action" = register-claim ] || fail "Expected worker ID NAME PATH."
    worker_path=$(cd -- "$worker_arg" && pwd -P)
    worker_root=$(git -C "$worker_path" rev-parse --show-toplevel)
    worker_common=$(git -C "$worker_path" rev-parse --path-format=absolute --git-common-dir)
    worker_git=$(git -C "$worker_path" rev-parse --absolute-git-dir)
    [ "$worker_common" = "$common" ] && [ "$worker_git" != "$common" ] &&
        [ "$worker_root" = "$worker_path" ] && [ "$worker_root" != "$root" ] ||
        fail "Use a separate linked worktree of this repository."
    branch=$(git -C "$worker_path" symbolic-ref --quiet HEAD) || fail "Detached worker."
    [ "$branch" = "refs/heads/codex/worker-$id-$1" ] || fail "Wrong worker branch."
    worker_head=$(git -C "$worker_path" rev-parse HEAD)
    if [ "$action" = worker ]; then
        [ "$worker_head" = "$head" ] || fail "Worker must start at the integration HEAD."
    fi
    changes=$(git -C "$worker_path" status --porcelain --untracked-files=all --ignore-submodules=none)
    [ -z "$changes" ] || fail "Worker must start clean."
    if [ "$action" = register-claim ]; then set -- "$1" "$2" "$worker_path"; else set -- "$1" "$worker_path"; fi
fi

# Observe the selected worker without modifying its index or worktree.  Git
# objects are shared by linked worktrees and the temporary index is disposable.
if [ "$action" = check ]; then
    status=$("$0" status "$id")
    selected=$(printf '%s' "$status" | python3 -c '
import json, sys
s = json.load(sys.stdin)
args = sys.argv[1:]
claims = s.get("claims", [])
if len(args) == 3:
    claims = [c for c in claims if c["card"] == args[0]]
if len(claims) == 1:
    print(claims[0]["path"])
elif not claims and len(s.get("workers", [])) == 1:
    print(s["workers"][0]["path"])
' "$@")
    [ -n "$selected" ] || fail "Select one registered worker claim."
    worker_path=$(cd -- "$selected" && pwd -P)
    [ "$(git -C "$worker_path" rev-parse --path-format=absolute --git-common-dir)" = "$common" ] || fail "Worker repository changed."
    [ "$(git -C "$worker_path" rev-parse --show-toplevel)" = "$worker_path" ] || fail "Worker worktree changed."
    worker_head=$(git -C "$worker_path" rev-parse HEAD)
    worker_base=$(git -C "$worker_path" rev-parse 'HEAD^{tree}')
    index=$(mktemp "${TMPDIR:-/tmp}/delivery-index.XXXXXXXX")
    rm -f "$index"
    GIT_INDEX_FILE="$index" git -C "$worker_path" read-tree HEAD
    GIT_INDEX_FILE="$index" git -C "$worker_path" add -A
    worker_tree=$(GIT_INDEX_FILE="$index" git -C "$worker_path" write-tree)
    rm -f "$index"
    # Construct an ephemeral commit for the observed snapshot so Git can merge
    # the worker's delta against the current integration commit using its base.
    if [ "$worker_head" = "$head" ]; then
        merged_tree=$worker_tree
    else
        snapshot=$(printf '%s\n' 'Delivery worker snapshot' | \
            GIT_AUTHOR_NAME=delivery GIT_AUTHOR_EMAIL=delivery@invalid \
            GIT_COMMITTER_NAME=delivery GIT_COMMITTER_EMAIL=delivery@invalid \
            git commit-tree "$worker_tree" -p "$worker_head") || fail "Cannot construct worker snapshot commit."
        if ! merged_tree=$(git merge-tree --write-tree --merge-base="$worker_head" "$head" "$snapshot" 2>/dev/null); then
            fail "Cannot compute a clean worker merge. Resolve the conflict by restarting the claim from the current HEAD; Git must support merge-tree --write-tree --merge-base."
        fi
    fi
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

source_path=$(cd -- "$(dirname "$0")" && pwd -P)/state.py
source_path=${source_path//\"/\"\"}
mount_spec="type=bind,\"src=$source_path\",dst=/runner/state.py,readonly"

docker run --pull=never -i --rm --network none --read-only \
    -e "AI_CONFIG_REVISION=$revision" -e "AI_DELIVERY_WORKER_HEAD=$worker_head" \
    -e "AI_DELIVERY_WORKER_TREE=$worker_tree" -e "AI_DELIVERY_WORKER_BASE=$worker_base" \
    -e "AI_DELIVERY_MERGED_TREE=$merged_tree" \
    -e "AI_DELIVERY_FORMAT=${AI_DELIVERY_FORMAT:-json}" \
    -v "$volume:/state" --mount "$mount_spec" python:3.12-slim python -B /runner/state.py \
    "$action" "$id" "$root" "$head" "$parents" "$head_tree" "$staged_tree" "$plan_blob" "$path_ok" "$@"
