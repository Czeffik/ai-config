import { describe, expect, it } from "vitest";
import {
  jvmCheck,
  jvmMachineReceipt,
  jvmProvisionManifest,
  jvmReceiptMatchesCheck,
} from "../../src/domain/jvm-contracts.js";
import {
  jvmBuildNames,
  jvmCheckContextFixture,
  jvmCheckFixture,
  jvmDigest,
  jvmPackagingCheckFixture,
  jvmProvisionManifestFixture,
  jvmReceiptFixture,
} from "../fixtures/jvm-contracts.js";

describe("JVM check contracts", () => {
  it.each(jvmBuildNames)(
    "binds the fixed offline invocation for %s",
    (name) => {
      // given: an approved check with a typed task or lifecycle selection
      const check = jvmCheckFixture(name);
      // when: the pinned invocation and substitutions are parsed
      // then: only the pinned invocation is accepted
      const parsed = jvmCheck.parse(check);
      expect(parsed.argv).toEqual(check.argv);
      expect(Object.isFrozen(parsed.pins.buildTool)).toBe(true);
      expect(Object.isFrozen(parsed.assertions.suites[0]?.cases)).toBe(true);
      for (const argv of [
        ["sh", "-c", "echo pass"],
        [...check.argv, "-DskipTests"],
        check.argv.filter((arg) => arg !== "-o" && arg !== "--offline"),
        [name.includes("maven") ? "gradle" : "mvn", ...check.argv.slice(1)],
      ]) {
        expect(jvmCheck.safeParse({ ...check, argv }).success).toBe(false);
      }
    },
  );

  it("rejects unsafe roots, incomplete pins and inapplicable scope fields", () => {
    const check = jvmCheckFixture();
    for (const candidate of [
      { ...check, pins: { ...check.pins, workingRoot: "module/../other" } },
      { ...check, pins: { ...check.pins, dependencySnapshotDigest: "latest" } },
      {
        ...check,
        pins: { ...check.pins, limits: { ...check.pins.limits, pids: 0 } },
      },
      {
        ...check,
        pins: {
          ...check.pins,
          fixtures: [...check.pins.fixtures, ...check.pins.fixtures],
        },
      },
      { ...check, scope: "stage" },
      { ...check, cardId: undefined },
      { ...check, argv: [...check.argv, "test;curl"] },
      { ...check, name: "npm-test" },
    ]) {
      expect(jvmCheck.safeParse(candidate).success).toBe(false);
    }
  });

  it("requires intact wrapper files and executable modes on the wrapper variants", () => {
    const check = jvmCheckFixture();
    const wrapper = check.pins.buildTool.wrapper!;
    for (const replacement of [
      undefined,
      { ...wrapper, jar: undefined },
      { ...wrapper, script: { ...wrapper.script, mode: "100644" } },
      { ...wrapper, kind: "maven-only-script" },
    ]) {
      expect(
        jvmCheck.safeParse({
          ...check,
          pins: {
            ...check.pins,
            buildTool: { ...check.pins.buildTool, wrapper: replacement },
          },
        }).success,
      ).toBe(false);
    }
    const distribution = jvmCheckFixture("gradle-build");
    expect(
      jvmCheck.safeParse({
        ...distribution,
        pins: {
          ...distribution.pins,
          buildTool: { ...distribution.pins.buildTool, wrapper },
        },
      }).success,
    ).toBe(false);
  });

  it("requires approved distinct test identities across the three test levels", () => {
    const check = jvmCheckFixture();
    const [unit, integration, component] = check.assertions.suites;
    for (const suites of [
      [unit!, component!],
      [unit!, integration!, integration!, component!],
      [unit!, { ...integration!, cases: unit!.cases }, component!],
      [unit!, { ...integration!, cases: [] }, component!],
      [
        unit!,
        { ...integration!, runner: { kind: "maven-surefire" } },
        component!,
      ],
    ]) {
      expect(
        jvmCheck.safeParse({
          ...check,
          assertions: { ...check.assertions, suites },
        }).success,
      ).toBe(false);
    }
  });

  it("rejects secret-shaped strings, arbitrary commands and unknown keys in nested pins", () => {
    const check = jvmCheckFixture();
    const secret = "sk-proj-" + "X".repeat(40);
    for (const candidate of [
      { ...check, cardId: secret },
      { ...check, [secret]: true },
      { ...check, pins: { ...check.pins, argv: ["echo", "pass"] } },
      {
        ...check,
        assertions: {
          ...check.assertions,
          probes: [
            {
              ...check.assertions.probes[0],
              body: { kind: "contains", value: "Bearer " + secret },
            },
          ],
        },
      },
    ]) {
      const result = jvmCheck.safeParse(candidate);
      expect(result.success).toBe(false);
      if (!result.success)
        expect(JSON.stringify(result.error.issues)).not.toContain(secret);
    }
  });

  it("requires the single boot jar, pinned runtime, fixed entrypoint and exact Compose mapping", () => {
    const check = jvmPackagingCheckFixture();
    expect(jvmCheck.parse(check).packaging).toEqual(check.packaging);
    for (const packaging of [
      undefined,
      { ...check.packaging, runtimeImageRef: "eclipse-temurin:latest" },
      { ...check.packaging, entrypoint: ["sh", "-c", "java -jar /app.jar"] },
      { ...check.packaging, jarDestination: "/other.jar" },
      {
        ...check.packaging,
        compose: {
          ...check.packaging.compose,
          jarPath: "build/libs/other.jar",
        },
      },
      {
        ...check.packaging,
        compose: { ...check.packaging.compose, mounts: ["/host:/host"] },
      },
      { ...check.packaging, smoke: [] },
    ]) {
      expect(jvmCheck.safeParse({ ...check, packaging }).success).toBe(false);
    }
  });
});

describe("JVM machine evidence", () => {
  it.each(jvmBuildNames)(
    "matches immutable observed evidence for %s",
    (name) => {
      const check = jvmCheckFixture(name);
      const raw = jvmReceiptFixture(check);
      const receipt = jvmMachineReceipt.parse(raw);
      expect(receipt.passed).toBe(true);
      expect(Object.isFrozen(receipt.suites[0]?.protected)).toBe(true);
      expect(Object.isFrozen(raw.suites)).toBe(false);
      expect(
        jvmReceiptMatchesCheck(receipt, check, jvmCheckContextFixture()),
      ).toBe(true);
    },
  );

  it("rejects substitutions of approved identity, invocation, assertions and pins", () => {
    const check = jvmCheckFixture();
    const raw = jvmReceiptFixture(check);
    const context = jvmCheckContextFixture();
    for (const change of [
      { runId: "other-run" },
      { planRef: "other-plan" },
      { attemptId: "other-attempt" },
      { candidate: "c".repeat(40) },
      { recipeId: "other-recipe" },
      { cardId: "card-2" },
      { checkId: "gradle-build" },
      { argv: [...raw.argv, "-DskipTests"] },
      {
        assertions: {
          ...raw.assertions,
          artifact: { ...raw.assertions.artifact, maxBytes: 1 },
        },
      },
      { pins: { ...raw.pins, dependencySnapshotDigest: jvmDigest("1") } },
      {
        pins: { ...raw.pins, imageId: jvmDigest("0") },
        imageId: jvmDigest("0"),
      },
      {
        pins: { ...raw.pins, harnessDigest: jvmDigest("0") },
        checkerDigest: jvmDigest("0"),
      },
      { source: { ...raw.source, revisionCount: 21 } },
      { version: 1 },
    ]) {
      expect(
        jvmReceiptMatchesCheck({ ...raw, ...change }, check, context),
      ).toBe(false);
    }
    const { cardId: _cardId, ...stage } = check;
    expect(
      jvmReceiptMatchesCheck(raw, { ...stage, scope: "stage" }, context),
    ).toBe(false);
  });

  it("binds verified parent or final commit metadata to the expected executable version", () => {
    const check = jvmCheckFixture();
    const raw = jvmReceiptFixture(check);
    const context = jvmCheckContextFixture();
    const source = {
      kind: "verified-commit",
      revision: "d".repeat(40),
      abbreviatedRevision: "d".repeat(7),
      revisionCount: 21,
    } as const;
    const finalVersion = "1.21.ddddddd";
    const final = {
      ...raw,
      candidateKind: "head",
      candidate: source.revision,
      source,
      artifact: { ...raw.artifact, applicationVersion: finalVersion },
    };
    expect(
      jvmReceiptMatchesCheck(final, check, {
        ...context,
        candidateKind: "head",
        candidate: source.revision,
        source,
        applicationVersion: finalVersion,
      }),
    ).toBe(true);
    for (const change of [
      { candidateKind: "tree" },
      { candidate: context.candidate },
      { source: context.source },
    ]) {
      expect(jvmMachineReceipt.safeParse({ ...final, ...change }).success).toBe(
        false,
      );
    }
    expect(jvmReceiptMatchesCheck(final, check, context)).toBe(false);
    expect(
      jvmReceiptMatchesCheck(raw, check, {
        ...context,
        applicationVersion: "1.0.fake",
      }),
    ).toBe(false);
    expect(
      jvmReceiptMatchesCheck({ ...final, candidate: "c".repeat(40) }, check, {
        ...context,
        candidateKind: "head",
        candidate: source.revision,
        source,
        applicationVersion: finalVersion,
      }),
    ).toBe(false);
    expect(
      jvmMachineReceipt.safeParse({
        ...raw,
        artifact: { ...raw.artifact, applicationVersion: finalVersion },
      }).success,
    ).toBe(false);
  });

  it("retains uncertain cleanup for inspection without settling an attempt", () => {
    const check = jvmCheckFixture();
    const raw = {
      ...jvmReceiptFixture(check),
      cleanup: { kind: "unconfirmed" },
    };
    expect(jvmMachineReceipt.safeParse(raw).success).toBe(false);
    const unknown = jvmMachineReceipt.parse({
      ...jvmReceiptFixture(check),
      completion: { kind: "unknown" },
      passed: false,
    });
    expect(
      jvmReceiptMatchesCheck(unknown, check, jvmCheckContextFixture()),
    ).toBe(false);
    const pending = jvmMachineReceipt.parse({ ...raw, passed: false });
    expect(
      jvmReceiptMatchesCheck(pending, check, jvmCheckContextFixture()),
    ).toBe(false);
  });

  it("records a matching failure and refuses contradictory success claims", () => {
    const check = jvmCheckFixture();
    const raw = jvmReceiptFixture(check);
    const [unit, ...otherSuites] = raw.suites;
    const [probe] = raw.probes;
    for (const change of [
      { completion: { kind: "exited", exitCode: 1 } },
      { completion: { kind: "timed-out" } },
      { artifact: null },
      { probes: [] },
      { probes: [{ ...probe, artifactDigest: jvmDigest("0") }] },
      { probes: [{ ...probe, bodyMatched: false }] },
      { fixtures: [{ ...raw.fixtures[0], ready: false }] },

      { suites: [{ ...unit, protected: [] }, ...otherSuites] },
      {
        suites: [
          {
            ...unit,
            protected: [{ ...unit!.protected[0], outcome: "skipped" }],
          },
          ...otherSuites,
        ],
      },
      {
        suites: [
          {
            ...unit,
            protected: [{ ...unit!.protected[0], digest: jvmDigest("0") }],
          },
          ...otherSuites,
        ],
      },
      {
        suites: [
          { ...unit, reported: [{ ...unit!.reported[0], outcome: "failed" }] },
          ...otherSuites,
        ],
      },
      { suites: otherSuites },
    ]) {
      expect(jvmMachineReceipt.safeParse({ ...raw, ...change }).success).toBe(
        false,
      );
      const failure = { ...raw, ...change, passed: false };
      expect(jvmMachineReceipt.parse(failure).passed).toBe(false);
      expect(
        jvmReceiptMatchesCheck(failure, check, jvmCheckContextFixture()),
      ).toBe(true);
    }
    expect(jvmMachineReceipt.safeParse({ ...raw, passed: false }).success).toBe(
      false,
    );
    expect(
      jvmMachineReceipt.safeParse({
        ...raw,
        suites: [unit, unit, ...otherSuites],
        passed: false,
      }).success,
    ).toBe(false);
  });

  it("binds boot jar, normalized Compose, runtime image and packaged smoke evidence together", () => {
    const check = jvmPackagingCheckFixture();
    const raw = jvmReceiptFixture(check);
    expect(jvmReceiptMatchesCheck(raw, check, jvmCheckContextFixture())).toBe(
      true,
    );
    const packaged = raw.packaged!;
    for (const change of [
      null,
      { ...packaged, artifactDigest: jvmDigest("0") },
      { ...packaged, runtimeImageId: jvmDigest("0") },
      { ...packaged, mainClass: "example.OtherApplication" },
      { ...packaged, dockerfileConforms: false },
      { ...packaged, observedBootJars: 2 },
      { ...packaged, compose: { ...packaged.compose, port: 1234 } },
      { ...packaged, imageId: jvmDigest("1") },
      {
        ...packaged,
        smoke: packaged.smoke.map((probe) => ({
          ...probe,
          imageId: jvmDigest("1"),
        })),
      },
      { ...packaged, smoke: [] },
    ]) {
      expect(
        jvmMachineReceipt.safeParse({ ...raw, packaged: change }).success,
      ).toBe(false);
    }
  });
});

describe("JVM provision manifest", () => {
  it("accepts a pinned closure with immutable inventory and input identities", () => {
    const manifest = jvmProvisionManifestFixture();
    const parsed = jvmProvisionManifest.parse(manifest);
    expect(parsed).toEqual(manifest);
    expect(Object.isFrozen(parsed.inventory[0]?.requires)).toBe(true);
    expect(Object.isFrozen(parsed.inputs[0])).toBe(true);
  });

  it("rejects unknown versions, mutable coordinates, unsafe origin and ambiguous inventory", () => {
    const manifest = jvmProvisionManifestFixture();
    const [engine, core, ...toolInputs] = manifest.inventory;
    for (const change of [
      { version: 0 },
      {
        inventory: [
          engine,
          { ...core, version: "1.2-SNAPSHOT" },
          ...toolInputs,
        ],
      },
      {
        inventory: [
          engine,
          { ...core, version: "latest.release" },
          ...toolInputs,
        ],
      },
      {
        inventory: [
          engine,
          { ...core, origin: "https://user:password@example.test/core" },
          ...toolInputs,
        ],
      },
      {
        inventory: [
          engine,
          { ...core, origin: "https://example.test/core?token=redacted" },
          ...toolInputs,
        ],
      },
      { inventory: [engine, { ...core, id: engine?.id }, ...toolInputs] },
      { inventory: [engine, { ...core, path: engine?.path }, ...toolInputs] },
      {
        inventory: [{ ...engine, requires: ["missing"] }, core, ...toolInputs],
      },
      { inputs: [...manifest.inputs, ...manifest.inputs] },
      {
        inputs: manifest.inputs.filter(
          (input) => !input.path.endsWith("wrapper.jar"),
        ),
      },
      {
        inputs: manifest.inputs.map((input) =>
          input.path === "gradlew"
            ? { ...input, digest: jvmDigest("0") }
            : input,
        ),
      },
      { inventory: [engine, core] },
      {
        inventory: [
          engine,
          {
            ...core,
            origin: "https://repo.maven.apache.org/maven2-sibling/core.jar",
          },
          ...toolInputs,
        ],
      },
    ]) {
      expect(
        jvmProvisionManifest.safeParse({ ...manifest, ...change }).success,
      ).toBe(false);
    }
  });
});
