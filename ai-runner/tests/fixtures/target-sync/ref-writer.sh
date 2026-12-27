#!/bin/sh
# Parse only GitSession's global arguments. Shifting in a function leaves
# the original argv intact, including paths and reflog messages.
is_transaction() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --no-pager|--git-dir=*|--work-tree=*) shift ;;
      -c) [ "$#" -ge 2 ] || return 1; shift 2 ;;
      update-ref) break ;;
      *) return 1 ;;
    esac
  done
  [ "$#" -eq 5 ] && [ "$2" = "--create-reflog" ] &&
    [ "$3" = "-m" ] && [ "$5" = "--stdin" ]
}

directory=${0%/*}
if is_transaction "$@"; then
  exec "$directory/node" "$directory/barrier.mjs" "$@"
fi
exec "$directory/git" "$@"
