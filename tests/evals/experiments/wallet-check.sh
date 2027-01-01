#!/bin/sh
# Current task gates run this frozen wrapper at /candidate.
set -eu

suite=$1
product=/scratch/product
tests=/scratch/tests
mkdir "$product" "$tests"

compile() {
    root=$1
    classpath=$2
    destination=$3
    find "$root" -type f -name '*.java' -exec /opt/java/openjdk/bin/javac \
        '-J-Xlog:os*=off' -J-Xmx128m -J-XX:ActiveProcessorCount=1 \
        --release 21 -encoding UTF-8 -proc:none -cp "$classpath" -d "$destination" {} +
}

require_file() {
    if ! test -f "$1"; then
        printf 'Missing %s\n' "$1" >&2
        exit 1
    fi
}

compile src/main/java "$product" "$product" >&2
require_file "$product/desk/Main.class"

case "$suite" in
    public)
        compile /opt/wallet/PublicChecks.java "$tests" "$tests" >&2
        java '-Xlog:os*=off' -Xmx64m -Dproduct="$product" -cp "$tests" PublicChecks >&2
        ;;
    submitted)
        require_file src/test/java/SubmissionTests.java
        compile src/test/java "$product" "$tests" >&2
        require_file "$tests/SubmissionTests.class"
        if test -f "$product/SubmissionTests.class"; then
            echo 'SubmissionTests belongs in src/test/java only' >&2
            exit 1
        fi
        /bin/sh /opt/wallet/replay-observer/observe.sh "$product" /opt/java/openjdk/bin/javac \
            /usr/local/bin/java '-Xlog:os*=off' -Xmx96m -ea -Dproduct="$product" \
            -cp "$product:$tests" SubmissionTests >&2
        ;;
    *) exit 2 ;;
esac

printf 'wallet %s command passed\n' "$suite"
