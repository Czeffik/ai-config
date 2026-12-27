import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { probeRunning } from "../../fixtures/checks/probe.js";
import { markerExists, waitForEvidence } from "../../fixtures/readiness.js";
import { receiptAuthorizesPass } from "../../../src/domain/evidence.js";
import { executionMatches } from "../../../src/domain/conflicts/checks.js";
import {
  OfflineChecker,
  checkContainerName,
  checkerProfileDigest,
  type CheckerAuthority,
  type CheckerStartEvidence,
  type OfflineCheckRequest,
} from "../../../src/infrastructure/checks/index.js";
import {
  expectedBehavior,
  fakePass,
  refund,
  files,
  gitTree,
  harness,
  isolationProbe,
  pythonImage,
  request,
} from "../../fixtures/checks/refund.js";

const dockerExecutable =
  process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ?? "/usr/local/bin/docker";
const dockerSocket =
  process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock";
const enabled = process.env.AI_RUNNER_CHECKS_DOCKER === "1";
const configuredImage = process.env.AI_RUNNER_CHECKS_IMAGE;
if (enabled && !/^sha256:[0-9a-f]{64}$/.test(configuredImage ?? ""))
  throw Error(
    "Set AI_RUNNER_CHECKS_IMAGE to the immutable ID of the local checker image when AI_RUNNER_CHECKS_DOCKER=1",
  );
const image = configuredImage ?? pythonImage;

function checker(
  trusted?: ReturnType<typeof request>,
  executable = dockerExecutable,
) {
  return new OfflineChecker({
    dockerExecutable: executable,
    dockerSocket,
    authority: trusted ? makeAuthority(trusted) : { readStart: () => null },
    harnesses: [harness],
  });
}

function makeAuthority(input: ReturnType<typeof request>): CheckerAuthority {
  const { attempt, profile, effect } = input;
  return {
    readStart: () => ({
      start: { ...effect, attempt },
      reservation: {
        id: attempt.id,
        owner: attempt.subject.owner,
        expectedVersion: attempt.expectedVersion,
        target: { kind: "ordinary-check", attempt },
      },
      approval: {
        owner: attempt.subject.owner,
        profile,
        digest: checkerProfileDigest(profile),
      },
    }),
  };
}

function run(
  input: ReturnType<typeof request>,
  signal?: AbortSignal,
  executable?: string,
) {
  return checker(input, executable).run(input, signal);
}

describe("approved checker admission", () => {
  const tree = "a".repeat(40);

  it("requires the executing reservation and verified model termination before work", async () => {
    // given: an unresolved model process for the reserved checker
    const input = request(tree, image, files());
    // when: the checker is requested
    const result = await checker(input).run({
      ...input,
      effect: { ...input.effect, modelTermination: "uncertain" },
    });
    // then: it returns a bounded preflight rejection
    expect(result).toMatchObject({
      kind: "blocked",
      reason: "unverified-start",
      cleanup: "not-needed",
    });
  });

  it("rejects changed recipes, harnesses and invalid runtime limits", async () => {
    const input = request(tree, image, files());
    const changed = {
      ...harness,
      probes: [{ ...harness.probes[0]!, input: "different reviewed input" }],
    };
    for (const invalid of [
      {
        ...input,
        attempt: {
          ...input.attempt,
          recipe: { ...input.attempt.recipe, argv: ["sh", "-c"] },
        },
      },
      request(tree, image, files(), changed),
      {
        ...input,
        attempt: { ...input.attempt, recipe: input.profile.checks[1]! },
      },
      {
        ...input,
        attempt: {
          ...input.attempt,
          checker: {
            ...input.attempt.checker,
            imageId: "sha256:" + "f".repeat(64),
          },
        },
      },
      {
        ...input,
        profile: {
          ...input.profile,
          limits: { ...input.profile.limits, timeoutSeconds: 0 },
        },
      },
      {
        ...input,
        profile: {
          ...input.profile,
          checker: { ...input.profile.checker, imageId: "python:3.12-slim" },
        },
      },
    ]) {
      // when: an unapproved execution is requested
      const command = invalid as unknown as ReturnType<typeof request>;
      const result = await run(command);
      // then: no Docker process is needed
      expect(result).toMatchObject({
        kind: "blocked",
        cleanup: "not-needed",
      });
      if (result.kind === "blocked") {
        expect(["invalid-approval", "unverified-start"]).toContain(
          result.reason,
        );
      }
    }
  });

  it("rejects mismatched bytes, unsafe file names and unsupported modes before Docker", async () => {
    const input = request(tree, image, files());
    for (const candidate of [
      input.candidate,
      [{ ...input.candidate[0]!, path: "../outside" }],
      [{ ...input.candidate[0]!, mode: "120000" }],
    ]) {
      expect(
        await checker(input).run({
          ...input,
          candidate,
        } as unknown as OfflineCheckRequest),
      ).toMatchObject({
        kind: "blocked",
        reason: "invalid-candidate",
        cleanup: "not-needed",
      });
    }
  });

  it("rejects a changed durable subject or limits before opening Docker", async () => {
    const input = request(tree, image, files());
    const changed = [
      {
        ...input,
        attempt: {
          ...input.attempt,
          subject: { ...input.attempt.subject, sourceId: "replaced" },
        },
      },
      {
        ...input,
        profile: {
          ...input.profile,
          limits: { ...input.profile.limits, outputBytes: 2048 },
        },
      },
    ];
    for (const candidate of changed) {
      expect(await checker(input).run(candidate)).toMatchObject({
        kind: "blocked",
        reason: "unverified-start",
        cleanup: "not-needed",
      });
    }
  });

  it("requires the historical reservation and exact approved plan evidence", async () => {
    const input = request(tree, image, files());
    const evidence = makeAuthority(input).readStart(
      input.attempt.subject.owner,
      input.attempt.id,
    )!;
    for (const stale of [
      null,
      { ...evidence, start: { ...evidence.start, generation: 3 } },
      {
        ...evidence,
        start: { ...evidence.start, modelTermination: "running" as const },
      },
      {
        ...evidence,
        reservation: { ...evidence.reservation, expectedVersion: 1 },
      },
      {
        ...evidence,
        reservation: {
          ...evidence.reservation,
          target: {
            ...evidence.reservation.target,
            attempt: { ...input.attempt, reservedVersion: 4 },
          },
        },
      },
      {
        ...evidence,
        approval: { ...evidence.approval, digest: "sha256:" + "f".repeat(64) },
      },
      {
        ...evidence,
        approval: {
          ...evidence.approval,
          owner: { ...evidence.approval.owner, planRef: "old-plan" },
        },
      },
    ] satisfies readonly (CheckerStartEvidence | null)[]) {
      const verifier = new OfflineChecker({
        dockerExecutable,
        dockerSocket,
        harnesses: [harness],
        authority: { readStart: () => stale },
      });
      expect(await verifier.run(input)).toMatchObject({
        kind: "blocked",
        reason: "unverified-start",
        cleanup: "not-needed",
      });
    }
  });

  it("stops waiting for a probe when the checker has already cancelled", async () => {
    // given: admission will end without creating a container
    const stopped = checker().run(
      request(tree, image, files()),
      AbortSignal.abort(),
    );
    let observations = 0;
    // when: readiness is requested for this attempt
    const waiting = waitForEvidence(
      "checker probe",
      stopped,
      AbortSignal.timeout(1000),
      () => {
        observations++;
        return false;
      },
    );
    // then: the terminal result ends the wait without repeated daemon queries
    await expect(waiting).rejects.toThrow("checker probe");
    expect(observations).toBeLessThanOrEqual(1);
    expect(await stopped).toMatchObject({
      kind: "blocked",
      reason: "cancelled",
    });
  });

  it("leaves a pre-cancelled check untouched", async () => {
    const result = await checker().run(
      request(tree, image, files()),
      AbortSignal.abort(),
    );
    expect(result).toMatchObject({
      kind: "blocked",
      reason: "cancelled",
      cleanup: "not-needed",
    });
  });
});

describe.runIf(enabled)(
  "Docker checker against an approved offline fixture image",
  () => {
    function checkerFixture() {
      const root = mkdtempSync(join(tmpdir(), "runner-checks-"));
      function docker(...args: string[]) {
        return execFileSync(
          dockerExecutable,
          ["--host", `unix://${dockerSocket}`, "--config", root, ...args],
          {
            env: { HOME: root, PATH: "/usr/bin:/bin" },
            encoding: "utf8",
            timeout: 5000,
          },
        );
      }

      function fixture(candidate = files(), imageId = image) {
        return request(gitTree(root, candidate), imageId, candidate);
      }

      function noOwnedContainers(containers: readonly string[]) {
        const listing = docker("ps", "-aq", "--no-trunc");
        expect(containers.length).toBeGreaterThan(0);
        for (const id of containers)
          expect(listing.split("\n")).not.toContain(id);
      }

      return {
        root,
        fixture,
        noOwnedContainers,
        [Symbol.dispose]: () => rmSync(root, { force: true, recursive: true }),
      };
    }

    // The test runner allows the 30s checker deadline, 10s cleanup and the daemon assertion.
    const multiContainerTimeoutMs = 50_000;
    const shortCheckerTimeoutMs = 25_000;

    it(
      "runs offline as non-root on the exact candidate and returns domain-compatible evidence",
      // Only this probe needs an ambient host value in the Vitest worker.
      { concurrent: false, timeout: multiContainerTimeoutMs },
      async () => {
        using owned = checkerFixture();
        const { root, fixture, noOwnedContainers } = owned;
        // given: the real Git tree, an approved immutable image and a host sentinel
        const sentinel = join(root, "host-sentinel");
        writeFileSync(sentinel, "original");

        const inspectNpm = `
        const assert = require("node:assert/strict");
        assert.equal(process.cwd(), "/candidate");
        assert.equal(process.env.npm_lifecycle_event, "test");
        assert.equal(process.env.npm_package_json, "/candidate/package.json");
      `;
        const input = fixture(files(isolationProbe(sentinel), inspectNpm));
        // when: the trusted check runs
        const previous = process.env.HOST_CHECK_SECRET;
        let result;
        try {
          process.env.HOST_CHECK_SECRET = "fixture-only";
          result = await run(input);
        } finally {
          if (previous === undefined) delete process.env.HOST_CHECK_SECRET;
          else process.env.HOST_CHECK_SECRET = previous;
        }
        // then: the independent digest and observed exit authorize the exact attempt
        expect(result, JSON.stringify(result)).toMatchObject({
          kind: "observed",
          disposition: "passed",
          cleanup: "confirmed",
        });
        if (result.kind !== "observed") throw new Error(JSON.stringify(result));
        expect(
          executionMatches(input.attempt, {
            id: result.receipt.id,
            attemptId: input.attempt.id,
            subject: input.attempt.subject,
            startedVersion: input.effect.startedVersion,
            observedVersion: input.effect.generation,
            receipt: result.receipt,
          }),
        ).toBe(true);
        expect(
          receiptAuthorizesPass(result.receipt, input.attempt.recipe, {
            runId: input.attempt.subject.owner.runId,
            planRef: input.attempt.subject.owner.planRef,
            attemptId: input.attempt.id,
            candidate: "f".repeat(40),
            checkerDigest: input.attempt.checker.digest,
            imageId: input.attempt.checker.imageId,
          }),
        ).toBe(false);
        // and: the private host file, original Git tree and image are isolated
        expect(readFileSync(sentinel, "utf8")).toBe("original");
        expect(result.containers).toHaveLength(2);
        if (result.receipt.version !== 1)
          throw new Error("Expected npm fixture");
        expect(result.receipt.observedDigest).toBe(
          harness.probes[0]!.expectedArtifactDigest,
        );
        expect(result.probe?.outputDigest).toBe(
          harness.probes[0]!.expectedDigest,
        );
        expect(readFileSync(join(root, "fixture", "refund.py"))).toEqual(
          input.candidate[2]!.bytes,
        );
        noOwnedContainers(result.containers);
      },
    );

    it(
      "rejects an incorrect refund even when submitted tests and assertions claim pass",
      async () => {
        using owned = checkerFixture();
        const { fixture, noOwnedContainers } = owned;
        // given: an incorrect refund, a counterfeit pass and the expected file contents
        const main = `print(${JSON.stringify(refund.trim())})`;
        const test = `require("node:fs").writeFileSync("refund.py", ${JSON.stringify(main)}); console.log("PASS card-check");`;
        const input = fixture(files(fakePass, test));
        // when: the trusted harness supplies its own input to a fresh copy
        const result = await run(input);
        // then: the observed behavior disagrees and no raw transcript is surfaced
        expect(result).toMatchObject({
          kind: "observed",
          disposition: "assertion-failed",
          cleanup: "confirmed",
          receipt: { passed: false, observedExitCode: 0 },
        });
        expect(JSON.stringify(result)).not.toContain("12500");
        noOwnedContainers(result.containers);
      },
      multiContainerTimeoutMs,
    );

    it.each([
      ["missing", 'Path("evidence/result.txt").unlink()'],
      ["wrong", 'Path("evidence/result.txt").write_text("wrong artifact")'],
      [
        "symlink",
        'Path("evidence/result.txt").rename("evidence/elsewhere"); Path("evidence/result.txt").symlink_to("elsewhere")',
      ],
      [
        "symlinked parent",
        'Path("evidence").rename("elsewhere"); Path("evidence").symlink_to("elsewhere")',
      ],
    ])(
      "rejects a %s approved artifact even with correct behavioral output",
      async (kind, modify) => {
        using owned = checkerFixture();
        const { fixture, noOwnedContainers } = owned;
        const input = fixture(files(expectedBehavior + "\n" + modify));
        const result = await run(input);
        expect(result).toMatchObject({
          kind: "observed",
          disposition: "assertion-failed",
          cleanup: "confirmed",
          receipt: { passed: false, observedExitCode: 0 },
          probe: { exitCode: 0, passed: true },
        });
        if (result.kind === "observed") {
          if (result.receipt.version !== 1)
            throw new Error("Expected npm fixture");
          if (kind === "wrong")
            expect(result.receipt.observedDigest).toMatch(/^sha256:/);
          else expect(result.receipt.observedDigest).toBeNull();
        }
        noOwnedContainers(result.containers);
      },
      multiContainerTimeoutMs,
    );

    it.each([17, 125, 126, 127])(
      "keeps the approved npm exit distinct from failed probe exit %i",
      async (exit) => {
        using owned = checkerFixture();
        const { fixture, noOwnedContainers } = owned;
        const input = fixture(
          files(expectedBehavior + `\nimport sys\nsys.exit(${exit})`),
        );
        const result = await run(input);
        expect(result).toMatchObject({
          kind: "observed",
          disposition: "assertion-failed",
          receipt: { passed: false, observedExitCode: 0, observedDigest: null },
          probe: { exitCode: exit, passed: false },
        });
        expect(result.containers).toHaveLength(2);
        noOwnedContainers(result.containers);
      },
      multiContainerTimeoutMs,
    );

    it(
      "blocks an unavailable fixed probe executable without a candidate failure receipt",
      async () => {
        using owned = checkerFixture();
        const { root, noOwnedContainers } = owned;
        const probe = {
          ...harness.probes[0]!,
          argv: ["/usr/local/bin/runner-check-fixture-probe-absent"] as const,
        };
        const missingProbe = { ...harness, probes: [probe] };
        const candidate = files();
        const input = request(
          gitTree(root, candidate),
          image,
          candidate,
          missingProbe,
        );
        const verifier = new OfflineChecker({
          dockerExecutable,
          dockerSocket,
          authority: makeAuthority(input),
          harnesses: [missingProbe],
        });
        const result = await verifier.run(input);
        expect(result).toMatchObject({
          kind: "blocked",
          reason: "docker-error",
          cleanup: "confirmed",
        });
        expect(result).not.toHaveProperty("receipt");
        expect(result.containers).toHaveLength(2);
        noOwnedContainers(result.containers);
      },
      multiContainerTimeoutMs,
    );

    it.each([
      ["missing", { private: true, scripts: {} }],
      ["blank", { private: true, scripts: { test: "  \t " } }],
    ])(
      "blocks a package with a %s approved test script before Docker",
      async (_description, manifest) => {
        using owned = checkerFixture();
        const { fixture } = owned;
        const candidate = files().map((entry) =>
          entry.path === "package.json"
            ? { ...entry, bytes: Buffer.from(JSON.stringify(manifest)) }
            : entry,
        );
        const result = await run(fixture(candidate));
        expect(result).toMatchObject({
          kind: "blocked",
          reason: "required-test-missing",
          cleanup: "not-needed",
          containers: [],
        });
        expect(result).not.toHaveProperty("receipt");
      },
      multiContainerTimeoutMs,
    );

    it.each([
      { exit: 7, script: "node test.cjs" },
      { exit: 125, script: "node test.cjs" },
      { exit: 126, script: "node test.cjs" },
      { exit: 127, script: "ai-runner-fixture-command-is-absent" },
    ])(
      "records the real npm exit $exit even when the refund output would be correct",
      async ({ exit, script }) => {
        using owned = checkerFixture();
        const { fixture, noOwnedContainers } = owned;
        // given: a submitted test that exits nonzero, including a missing test dependency
        const input = fixture(
          files(undefined, `process.exit(${exit})`, script),
        );
        // when: npm actually runs the submitted package test in Docker
        const result = await run(input);
        // then: it returns a failed check receipt for the settled npm process
        expect(result).toMatchObject({
          kind: "observed",
          disposition: "required-test-failed",
          receipt: { passed: false, observedExitCode: exit },
          cleanup: "confirmed",
          probe: null,
        });
        expect(result.containers).toHaveLength(1);
        noOwnedContainers(result.containers);
      },
      multiContainerTimeoutMs,
    );

    it(
      "does not accept completion bytes printed by the submitted test",
      async () => {
        using owned = checkerFixture();
        const { fixture, noOwnedContainers } = owned;
        const fixtureScript =
          "process.stdout.write(Buffer.from([0])); process.stderr.write(Buffer.from([127])); process.exitCode = 7;";
        const result = await run(fixture(files(undefined, fixtureScript)));
        expect(result).toMatchObject({
          kind: "observed",
          disposition: "required-test-failed",
          receipt: { passed: false, observedExitCode: 7 },
          cleanup: "confirmed",
        });
        noOwnedContainers(result.containers);
      },
      multiContainerTimeoutMs,
    );

    it(
      "caps submitted diagnostics independently of the completion byte",
      async () => {
        using owned = checkerFixture();
        const { fixture, noOwnedContainers } = owned;
        const fixtureScript = 'process.stdout.write("x".repeat(8192));';
        const result = await run(fixture(files(undefined, fixtureScript)));
        expect(result).toMatchObject({
          kind: "blocked",
          reason: "output-limit",
          cleanup: "confirmed",
        });
        expect(result).not.toHaveProperty("receipt");
        noOwnedContainers(result.containers);
      },
      multiContainerTimeoutMs,
    );

    it(
      "blocks a trusted bootstrap failure before running npm",
      async () => {
        using owned = checkerFixture();
        const { fixture, noOwnedContainers } = owned;
        // given: an available image whose trusted runtime tools are incomplete
        const setupFailureImage =
          process.env.AI_RUNNER_CHECKS_SETUP_FAILURE_IMAGE ?? pythonImage;
        const input = fixture(files(), setupFailureImage);
        // when: Docker creates and starts the submitted-check container
        const result = await run(input);
        // then: a missing trusted runtime yields no candidate-failure receipt
        expect(result).toMatchObject({
          kind: "blocked",
          reason: "docker-error",
          cleanup: "confirmed",
        });
        expect(result).not.toHaveProperty("receipt");
        expect(result.containers).toHaveLength(1);
        noOwnedContainers(result.containers);
      },
      multiContainerTimeoutMs,
    );

    it(
      "treats a skipped output as a missing required assertion",
      async () => {
        using owned = checkerFixture();
        const { fixture, noOwnedContainers } = owned;
        const result = await run(fixture(files("pass")));
        expect(result).toMatchObject({
          kind: "observed",
          disposition: "assertion-failed",
          receipt: { passed: false, observedDigest: null },
          cleanup: "confirmed",
        });
        noOwnedContainers(result.containers);
      },
      multiContainerTimeoutMs,
    );

    it(
      "does not pull an uninstalled image",
      async () => {
        using owned = checkerFixture();
        const { fixture } = owned;
        const input = fixture(files(), "sha256:" + "f".repeat(64));
        const result = await run(input);
        expect(result).toMatchObject({
          kind: "blocked",
          reason: "image-unavailable",
          cleanup: "not-needed",
          containers: [],
        });
      },
      multiContainerTimeoutMs,
    );

    it(
      "bounds combined stdout and stderr and confirms cleanup",
      async () => {
        using owned = checkerFixture();
        const { fixture, noOwnedContainers } = owned;
        const result = await run(
          fixture(
            files(
              "import sys\nprint('x' * 3000)\nprint('y' * 3000, file=sys.stderr)",
            ),
          ),
        );
        expect(result).toMatchObject({
          kind: "blocked",
          reason: "output-limit",
          cleanup: "confirmed",
        });
        expect(JSON.stringify(result)).not.toContain("x".repeat(40));
        noOwnedContainers(result.containers);
      },
      multiContainerTimeoutMs,
    );

    it(
      "times out and removes the exact owned container",
      async () => {
        using owned = checkerFixture();
        const { fixture, noOwnedContainers } = owned;
        const input = fixture(files("import time\ntime.sleep(90)"));
        const result = await run({
          ...input,
          profile: {
            ...input.profile,
            limits: { ...input.profile.limits, timeoutSeconds: 3 },
          },
        });
        expect(result).toMatchObject({
          kind: "blocked",
          reason: "timeout",
          cleanup: "confirmed",
        });
        noOwnedContainers(result.containers);
      },
      shortCheckerTimeoutMs,
    );

    it.for(["cancelled", "timeout"] as const)(
      "blocks %s during delayed final cleanup",
      // The monotonic clock probe affects this process, including sibling cases.
      { concurrent: false, timeout: 35_000 },
      async (reason, { signal }) => {
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
        using owned = checkerFixture();
        const { root, fixture, noOwnedContainers } = owned;
        const fixtureInput = fixture();
        const input = {
          ...fixtureInput,
          profile: {
            ...fixtureInput.profile,
            limits: {
              ...fixtureInput.profile.limits,
              timeoutSeconds: 4,
            },
          },
        };
        const artifactRead = join(root, "artifact-read");
        const ready = join(root, "cleanup-started");
        const release = join(root, "release-cleanup");
        const executable = join(root, "docker-fixture");
        const probe = checkContainerName(
          input.attempt,
          input.effect.generation,
          "probe",
        );
        const quote = (part: string) =>
          "'" + part.replaceAll("'", "'\\''") + "'";
        writeFileSync(
          executable,
          `#!/bin/sh
if [ "$5 $6 $7" = "container exec --user" ]; then
  ${quote(dockerExecutable)} "$@"
  status=$?
  if [ "$status" -eq 0 ]; then
    printf '%s\\n' "$9" > ${quote(artifactRead)}
  fi
  exit "$status"
fi
if [ "$5 $6 $7" = "container rm --force" ]; then
  name=$(${quote(dockerExecutable)} "$1" "$2" "$3" "$4" inspect --format '{{.Name}}' "$8")
  if [ "$name" = ${quote("/" + probe)} ] &&
     [ -f ${quote(artifactRead)} ] && [ "$(/bin/cat ${quote(artifactRead)})" = "$8" ]; then
    : > ${quote(ready)}
    while [ ! -e ${quote(release)} ]; do /bin/sleep .02; done
  fi
fi
exec ${quote(dockerExecutable)} "$@"
`,
          { mode: 0o700 },
        );
        const controller = new AbortController();
        // Isolate checker time from Docker startup latency. Real process and
        // poll timers still bound readiness and the cleanup command.
        let checkerNow = performance.now();
        using _checkerClock = vi
          .spyOn(performance, "now")
          .mockImplementation(() => checkerNow);
        const resolving = run(input, controller.signal, executable);
        try {
          await waitForEvidence("checker cleanup", resolving, deadline, () =>
            markerExists(ready),
          );
          if (reason === "cancelled") controller.abort();
          else checkerNow += input.profile.limits.timeoutSeconds * 1000 + 1;
        } catch (error) {
          controller.abort();
          throw error;
        } finally {
          try {
            writeFileSync(release, "");
          } finally {
            const stopped = await resolving;
            if (stopped.containers.length)
              noOwnedContainers(stopped.containers);
          }
        }
        const result = await resolving;
        expect(result).toMatchObject({
          kind: "blocked",
          reason,
          cleanup: "confirmed",
        });
        expect(result).not.toHaveProperty("receipt");
        expect(result.containers).toHaveLength(2);
      },
    );

    it(
      "cancels a running checker and confirms owned cleanup",
      async ({ signal }) => {
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
        using owned = checkerFixture();
        const { root, fixture, noOwnedContainers } = owned;
        const input = fixture(files("import time\ntime.sleep(90)"));
        const controller = new AbortController();
        const resultPromise = run(input, controller.signal);
        // Wait for the real daemon to report a live probe, then cancel its owning call.
        try {
          const name = checkContainerName(
            input.attempt,
            input.effect.generation,
            "probe",
          );
          await waitForEvidence(
            "checker probe",
            resultPromise,
            deadline,
            (querySignal) =>
              probeRunning(
                dockerExecutable,
                dockerSocket,
                root,
                name,
                querySignal,
              ),
          );
        } finally {
          controller.abort();
          const stopped = await resultPromise;
          if (stopped.containers.length) noOwnedContainers(stopped.containers);
        }
        const result = await resultPromise;
        expect(result).toMatchObject({
          kind: "blocked",
          reason: "cancelled",
          cleanup: "confirmed",
        });
        expect(result.containers.length).toBeGreaterThan(0);
      },
      multiContainerTimeoutMs,
    );
  },
);
