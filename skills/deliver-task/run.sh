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
    head=$(git rev-parse HEAD)
    if [ "$action" != report-question ] && [ "$action" != resolve-question ] && [ "$action" != retry-question ]; then
        git diff --quiet --ignore-submodules=none || fail "Resolve unstaged changes before $action."
        untracked=$(git ls-files --others --exclude-standard)
        [ -z "$untracked" ] || fail "Resolve untracked files before $action."
        parents=$(git log -1 --format=%P)
        head_tree=$(git rev-parse 'HEAD^{tree}')
        staged_tree=$(git write-tree)
    fi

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
    status=$(AI_DELIVERY_FORMAT=json "$0" status "$id")
    selected=$(printf '%s' "$status" | python3 -I -B -S -c '
import json, shlex, sys
s = json.load(sys.stdin)
args = sys.argv[1:]
claims = s.get("claims", [])
if len(args) == 3:
    claims = [c for c in claims if c["card"] == args[0]]
if len(claims) == 1:
    selected = claims[0] if claims[0].get("registered") else None
elif not claims and len(s.get("workers", [])) == 1:
    selected = dict(s["workers"][0], head=s["head"])
else:
    selected = None
if selected:
    for key in ("path", "name", "head"):
        print("selected_" + key + "=" + shlex.quote(selected[key]))
' "$@")
    [ -n "$selected" ] || fail "Select one registered worker claim."
    eval "$selected"
    worker_path=$(cd -- "$selected_path" && pwd -P)
    [ "$worker_path" = "$selected_path" ] || fail "Worker worktree changed."
    worker_common=$(git -C "$worker_path" rev-parse --path-format=absolute --git-common-dir)
    worker_git=$(git -C "$worker_path" rev-parse --absolute-git-dir)
    [ "$worker_common" = "$common" ] && [ "$worker_git" != "$common" ] &&
        [ "$worker_git" != "$git_dir" ] && [ "$(git -C "$worker_path" rev-parse --show-toplevel)" = "$worker_path" ] ||
        fail "Worker worktree changed."
    branch=$(git -C "$worker_path" symbolic-ref --quiet HEAD) || fail "Detached worker."
    [ "$branch" = "refs/heads/codex/worker-$id-$selected_name" ] || fail "Wrong worker branch."
    worker_head=$(git -C "$worker_path" rev-parse HEAD)
    [ "$worker_head" = "$selected_head" ] || fail "Worker claim base changed."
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

# Resume reads SQLite first, then observes Git without changing either worktree.
# A dirty worker is evidence of a diff, never evidence that its writer stopped.
recovery=-
if [ "$action" = resume ]; then
    checkpoint=$(AI_DELIVERY_FORMAT=json "$0" status "$id")
    recovery=$(printf '%s' "$checkpoint" | python3 -I -B -S -c '
import json, os, subprocess, sys
s = json.load(sys.stdin)
def git(path, *args):
    try:
        return subprocess.check_output(["git", "-C", path, *args], stderr=subprocess.DEVNULL, text=True).strip()
    except (OSError, subprocess.CalledProcessError):
        return None
root = s["root"]
integration = dict(root=git(root, "rev-parse", "--show-toplevel"),
                   branch=git(root, "symbolic-ref", "--quiet", "HEAD"),
                   head=git(root, "rev-parse", "HEAD"),
                   parents=git(root, "log", "-1", "--format=%P"),
                   tree=git(root, "rev-parse", "HEAD^{tree}"),
                   index=git(root, "write-tree"),
                   changes=git(root, "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"))
# Keep only a tri-state change indicator; filenames can be arbitrarily large.
if integration["changes"] is not None:
    integration["changes"] = bool(integration["changes"])
common = git(root, "rev-parse", "--path-format=absolute", "--git-common-dir")
workers = []
for claim in s.get("claims", []):
    path = claim["path"]
    observed = dict(name=claim["name"], card=claim["card"], path=path,
                    exists=os.path.lexists(path),
                    branch_head=git(root, "rev-parse", "--verify", "refs/heads/codex/worker-" + s["id"] + "-" + claim["name"]),
                    root=git(path, "rev-parse", "--show-toplevel"),
                    common=git(path, "rev-parse", "--path-format=absolute", "--git-common-dir"),
                    branch=git(path, "symbolic-ref", "--quiet", "HEAD"),
                    head=git(path, "rev-parse", "HEAD"),
                    changes=git(path, "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"))
    observed["valid"] = bool(common and observed["root"] == path and observed["common"] == common
                             and observed["branch"] == "refs/heads/codex/worker-" + s["id"] + "-" + claim["name"]
                             and observed["head"] == claim["head"])
    if observed["changes"] is not None:
        observed["changes"] = bool(observed["changes"])
    observed = {key: observed[key] for key in ("name", "valid", "exists", "branch_head", "changes")}
    # Environment entries have platform-specific size limits. Omitted workers
    # are treated as uncertain by the state machine, never as clean.
    candidate = dict(integration=integration, workers=workers + [observed], truncated=True)
    if len(json.dumps(candidate).encode()) > 16384:
        break
    workers.append(observed)
print(json.dumps(dict(integration=integration, workers=workers, truncated=len(workers) < len(s.get("claims", [])))))')
fi

revision=unknown
if [ "$action" = init ]; then
    config=$(cd -- "$(dirname "$0")/../.." && pwd -P)
    if [ -e "$config/.git" ] && commit=$(git -C "$config" rev-parse --verify HEAD 2>/dev/null); then
        changes=$(git --no-optional-locks -C "$config" status --porcelain -- bin/ai-runner config rules skills) || changes=unknown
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
    -e "AI_DELIVERY_MERGED_TREE=$merged_tree" -e "AI_DELIVERY_RECOVERY=$recovery" \
    -e "AI_DELIVERY_FORMAT=${AI_DELIVERY_FORMAT:-json}" \
    -v "$volume:/state" --mount "$mount_spec" python:3.12-slim python -B /runner/state.py \
    "$action" "$id" "$root" "$head" "$parents" "$head_tree" "$staged_tree" "$plan_blob" "$path_ok" "$@"
