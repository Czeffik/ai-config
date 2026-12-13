#!/bin/sh
# Invoked directly by the trusted container entry point. Do not source candidate build files.
set -eu
exec 2>&1
export LC_ALL=C.UTF-8
mkdir /tmp/product /tmp/probes

compile() {
    find "$1" -name '*.java' -type f -print0 | xargs -0 -r javac '-J-Xlog:os*=off' -J-Xmx192m \
        --release 21 -encoding UTF-8 -proc:none -classpath "$2" -d "$3"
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
    *) exit 20 ;;
esac
