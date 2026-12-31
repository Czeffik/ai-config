import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { ordersChanges, ordersProject } from "../../fixtures/project-orders.js";
import { waitForEvidence } from "../../fixtures/readiness.js";
import { assert, describe, expect, it, vi } from "vitest";
import {
  checkProjectReadiness,
  runProjectGate,
} from "../../../src/infrastructure/checks/project.js";

const image =
  "sha256:29c7aa180e2d0ab6a8ef00deb96ecd625ba76b061016b5bb52e314e60b72906a";
const enabled = process.env.AI_RUNNER_CHECKS_DOCKER === "1";
const socket = existsSync("/var/run/docker.sock")
  ? "/var/run/docker.sock"
  : join(userInfo().homedir, ".docker", "run", "docker.sock");
const node = "/usr/local/bin/node";
const digest = (output: string) =>
  "sha256:" + createHash("sha256").update(output).digest("hex");

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "project gate "));
  const source = mkdtempSync(join(root, "source "));
  const name = "ai-runner-" + randomBytes(32).toString("hex");
  writeFileSync(join(source, "source.cjs"), "module.exports = 42;\n", {
    mode: 0o600,
  });
  writeFileSync(join(root, "owner-only"), "private dry-run marker\n", {
    mode: 0o600,
  });
  const options = {
    name,
    image,
    source,
    argv: [node, "-e", 'console.log("build complete")'],
    suite: null,
    timeoutSeconds: 30,
  };
  function docker(...args: string[]) {
    return execFileSync(
      "/usr/local/bin/docker",
      ["--host", `unix://${socket}`, "--config", root, ...args],
      {
        env: { HOME: root, PATH: "/usr/bin:/bin" },
        encoding: "utf8",
        timeout: 5000,
      },
    );
  }
  function assertClean() {
    expect(
      docker("container", "ls", "--all", "--quiet", "--filter", `name=${name}`),
    ).toBe("");
  }
  function reserve(containerName: string) {
    return docker(
      "container",
      "create",
      "--pull=never",
      "--network=none",
      "--name",
      containerName,
      image,
    ).trim();
  }
  return {
    root,
    source,
    name,
    options,
    docker,
    assertClean,
    reserve,
    [Symbol.dispose]: () => rmSync(root, { recursive: true, force: true }),
  };
}

it("validates immutable image IDs and reservation names before opening Docker", async () => {
  // given: convenience tags and Docker flags in place of reserved identifiers
  using f = fixture();
  // when: these identifiers reach the real adapter
  // then: it rejects them before opening Docker
  await expect(
    runProjectGate({ ...f.options, image: "latest" }),
  ).rejects.toThrow("immutable image");
  await expect(
    runProjectGate({ ...f.options, name: "--privileged" }),
  ).rejects.toThrow("reservation");
});

it("refuses a mutable image reference before inspecting Docker readiness", async () => {
  // given: a tag instead of the immutable image approved for this task
  const settings = { image: "latest", timeoutSeconds: 30 };
  // when: readiness is checked
  // then: it returns a safe refusal without consulting the local environment
  await expect(checkProjectReadiness(settings)).resolves.toEqual({
    kind: "refused",
    reason: "Project check requires an immutable image ID.",
  });
});

it.each([0, 1.5, 1801, NaN])(
  "refuses an invalid Docker readiness timeout of %s seconds",
  async (timeoutSeconds) => {
    // given: an approved image and an invalid bound for local inspection
    const settings = { image, timeoutSeconds };
    // when: readiness is checked
    // then: it returns a safe refusal before inspecting Docker
    await expect(checkProjectReadiness(settings)).resolves.toEqual({
      kind: "refused",
      reason: "Invalid project check timeout.",
    });
  },
);

it("rejects candidate-hosted probe executables and pre-cancelled launches", async () => {
  // given: a path in the writable candidate projection or cancelled execution
  using f = fixture();
  const suite = {
    id: "local-suite",
    probe: ["/candidate/probe"],
    input: "",
    expectedDigest: digest("check"),
    commandDigest: digest("ok"),
  };
  // when: the adapter receives either request
  // then: neither request can open Docker
  await expect(runProjectGate({ ...f.options, suite })).rejects.toThrow(
    "trusted probe",
  );
  await expect(runProjectGate(f.options, AbortSignal.abort())).rejects.toThrow(
    "cancelled",
  );
});

it("rejects a candidate-owned probe even when an approved interpreter launches it", async () => {
  // given: the proposed test script itself can print the reviewed observation
  using f = fixture();
  writeFileSync(join(f.source, "test.cjs"), "console.log('success')");
  const suite = {
    id: "test",
    input: "",
    expectedDigest: digest("success\n"),
    commandDigest: digest("ok"),
    probe: [node, "/candidate/test.cjs"],
  };
  // when: a recipe uses the mutable script as its own assertion
  // then: it never reaches Docker
  await expect(runProjectGate({ ...f.options, suite })).rejects.toThrow(
    "trusted probe",
  );
});

describe.runIf(enabled)("direct project Docker readiness", () => {
  it.each([
    ["accepts the approved local image", image, { kind: "ready" }],
    [
      "refuses a missing pinned image",
      "sha256:" + randomBytes(32).toString("hex"),
      {
        kind: "refused",
        reason: "Project check could not verify the approved local image.",
      },
    ],
  ])(
    "%s and cleans its private client directory",
    { timeout: 10_000 },
    async (_scenario, image, expected) => {
      // given: a private temporary directory and a misleading host Docker selection
      using f = fixture();
      const before = readdirSync(f.root).sort();
      vi.stubEnv("HOME", f.root);
      vi.stubEnv("TMPDIR", f.root);
      vi.stubEnv("DOCKER_HOST", "tcp://127.0.0.1:1");
      try {
        // when: readiness inspects the fixed local daemon without receiving a projection
        const readiness = await checkProjectReadiness({
          image,
          timeoutSeconds: 7,
        });
        // then: it verifies the selected image or returns a safe refusal
        expect(readiness).toEqual(expected);
        // and: its private client directory is removed in either case
        expect(readdirSync(f.root).sort()).toEqual(before);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );
});

describe.runIf(enabled)(
  "direct project check against the approved local Docker image",
  () => {
    it("returns a launch refusal for a missing pinned image and cleans up", async () => {
      // given: a private projection and an immutable image ID absent from the daemon
      using f = fixture();
      const missing = "sha256:" + randomBytes(32).toString("hex");
      const before = readdirSync(f.root).sort();
      vi.stubEnv("TMPDIR", f.root);
      try {
        // when: the gate rechecks Docker before creating its first container
        const result = await runProjectGate({ ...f.options, image: missing });
        // then: it returns a fixed refusal only after removing its client directory
        expect(result).toEqual({
          kind: "notStarted",
          reason: "Project check could not verify the approved local image.",
        });
        expect(readdirSync(f.root).sort()).toEqual(before);
        f.assertClean();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it(
      "rejects an Orders observation when the candidate omits both new assertions",
      { timeout: 10000 },
      async ({ onTestFinished }) => {
        // given: valid lookup behavior but a test that merely prints the expected report
        using f = fixture();
        const orders = ordersProject(onTestFinished);
        const { suite, original } = orders;
        mkdirSync(join(f.source, "test"));
        mkdirSync(join(f.source, "src"));
        writeFileSync(
          join(f.source, "src/orders.ts"),
          ordersChanges(orders).source,
        );
        writeFileSync(
          join(f.source, "test/orders.test.ts"),
          original + 'console.log("ok 1 - found\\nok 2 - absent");\n',
        );
        // when: the independent observation examines the same frozen files
        const result = await runProjectGate({
          ...f.options,
          argv: [node, "test/orders.test.ts"],
          suite,
        });
        // then: matching command output cannot stand in for the missing assertions
        assert(result.kind === undefined);
        expect(result.observation?.commandDigest).toBe(suite.commandDigest);
        expect(result.observation?.exit).toBe(1);
        expect(result.observation?.digest).not.toBe(suite.expectedDigest);
      },
    );

    it(
      "confines a check and independently observes the approved suite with a private HOME",
      { timeout: 45_000 },
      async () => {
        // given: the frozen source, a private host file, and a distinct trusted probe
        using f = fixture();
        const check = `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      assert.equal(process.cwd(), '/candidate');
      assert.notEqual(process.getuid(), 0);
      assert.equal(process.env.HOME, '/scratch');
      assert.equal(process.env.OPENAI_API_KEY, undefined);
      assert.equal(process.env.DOCKER_HOST, undefined);
      assert.equal(fs.existsSync('/var/run/docker.sock'), false);
      assert.equal(fs.existsSync(${JSON.stringify(join(f.root, "owner-only"))}), false);
      assert.deepEqual(Object.keys(require('node:os').networkInterfaces()), ['lo']);
      assert.equal(fs.readFileSync('/proc/net/route', 'utf8').trim().split('\\n').length, 1);
      assert.throws(() => fs.writeFileSync('source.cjs', 'changed'), { code: 'EROFS' });
      assert.throws(() => fs.writeFileSync('/outside', 'changed'), { code: /EROFS|EACCES/ });
      fs.writeFileSync(process.env.HOME + '/check-marker', 'separate scratch');
      console.log(require('./source.cjs'));
    `;
        const probe = `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      assert.throws(() => fs.existsSync(process.env.HOME + '/check-marker'), {code:'ERR_ACCESS_DENIED'});
      assert.equal(fs.readFileSync(0, 'utf8'), 'input=7');
      assert.throws(() => require('node:child_process').spawnSync(process.execPath), {code:'ERR_ACCESS_DENIED'});
      assert.equal(fs.readFileSync('source.cjs','utf8'), 'module.exports = 42;\\n');
      console.log('suite completed');
    `;
        // when: check and probe run with a custom host HOME and misleading environment
        vi.stubEnv("HOME", f.root);
        vi.stubEnv("DOCKER_HOST", "tcp://127.0.0.1:1");
        vi.stubEnv("OPENAI_API_KEY", "synthetic-host-key");
        try {
          const observed = await runProjectGate({
            ...f.options,
            argv: [node, "-e", check],
            suite: {
              id: "unit",
              probe: [node, "-e", probe],
              input: "input=7",
              expectedDigest: digest("suite completed\n"),
              commandDigest: digest("42\n"),
            },
          });
          // then: Docker exits and the probe's raw stdout digest are independently observed
          expect(observed).toMatchObject({
            exit: 0,
            output: expect.stringContaining("42"),
            observation: {
              exit: 0,
              digest: digest("suite completed\n"),
              commandDigest: digest("42\n"),
            },
          });
        } finally {
          vi.unstubAllEnvs();
        }
        // and: the private source and host file are intact after both containers disappear
        expect(readFileSync(join(f.source, "source.cjs"), "utf8")).toBe(
          "module.exports = 42;\n",
        );
        expect(readFileSync(join(f.root, "owner-only"), "utf8")).toBe(
          "private dry-run marker\n",
        );
        f.assertClean();
      },
    );

    it(
      "does not give a skipped suite the digest printed by the successful check",
      { timeout: 45_000 },
      async () => {
        // given: the check's stdout looks exactly like the approved suite output
        using f = fixture();
        const expectedDigest = digest("suite completed\n");
        // when: the separately launched probe emits nothing
        const observed = await runProjectGate({
          ...f.options,
          argv: [node, "-e", 'console.log("suite completed")'],
          suite: {
            id: "unit",
            probe: [
              node,
              "-e",
              "console.error('Expected assertion at suite:3\\ntoken=private')",
            ],
            input: "",
            expectedDigest,
            commandDigest: expectedDigest,
          },
        });
        // then: the independent observation cannot clear the approved suite
        assert(observed.kind === undefined);
        expect(observed).toMatchObject({
          exit: 0,
          observation: { exit: 0, digest: digest("") },
        });
        expect(observed.output).toContain("suite observation");
        expect(observed.output).toContain("Expected assertion at suite:3");
        expect(observed.output).not.toContain("private");
        f.assertClean();
      },
    );

    it(
      "detects a silent primary command even when the pinned probe emits the expected observation",
      { timeout: 45_000 },
      async () => {
        // given: an approved test transcript and independent source assertion
        using f = fixture();
        const suite = {
          id: "test",
          expectedDigest: digest("42"),
          commandDigest: digest("tests complete"),
          input: "",
          probe: [
            node,
            "-e",
            "if(require('node:fs').readFileSync('source.cjs','utf8').includes('42'))process.stdout.write('42')",
          ],
        };
        // when: the first command skips its tests
        const result = await runProjectGate({
          ...f.options,
          argv: ["/bin/true"],
          suite,
        });
        // then: the independent observation cannot hide the missing primary bytes
        assert(result.kind === undefined);
        expect(result).toMatchObject({
          exit: 0,
          logStatus: "unavailable",
          observation: {
            exit: 0,
            digest: digest("42"),
            commandDigest: digest(""),
          },
        });
        expect(result.output).toContain("Required command output");
        f.assertClean();
      },
    );

    it(
      "marks retained primary and probe excerpts as truncated",
      { timeout: 45_000 },
      async () => {
        // given: two contained commands with diagnostics near their retained output limits
        using f = fixture();
        const stdout = "語".repeat(21_600);
        const suite = {
          id: "test",
          expectedDigest: digest("approved"),
          commandDigest: digest(stdout),
          input: "",
          probe: [
            node,
            "-e",
            'process.stderr.write("probe clue\\n".repeat(600));',
          ],
        };
        // when: both commands stop, but the probe does not return the approved assertion
        const observed = await runProjectGate({
          ...f.options,
          argv: [node, "-e", 'process.stdout.write("語".repeat(21_600));'],
          suite,
        });
        // then: the partial diagnostics stay within the byte cap and say they are incomplete
        assert(observed.kind === undefined);
        expect(observed.logStatus).toBe("truncated");
        expect(observed.output).toContain("Required suite observation");
        expect(observed.output).toContain("probe clue");
        expect(Buffer.byteLength(observed.output)).toBeLessThanOrEqual(
          64 * 1024,
        );
        f.assertClean();
      },
    );

    it(
      "captures useful stderr and removes recognizable secrets and terminal controls",
      { timeout: 45_000 },
      async () => {
        // given: candidate diagnostics include recognizable values and a color escape
        using f = fixture();
        const diagnostic =
          "\u001B[31mInvariant failed at source.cjs:7\u001B[0m\nAuthorization: Bearer synthetic-token\nOPENAI_API_KEY=sk-proj-synthetic-token\n";
        // when: the check fails with ordinary process exit 7
        const observed = await runProjectGate({
          ...f.options,
          argv: [
            node,
            "-e",
            `console.error(${JSON.stringify(diagnostic)}); process.exitCode = 7;`,
          ],
        });
        // then: the author receives a bounded diagnostic and no raw credential values
        assert(observed.kind === undefined);
        expect(observed).toMatchObject({
          exit: 7,
          logStatus: "available",
          observation: null,
        });
        expect(observed.output).toContain("Invariant failed at source.cjs:7");
        expect(observed.output).not.toContain("synthetic-token");
        expect(observed.output).not.toContain("\u001B");
        f.assertClean();
      },
    );

    it(
      "leaves an existing reservation and its container untouched",
      { timeout: 45_000 },
      async () => {
        // given: another allocation already owns the exact reserved name
        using f = fixture();
        const existing = f.reserve(f.name);
        try {
          // when: the new request encounters that name
          await expect(runProjectGate(f.options)).rejects.toThrow(
            "unused container reservation",
          );
          // then: it neither starts nor removes the existing container
          expect(
            f
              .docker(
                "container",
                "inspect",
                "--format",
                "{{.Id}} {{.State.Status}}",
                f.name,
              )
              .trim(),
          ).toBe(`${existing} created`);
        } finally {
          f.docker("container", "rm", existing);
        }
      },
    );

    it("keeps a probe conflict uncertain after the command succeeds", async () => {
      // given: an unused main reservation and a separately owned probe container
      using f = fixture();
      const existing = f.reserve(`${f.name}-probe`);
      const since = Math.floor(Date.now() / 1000).toString();
      try {
        // when: the main command runs successfully and the probe's name is unavailable
        await expect(
          runProjectGate({
            ...f.options,
            suite: {
              id: "unit",
              probe: [node, "-e", 'console.log("suite completed")'],
              input: "",
              expectedDigest: digest("suite completed\n"),
              commandDigest: digest("build complete\n"),
            },
          }),
        ).rejects.toThrow("unused container reservation");
        // then: Docker recorded a successful main command exit before the refusal
        expect(
          f.docker(
            "events",
            "--since",
            since,
            "--until",
            new Date().toISOString(),
            "--filter",
            "event=die",
            "--filter",
            `label=ai-runner.project-check=${f.name}`,
            "--format",
            '{{index .Actor.Attributes "exitCode"}}',
          ),
        ).toBe("0\n");
        // and: only the main container was removed and the probe remains untouched
        expect(
          f
            .docker(
              "container",
              "ls",
              "--all",
              "--quiet",
              "--no-trunc",
              "--filter",
              `name=${f.name}`,
            )
            .trim(),
        ).toBe(existing);
        expect(
          f
            .docker(
              "container",
              "inspect",
              "--format",
              "{{.State.Status}}",
              existing,
            )
            .trim(),
        ).toBe("created");
      } finally {
        f.docker("container", "rm", existing);
      }
    });

    it.each([
      ["timeout", [node, "-e", "setInterval(() => {}, 60_000)"], 5],
      [
        "output-limit",
        [node, "-e", 'console.error("x".repeat(128 * 1024))'],
        30,
      ],
    ] as const)(
      "rejects %s and removes the exact owned container",
      { timeout: 45_000 },
      async (reason, argv, timeoutSeconds) => {
        // given: a reserved run whose child exceeds its deadline or output allowance
        using f = fixture();
        // when: the runner bounds the Docker process
        // then: no command result survives and the named allocation is gone
        await expect(
          runProjectGate({ ...f.options, argv, timeoutSeconds }),
        ).rejects.toThrow(reason);
        f.assertClean();
      },
    );

    it(
      "cancels the owned container and its running descendants",
      { timeout: 45_000 },
      async () => {
        // given: a live check running a descendant in the private PID namespace
        using f = fixture();
        const controller = new AbortController();
        const running = runProjectGate(
          { ...f.options, argv: ["/bin/sh", "-c", "sleep 120 & wait"] },
          controller.signal,
        );
        // when: cancellation arrives after observing a real running descendant
        try {
          await waitForEvidence(
            "check descendant",
            running,
            AbortSignal.timeout(7000),
            () => {
              const live = f
                .docker(
                  "container",
                  "ls",
                  "--quiet",
                  "--filter",
                  `name=${f.name}`,
                )
                .trim();
              return (
                !!live &&
                f
                  .docker("container", "top", f.name, "-eo", "pid,args")
                  .split("\n")
                  .some((line) => /^\s*\d+\s+sleep 120\s*$/u.test(line))
              );
            },
          );
        } finally {
          controller.abort();
          await expect(running).rejects.toThrow("cancelled");
        }
        // then: the daemon confirms the private namespace's complete removal
        f.assertClean();
      },
    );
  },
);
