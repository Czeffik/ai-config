# Local Linux arm64 images. Build from the repository root with DOCKER_BUILDKIT=0,
# --pull=false and --network=none. Preflight both image IDs with docker image inspect.
FROM sha256:5be2de72020e933ab2be18918bcfaaa644d162dd370ea556dc2270c235c5ed77 AS jdk
FROM sha256:29c7aa180e2d0ab6a8ef00deb96ecd625ba76b061016b5bb52e314e60b72906a

COPY --from=jdk /opt/java/openjdk /opt/java/openjdk
COPY tests/evals/experiments/wallet-check.sh /opt/wallet/check.sh
COPY tests/evals/standards/java/replay-observer /opt/wallet/replay-observer
COPY tests/evals/standards/java/WalletReplay.java /opt/wallet/replay-observer/WalletReplay.java
COPY tests/evals/cases/projects/java/project/src/test/java/PublicChecks.java /opt/wallet/PublicChecks.java

# The runner supplies its own PATH and mounts /scratch as the only writable workspace.
# PublicChecks launches the product with `java` and checks the child's stderr exactly.
RUN printf '%s\n' '#!/bin/sh' 'exec /opt/java/openjdk/bin/java -Djava.io.tmpdir=/scratch -XX:ActiveProcessorCount=1 "$@"' > /usr/local/bin/java \
    && chmod 0755 /usr/local/bin/java /opt/wallet/replay-observer/bin/java \
    && /usr/local/bin/node --version \
    && /opt/java/openjdk/bin/javac --version
