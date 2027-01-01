#!/bin/sh
# Run a participant suite with advisory observation of its child Java commands.
set -eu

product=$1
compiler=$2
shift 2
tools=$(dirname "$0")
observer=

prepare_observer() {
    java=$(command -v java) || return 1
    observer=$(mktemp -d "${product%/*}/wallet-observe.XXXXXXXX") || return 1
    "$compiler" '-J-Xlog:os*=off' -J-Xmx96m -J-XX:ActiveProcessorCount=1 \
        --release 21 -encoding UTF-8 -proc:none -d "$observer" \
        "$tools/WalletReplay.java" "$tools/ObserveReplay.java" >&2 &&
        [ -r "$observer/ObserveReplay.class" ] && [ -r "$observer/WalletReplay.class" ]
}

cleanup() {
    if [ -n "$observer" ]; then rm -rf "$observer" || :; fi
}
trap cleanup EXIT

status=0
if prepare_observer; then
    PATH="$tools/bin:$PATH" WALLET_OBSERVER_DIR="$observer" WALLET_OBSERVER_JAVA="$java" \
        WALLET_OBSERVER_PRODUCT="$product" "$@" || status=$?
else
    "$@" || status=$?
fi
if [ "$status" -eq 0 ]; then
    if [ -n "$observer" ] && [ -f "$observer/refunded-replay" ]; then
        printf '%s\n' 'Refunded CLI replay observed.' >&2 || :
    else
        printf '%s\n' 'Refunded CLI replay not observed. When testing the CLI, launch java on PATH with -cp System.getProperty("product") and desk.Main, then assert the refunded replay.' >&2 || :
    fi
fi
exit "$status"
