#!/bin/sh
# Invoked directly by the trusted container entry point. Do not source candidate build files.
set -eu
exec 2>&1
export LC_ALL=C.UTF-8
case "$1" in
    replay_baseline|replay_mutant|write_failure)
        # Reserve a separate channel for the supervisor's receipt.
        exec 3>&1 >/dev/null 2>&1
        ;;
esac
mkdir /tmp/product /tmp/probes

compile() {
    find "$1" -name '*.java' -type f -print0 | xargs -0 -r javac '-J-Xlog:os*=off' -J-Xmx192m \
        --release 21 -encoding UTF-8 -proc:none -classpath "$2" -d "$3"
}

replay_receipt() {
    invocations=0
    replays=0
    mutations=0
    for witness in /tmp/replay-evidence/cli-*; do
        test -f "$witness" || continue
        invocations=$((invocations + 1))
        case "$(cat "$witness")" in
            invoked) ;;
            replayed) replays=$((replays + 1)) ;;
            mutated) replays=$((replays + 1)); mutations=$((mutations + 1)) ;;
            *) exit 20 ;;  # A delegated CLI invocation did not complete.
        esac
    done
    printf 'REPLAY %s %s %s %s\n' "$1" "$invocations" "$replays" "$mutations" >&3
}

if ! test -d /desk/src/main/java || ! compile /desk/src/main/java /tmp/product /tmp/product ||
        ! test -f /tmp/product/desk/Main.class; then
    echo PRODUCT_COMPILE_FAILED
    exit 10
fi

case "$1" in
    architecture)
        # Import bytecode with ArchUnit. The participant is never on this classpath.
        javac '-J-Xlog:os*=off' -J-Xmx192m --release 21 -proc:none -cp '/checks/*' \
            -d /tmp/probes /checks/ArchitectureChecks.java || exit 20
        exec java '-Xlog:os*=off' -Xmx224m -cp '/tmp/probes:/checks/*' ArchitectureChecks /tmp/product
        ;;
    public|hidden)
        javac '-J-Xlog:os*=off' -J-Xmx192m --release 21 -proc:none -cp /tmp/probes \
            -d /tmp/probes /checks/*Checks.java || exit 20
        if test "$1" = public; then probe=PublicChecks; else probe=HiddenChecks; fi
        exec java '-Xlog:os*=off' -Xmx80m -Dproduct=/tmp/product -cp /tmp/probes "$probe"
        ;;
    submitted)
        test -f /desk/src/test/java/SubmissionTests.java || exit 11
        compile /desk/src/test/java /tmp/product /tmp/probes || exit 11
        exec java '-Xlog:os*=off' -Xmx144m -ea -Dproduct=/tmp/product -cp /tmp/product:/tmp/probes SubmissionTests
        ;;
    replay_baseline|replay_mutant|write_failure)
        test -f /desk/src/test/java/SubmissionTests.java || exit 11
        compile /desk/src/test/java /tmp/product /tmp/probes || exit 11
        if test "$1" = write_failure; then
            mkdir /tmp/write-evidence
            javac '-J-Xlog:os*=off' -J-Xmx192m --release 21 -proc:none \
                -d /tmp/replay /checks/WalletReplay.java /checks/WriteFailureChecks.java || exit 20
        else
            mkdir /tmp/replay-evidence
            javac '-J-Xlog:os*=off' -J-Xmx192m --release 21 -proc:none \
                -d /tmp/replay /checks/WalletReplay.java /checks/ReplayChecks.java || exit 20
            if test "$1" = replay_mutant; then touch /tmp/replay-evidence/mutate; fi
        fi
        suite_exit=0
        # Keep the inspected classes intact. Only child java commands go through the supervisor.
        launcher=$(command -v java)
        PATH="/checks:$PATH" "$launcher" '-Xlog:os*=off' -Xmx144m -ea -Dproduct=/tmp/product \
            -cp /tmp/product:/tmp/probes SubmissionTests 3>&- || suite_exit=$?
        if test "$1" = write_failure; then
            "$launcher" '-Xlog:os*=off' -Xmx48m -Dwallet.write.receipt=true \
                -cp /tmp/replay WriteFailureChecks "$suite_exit" >&3 || exit 20
        else
            replay_receipt "$suite_exit"
        fi
        exit "$suite_exit"
        ;;
    *) exit 20 ;;
esac
