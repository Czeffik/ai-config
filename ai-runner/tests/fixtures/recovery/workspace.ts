import { fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import { watch } from "node:fs/promises";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import {
  harnessDigest,
  type CheckHarness,
} from "../../../src/infrastructure/checks/index.js";
import { expect } from "vitest";
import { refundWorkspace } from "../delivery/refund.js";

const localFile = (name: string) =>
  fileURLToPath(new URL(name, import.meta.url));
const entry = localFile("../../../dist/infrastructure/config/main.js");
const image = process.env.AI_RUNNER_CHECKS_IMAGE;
export const hasRecoveryImage = Boolean(image);

export type Interruption =
  | "implementer-role-reserved"
  | "correction-role-reserved"
  | "reservation"
  | "registration"
  | "model-write"
  | "check-started"
  | "check-finished"
  | "review-recorded"
  | "commit-written"
  | "merge-written"
  | "worker-removed"
  | "checkpoint"
  | "ready-checkpoint";

export function recoveryWorkspace(scenario?: string, imageId = image!) {
  const base = refundWorkspace({
    image: imageId,
    docker:
      process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ?? "/usr/local/bin/docker",
    socket:
      process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock",
    ...(scenario ? { scenario } : {}),
  });
  try {
    return prepareRecovery(base);
  } catch (error) {
    base.dispose();
    throw error;
  }
}

function prepareRecovery(base: ReturnType<typeof refundWorkspace>) {
  const control = join(base.root, "recovery-control.json");
  const witness = join(base.root, "interrupted.json");
  const clock = join(base.root, "clock");
  const executable = join(base.root, "fixture-codex");
  const original = join(base.root, "refund-codex");
  copyFileSync(executable, original);
  writeFileSync(
    executable,
    `#!${process.execPath}\nimport { run } from ${JSON.stringify(new URL("sdk.mjs", import.meta.url).href)};\nawait run(${JSON.stringify(base.root)});\n`,
    { mode: 0o700 },
  );
  const controlFixture = (value: object) =>
    writeFileSync(control, JSON.stringify(value), { mode: 0o600 });
  controlFixture({});
  const simulatedDay = new Date(Date.now() + 86_400_000)
    .toISOString()
    .slice(0, 10);
  const time = (at: string) => {
    const instant = `${simulatedDay}T${at}:00.000Z`;
    writeFileSync(
      clock,
      JSON.stringify({ start: Date.parse(instant), changedAt: Date.now() }),
      { mode: 0o600 },
    );
    return instant;
  };
  writeFileSync(clock, "null", { mode: 0o600 });

  const env = {
    HOME: dirname(base.store),
    PATH: join(base.root, "empty-path"),
    TMPDIR: base.root,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    RECOVERY_CLOCK: clock,
  };
  const argv = (args: readonly string[], json = true) => [
    "--import",
    join(base.root, "setup.mjs"),
    "--import",
    localFile("preload.mjs"),
    entry,
    "--home",
    base.store,
    ...(json ? ["--json"] : []),
    ...args,
  ];
  const invoke = (args: string[], interruption?: Interruption, json = true) => {
    const result = spawnSync(process.execPath, argv(args, json), {
      cwd: base.root,
      env: {
        ...env,
        ...(interruption
          ? { RECOVERY_INTERRUPT: interruption, RECOVERY_WITNESS: witness }
          : {}),
      },
      encoding: "utf8",
      timeout: 90_000,
    });
    if (result.error) throw new Error(result.stderr, { cause: result.error });
    return {
      code: result.status,
      signal: result.signal,
      stderr: result.stderr,
      data:
        json && result.stdout
          ? JSON.parse(result.stdout)
          : result.stdout || undefined,
    };
  };

  function foreground(args: string[]) {
    const [main, ...cliArgs] = argv(args).slice(4);
    const child = fork(main!, cliArgs, {
      execArgv: argv(args).slice(0, 4),
      cwd: base.root,
      env: { ...env, RECOVERY_START: "gated" },
      timeout: 90_000,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    let stdout = "";
    let stderr = "";
    child
      .stdout!.setEncoding("utf8")
      .on("data", (chunk: string) => (stdout += chunk));
    child
      .stderr!.setEncoding("utf8")
      .on("data", (chunk: string) => (stderr += chunk));
    const outcome = new Promise<ReturnType<typeof invoke>>(
      (resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code, signal) => {
          try {
            resolve({
              code,
              signal,
              stderr,
              data: stdout ? JSON.parse(stdout) : undefined,
            });
          } catch (error) {
            reject(
              new Error(`Invalid foreground response: ${stderr}`, {
                cause: error,
              }),
            );
          }
        });
      },
    );
    const running = async () => {
      const [message] = await Promise.race([
        once(child, "message"),
        outcome.then((result) => {
          throw Error(
            `Foreground exited before its start barrier: ${result.stderr}`,
          );
        }),
      ]);
      expect(message).toBe("ready");
    };
    return {
      running,
      start: () => child.send("go"),
      outcome,
      kill: () => {
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGKILL");
      },
    };
  }

  async function moveTargetDuringReview(
    args: string[],
    updateMain: (parents: string[]) => void,
  ) {
    const child = foreground(args);
    const started = join(base.root, "review-started.json");
    const abort = new AbortController();
    const ready = async () => {
      for await (const _event of watch(base.root, {
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(30_000)]),
      })) {
        if (existsSync(started))
          return JSON.parse(readFileSync(started, "utf8")) as string[];
      }
      throw Error("The review barrier closed without a bound request");
    };
    try {
      await child.running();
      const checkpoint = ready();
      child.start();
      const pinned = await Promise.race([
        checkpoint,
        child.outcome.then(({ stderr, data }) => {
          throw Error(
            `The bound review did not start: ${stderr} ${JSON.stringify(data?.delivery)}`,
          );
        }),
      ]);
      updateMain(pinned);
      writeFileSync(join(base.root, "review-release"), "");
      return await child.outcome;
    } finally {
      abort.abort();
      child.kill();
      await child.outcome.catch(() => undefined);
    }
  }

  async function floorDraft() {
    const setup = join(base.root, "setup.mjs");
    const runtime = pathToFileURL(join(base.root, "runtime.mjs")).href;
    const floorRuntime = join(base.root, "floor-runtime.mjs");
    const original = (await import(runtime)) as {
      default: { harness: CheckHarness };
    };
    const expectedDigest = `sha256:${createHash("sha256")
      .update('{"refundCents":12500}\n')
      .digest("hex")}`;
    const harness = {
      ...original.default.harness,
      probes: original.default.harness.probes.map((probe) => ({
        ...probe,
        expectedDigest,
      })),
    };
    writeFileSync(
      floorRuntime,
      `import runtime from ${JSON.stringify(runtime)};\nexport default { ...runtime, harness: ${JSON.stringify(harness)} };\n`,
      { mode: 0o600 },
    );
    writeFileSync(
      setup,
      `process.env.AI_RUNNER_RUNTIME = process.argv.includes("floor") ? ${JSON.stringify(floorRuntime)} : ${JSON.stringify(join(base.root, "runtime.mjs"))};\n`,
      { mode: 0o600 },
    );
    const draft = JSON.parse(base.draft);
    draft.plan.cards[0].outcome = "Keep the original refund nonnegative";
    draft.profile.target.branch = "codex/refund-floor";
    draft.profile.checker.digest = harnessDigest(harness);
    draft.profile.sync.policy = "none";
    return JSON.stringify(draft);
  }

  return {
    ...base,
    cli: (
      args: string[],
      input?: string,
      json = true,
      selectedStore = base.store,
    ) =>
      base.cli(
        args,
        input,
        json,
        selectedStore,
        new URL("preload.mjs", import.meta.url),
      ),
    time,
    control: controlFixture,
    floorDraft,
    moveTargetDuringReview,
    invoke,
    foreground,
    interruption: () => JSON.parse(readFileSync(witness, "utf8")),
  };
}

export function command(
  operation: string,
  id: string,
  ref: string,
  ...flags: string[]
) {
  return [operation, id, "--ref", ref, "--authorize", ...flags];
}

export function recordCard(
  fixture: ReturnType<typeof recoveryWorkspace>,
  id: string,
  ref: string,
) {
  for (const step of ["assign", "check", "review"]) {
    const outcome = fixture.invoke(command(step, id, ref, "--live"));
    expect(outcome.code, outcome.stderr).toBe(0);
  }
  const outcome = fixture.invoke(command("record", id, ref));
  expect(outcome.code, outcome.stderr).toBe(0);
  expect(outcome.data).toMatchObject({ kind: "advanced" });
  const checkpoint = fixture.cli(["status", id]);
  expect(checkpoint.code, checkpoint.stderr).toBe(0);
  expect(checkpoint.data).toMatchObject({
    sessionsStarted: 2,
    readyReceipt: null,
  });
  return checkpoint.data.head as string;
}

export async function compete(
  fixture: ReturnType<typeof recoveryWorkspace>,
  resume: string[],
) {
  const contenders = [fixture.foreground(resume), fixture.foreground(resume)];
  try {
    await Promise.all(contenders.map((child) => child.running()));
    for (const child of contenders) child.start();
    const outcomes = await Promise.all(
      contenders.map((child) => child.outcome),
    );
    // Both SQLite readers can lose simultaneous exclusive lock upgrades.
    // Once both contenders have exited, take a fresh owner checkpoint.
    if (
      outcomes.every(({ stderr }) =>
        stderr.includes("Foreground custody denied"),
      )
    )
      outcomes.push(fixture.invoke(resume));
    return outcomes;
  } finally {
    for (const child of contenders) child.kill();
    await Promise.allSettled(contenders.map((child) => child.outcome));
  }
}
