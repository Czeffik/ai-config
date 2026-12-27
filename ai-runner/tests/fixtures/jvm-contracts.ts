import { verifyJvmBuildContext } from "../../src/domain/evidence.js";

export const jvmDigest = (digit: string) => `sha256:${digit.repeat(64)}`;

export const jvmBuildNames = [
  "maven-verify",
  "maven-wrapper-verify",
  "gradle-build",
  "gradle-wrapper-build",
] as const;

const mavenWrapper = {
  kind: "maven-only-script",
  script: { digest: jvmDigest("3"), mode: "100755" },
  properties: { digest: jvmDigest("4"), mode: "100644" },
};
const gradleWrapper = {
  kind: "gradle",
  script: { digest: jvmDigest("3"), mode: "100755" },
  properties: { digest: jvmDigest("4"), mode: "100644" },
  jar: { digest: jvmDigest("5"), mode: "100644" },
};

export function jvmCheckFixture(
  name: (typeof jvmBuildNames)[number] = "gradle-wrapper-build",
) {
  const maven = name.startsWith("maven");
  const wrapper = name.includes("wrapper");
  const argv = maven
    ? [
        wrapper ? "./mvnw" : "mvn",
        "-o",
        "-B",
        "-Pintegration",
        "clean",
        "verify",
      ]
    : [
        wrapper ? "./gradlew" : "gradle",
        "--offline",
        "--no-daemon",
        "--no-build-cache",
        "--rerun-tasks",
        "clean",
        "build",
        "componentTest",
      ];
  return {
    recipeId: "recipe-jvm-build",
    scope: "card",
    cardId: "card-1",
    name,
    argv,
    selection: maven
      ? { kind: "maven", lifecycle: "verify", profiles: ["integration"] }
      : { kind: "gradle", tasks: ["clean", "build", "componentTest"] },
    pins: {
      platform: "linux/amd64",
      workingRoot: ".",
      imageId: jvmDigest("a"),
      harnessDigest: jvmDigest("b"),
      dependencySnapshotDigest: jvmDigest("c"),
      jdk: {
        vendor: "temurin",
        version: "27.0.1+2",
        distributionDigest: jvmDigest("0"),
      },
      buildTool: {
        kind: maven ? "maven" : "gradle",
        version: maven ? "3.9.9" : "9.8.0",
        distributionDigest: jvmDigest("1"),
        ...(wrapper ? { wrapper: maven ? mavenWrapper : gradleWrapper } : {}),
      },
      fixtures: [
        { id: "database", imageId: jvmDigest("2"), digest: jvmDigest("d") },
      ],
      limits: {
        timeoutSeconds: 240,
        outputBytes: 65536,
        scratchBytes: 536870912,
        memoryBytes: 536870912,
        cpuMillis: 1000,
        pids: 128,
      },
    },
    assertions: {
      exit: "zero",
      artifact: {
        path: maven ? "target/service.jar" : "build/libs/service.jar",
        maxBytes: 134217728,
        version: { kind: "git-derived", prefix: "1" },
      },
      suites: ["unit", "integration", "component"].map((level, index) => ({
        level,
        runner: maven
          ? { kind: index === 0 ? "maven-surefire" : "maven-failsafe" }
          : {
              kind: "gradle-test",
              task: ["test", "integrationTest", "componentTest"][index]!,
            },
        reportsDirectory: maven
          ? index === 0
            ? "target/surefire-reports"
            : "target/failsafe-reports"
          : `build/test-results/${level}`,
        engineDigest: jvmDigest("e"),
        cases: [
          { id: `example.${level}.shouldRespond`, digest: jvmDigest("6") },
        ],
      })),
      probes: [jvmHttpAssertion("openapi")],
    },
  };
}

function jvmHttpAssertion(id: string) {
  return {
    id,
    path: "/v3/api-docs",
    status: 200,
    contentType: "application/json",
    body: { kind: "contains", value: '"openapi"' },
    maxBodyBytes: 65536,
  };
}

export function jvmPackagingCheckFixture() {
  const base = jvmCheckFixture();
  return {
    ...base,
    name: "spring-boot-package",
    recipeId: "recipe-spring-boot-package",
    packaging: {
      policy: "spring-boot-single-jar-v1",
      mainClass: "example.ServiceApplication",
      runtimeImageId: jvmDigest("7"),
      runtimeImageRef: `docker.io/library/eclipse-temurin@${jvmDigest("8")}`,
      dockerfilePath: "Dockerfile",
      jarDestination: "/app.jar",
      entrypoint: ["java", "-jar", "/app.jar"],
      compose: {
        path: "docker-compose.yaml",
        parserDigest: jvmDigest("8"),
        service: "app",
        image: "example-app",
        jarPath: base.assertions.artifact.path,
        port: 8080,
      },
      smoke: [jvmHttpAssertion("boot-openapi")],
    },
  };
}

export function jvmCheckContextFixture() {
  return {
    planRef: "plan-ref-1",
    runId: "run-1",
    attemptId: "check-attempt-1",
    candidate: "b".repeat(40),
    candidateKind: "tree" as const,
    checkerDigest: jvmDigest("b"),
    imageId: jvmDigest("a"),
    applicationVersion: "1.20.aaaaaaa",
    source: {
      kind: "verified-parent" as const,
      revision: "a".repeat(40),
      abbreviatedRevision: "a".repeat(7),
      revisionCount: 20,
    },
  };
}

export function verifiedCardContextFixture() {
  const { runId, planRef, attemptId, candidate, source } =
    jvmCheckContextFixture();
  const subject = {
    runId,
    planRef,
    phase: "ordinary-card" as const,
    tree: candidate,
    head: source.revision,
    sourceId: "source-1",
    generation: 1,
  };
  const jvmBuild = verifyJvmBuildContext(subject, { ...subject, source });
  if (!jvmBuild) throw Error("Invalid verified card fixture");
  return { runId, planRef, attemptId, candidate, jvmBuild };
}

function observedProbe(id: string) {
  return {
    id,
    artifactDigest: jvmDigest("9"),
    status: 200,
    contentType: "application/json",
    bodyDigest: jvmDigest("f"),
    bodyBytes: 89,
    bodyMatched: true,
  };
}

export function jvmReceiptFixture(
  check:
    | ReturnType<typeof jvmCheckFixture>
    | ReturnType<typeof jvmPackagingCheckFixture> = jvmCheckFixture(),
) {
  const { name, ...recipe } = check;
  const { applicationVersion, ...context } = jvmCheckContextFixture();
  const artifact = {
    path: check.assertions.artifact.path,
    digest: jvmDigest("9"),
    bytes: 42,
    applicationVersion,
  };
  return {
    ...recipe,
    ...context,
    version: 2,
    kind: "check",
    id: "receipt-1",
    checkId: name,
    completion: { kind: "exited", exitCode: 0 },
    artifact,
    suites: check.assertions.suites.map((suite) => ({
      level: suite.level,
      reportDigest: jvmDigest("a"),
      reported: suite.cases.map(({ id }) => ({ id, outcome: "passed" })),
      protected: suite.cases.map(({ id, digest }) => ({
        id,
        digest,
        outcome: "passed",
      })),
      engineDigest: suite.engineDigest,
    })),
    probes: check.assertions.probes.map(({ id }) => observedProbe(id)),
    fixtures: check.pins.fixtures.map((fixture) => ({
      ...fixture,
      ready: true,
    })),
    cleanup: { kind: "confirmed", proofDigest: jvmDigest("f") },
    ...("packaging" in check
      ? {
          packaged: {
            runtimeImageId: check.packaging.runtimeImageId,
            imageId: jvmDigest("0"),
            artifactDigest: artifact.digest,
            mainClass: check.packaging.mainClass,
            observedBootJars: 1,
            dockerfileDigest: jvmDigest("2"),
            dockerfileConforms: true,
            compose: {
              ...check.packaging.compose,
              resolvedDigest: jvmDigest("3"),
            },
            smoke: check.packaging.smoke.map(({ id }) => ({
              ...observedProbe(id),
              imageId: jvmDigest("0"),
            })),
          },
        }
      : {}),
    passed: true,
  };
}

export function jvmProvisionManifestFixture() {
  return {
    kind: "jvm-provision",
    version: 1,
    pins: jvmCheckFixture().pins,
    inputs: [
      { path: "build.gradle", digest: jvmDigest("b") },
      { path: "gradlew", digest: jvmDigest("3") },
      { path: "gradle/wrapper/gradle-wrapper.jar", digest: jvmDigest("5") },
      {
        path: "gradle/wrapper/gradle-wrapper.properties",
        digest: jvmDigest("4"),
      },
    ],
    origins: ["https://repo.maven.apache.org/maven2/"],
    inventory: [
      {
        id: "app-engine",
        kind: "test-engine",
        version: "6.1.3",
        path: "cache/engine.jar",
        digest: jvmDigest("e"),
        origin:
          "https://repo.maven.apache.org/maven2/org/example/engine/6.1.3/engine-6.1.3.jar",
        requires: ["app-core"],
      },
      {
        id: "app-core",
        kind: "dependency",
        version: "1.2.3",
        path: "cache/core.jar",
        digest: jvmDigest("6"),
        origin:
          "https://repo.maven.apache.org/maven2/org/example/core/1.2.3/core-1.2.3.jar",
        requires: [],
      },
      {
        id: "temurin",
        kind: "jdk",
        version: "27.0.1+2",
        path: "jdk/archive.tar.gz",
        digest: jvmDigest("0"),
        origin:
          "https://repo.maven.apache.org/maven2/example/jdk/27.0.1+2/archive.tar.gz",
        requires: [],
      },
      {
        id: "gradle",
        kind: "build-tool",
        version: "9.8.0",
        path: "gradle/archive.zip",
        digest: jvmDigest("1"),
        origin:
          "https://repo.maven.apache.org/maven2/example/gradle/9.8.0/archive.zip",
        requires: [],
      },
      {
        id: "database",
        kind: "service-fixture",
        version: "17.2",
        path: "fixtures/database.tar",
        digest: jvmDigest("d"),
        origin:
          "https://repo.maven.apache.org/maven2/example/database/17.2/database.tar",
        requires: [],
      },
    ],
  };
}
