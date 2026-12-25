import { createHash } from "node:crypto";
import { artifactReader } from "./artifact.js";
import { z } from "zod";
import { candidateBytes } from "./candidate.js";
import {
  interruption,
  runProcess,
  type Interruption,
  type ProcessResult,
} from "./process.js";

const metadataBytes = 64 * 1024;
const cleanupTimeMs = 10_000;
const ownershipLabel = "ai-runner.check-owner";
const phaseLabel = "ai-runner.check-phase";
const containerId = /^[a-f0-9]{64}$/u;

export type Phase = "probe" | "submitted";
export type DockerConfig = Readonly<{
  dockerExecutable: string;
  dockerSocket: string;
}>;

export const bootstrap = `
umask 022
/bin/tar --no-same-owner --no-overwrite-dir -xf - -C /candidate || exit 125
cd /candidate || exit 125
launcher=$1
shift
exec /usr/bin/env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/tmp LANG=C.UTF-8 /usr/local/bin/node -e "$launcher" -- "$@"
`;

// Docker stdout is reserved for the launcher's one-byte completion proof.
// npm and its scripts receive separate pipes for bounded diagnostic output.
export const npmLauncher = `
const {spawn} = require("node:child_process");
const fs = require("node:fs");
const {createHash} = require("node:crypto");
const [expected, executable, ...args] = process.argv.slice(1);
const cwd = "/candidate";
try {
  const fd = fs.openSync(cwd + "/package.json", fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  if (!fs.fstatSync(fd).isFile()) process.exit(125);
  const digest = "sha256:" + createHash("sha256").update(fs.readFileSync(fd)).digest("hex");
  fs.closeSync(fd);
  if (digest !== expected) process.exit(125);
} catch {
  process.exit(125);
}
const env = {
  ...process.env,
  npm_config_prefix: cwd,
  npm_config_global: "false",
  npm_config_location: "project",
  npm_config_workspaces: "false",
  npm_config_if_present: "false",
  npm_config_usage: "false",
  npm_config_script_shell: "/bin/sh",
  npm_config_userconfig: "/tmp/ai-runner-user.npmrc",
  npm_config_globalconfig: "/tmp/ai-runner-global.npmrc",
  // npm ignores empty env values and trims this accepted value to no options.
  npm_config_node_options: " ",
};
const child = spawn(executable, args, {cwd, env, stdio: ["ignore", "pipe", "pipe"]});
let started = false;
let failed = false;
child.once("spawn", () => { started = true; });
child.once("error", () => { failed = true; });
child.stdout.pipe(process.stderr, {end: false});
child.stderr.pipe(process.stderr, {end: false});
child.once("close", (code) => {
  if (!started || failed || !Number.isInteger(code) || code < 0 || code > 255) {
    process.exitCode = 125;
    return;
  }
  process.stdout.write(Buffer.from([code]));
  process.exitCode = code;
});
`;

// The probe never inherits the control/output channel. The wrapper counts
// both child streams and emits a successful protocol frame only after spawn
// and close. Its payload contains the exact probe stdout and no stderr.
const probeHeaderBytes = 6;
const probeLauncher = `
const {spawn} = require("node:child_process");
const [maximum, executable, ...args] = process.argv.slice(1);
const limit = Number(maximum);
const child = spawn(executable, args, {stdio: ["inherit", "pipe", "pipe"]});
const chunks = [];
let bytes = 0;
let started = false;
let failed = false;
let overflow = false;
child.once("spawn", () => { started = true; });
child.once("error", () => { failed = true; });
function receive(chunk, keep) {
  if (overflow) return;
  bytes += chunk.length;
  if (bytes > limit) {
    overflow = true;
    child.kill("SIGKILL");
    process.stdout.write(Buffer.from([1]), () => process.exit(125));
  } else if (keep) {
    chunks.push(chunk);
  }
}
child.stdout.on("data", (chunk) => receive(chunk, true));
child.stderr.on("data", (chunk) => receive(chunk, false));
child.once("close", (code) => {
  if (overflow) return;
  if (!started || failed || !Number.isInteger(code) || code < 0 || code > 255) {
    process.exitCode = 125;
    return;
  }
  const header = Buffer.alloc(${probeHeaderBytes});
  header[1] = code;
  header.writeUInt32BE(bytes, 2);
  process.stdout.write(Buffer.concat([header, ...chunks]));
  process.exitCode = code;
});
`;

const keeper = "exec /bin/sleep infinity";
const cleanExecutable = Object.freeze([
  "/usr/bin/env",
  "-i",
  "PATH=/usr/local/bin:/usr/bin:/bin",
  "HOME=/tmp",
  "LANG=C.UTF-8",
]);
const extract = Object.freeze([
  "/bin/tar",
  "--no-same-owner",
  "--no-overwrite-dir",
  "-xf",
  "-",
  "-C",
  "/candidate",
]);
const artifactUser = "65533:65533";
const checkerRuntime = "/usr/local/bin/node";
export const probePolicy = Object.freeze([
  keeper,
  cleanExecutable,
  extract,
  artifactUser,
  checkerRuntime,
  artifactReader,
  probeLauncher,
]);
export type ProbeAssertion = Readonly<{
  artifact: string;
  expectedDigest: string;
}>;
const candidateTmpfs = `/candidate:rw,exec,nosuid,nodev,size=${candidateBytes},mode=1777`;
const scratchTmpfs = "/tmp:rw,noexec,nosuid,nodev,size=16777216,mode=1777";

export const containerPolicy = Object.freeze([
  "--pull=never",
  "--interactive",
  "--user=65532:65532",
  "--network=none",
  "--ipc=private",
  "--cgroupns=private",
  "--cap-drop=ALL",
  "--security-opt=no-new-privileges",
  "--read-only",
  "--no-healthcheck",
  "--pids-limit=64",
  "--memory=256m",
  "--memory-swap=256m",
  "--cpus=1",
  "--ulimit=core=0:0",
  "--restart=no",
  "--log-driver=none",
  "--tmpfs",
  candidateTmpfs,
  "--tmpfs",
  scratchTmpfs,
  "--workdir=/",
  "--entrypoint=/bin/sh",
]);

const dockerImage = z.object({
  Id: z.string(),
  Os: z.literal("linux"),
  Config: z.object({ Volumes: z.record(z.string(), z.unknown()).nullable() }),
});

const dockerContainer = z.object({
  Id: z.string(),
  Name: z.string(),
  Image: z.string(),
  Mounts: z.array(z.object({ Type: z.string(), Destination: z.string() })),
  Config: z.object({
    User: z.string(),
    Labels: z.record(z.string(), z.string()),
  }),
  HostConfig: z.object({
    Privileged: z.literal(false),
    ReadonlyRootfs: z.literal(true),
    NetworkMode: z.literal("none"),
    IpcMode: z.literal("private"),
    CapDrop: z.tuple([z.literal("ALL")]),
    SecurityOpt: z.tuple([z.string().regex(/^no-new-privileges(?:=true)?$/u)]),
    Binds: z.array(z.string()).nullable(),
    Devices: z.array(z.unknown()).nullable(),
    Tmpfs: z.record(z.string(), z.string()),
  }),
  State: z.object({
    Status: z.string(),
    Running: z.boolean(),
    OOMKilled: z.boolean(),
    ExitCode: z.number().int(),
    Error: z.string(),
  }),
});

function decode<T>(result: ProcessResult, schema: z.ZodType<T>): T | null {
  if (result.kind !== "exited" || result.code !== 0) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(result.stdout.toString()));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export type Cleanup = "not-needed" | "confirmed" | "uncertain";
type ContainerResult = Readonly<{
  cleanup: Cleanup;
  container: string | null;
  bytes: number;
}> &
  (
    | Readonly<{
        kind: "exited";
        exitCode: number;
        stdout: Buffer;
        artifact?: Buffer | null;
      }>
    | Readonly<{ kind: Interruption | "docker-error" }>
  );

function blocked(
  kind: Exclude<ContainerResult["kind"], "exited">,
  cleanup: Cleanup,
  container: string | null,
  bytes = 0,
): ContainerResult {
  return { kind, cleanup, container, bytes };
}

export class DockerChecker {
  constructor(
    private readonly config: DockerConfig,
    private readonly configDir: string,
  ) {}

  #invoke(
    args: readonly string[],
    deadline: number,
    signal?: AbortSignal,
    input?: Buffer,
    outputBytes = metadataBytes,
  ) {
    return runProcess(
      this.config.dockerExecutable,
      [
        "--host",
        `unix://${this.config.dockerSocket}`,
        "--config",
        this.configDir,
        ...args,
      ],
      { HOME: this.configDir, PATH: "/usr/bin:/bin" },
      {
        deadline,
        outputBytes,
        ...(signal && { signal }),
        ...(input && { input }),
      },
    );
  }

  async imageAvailable(
    imageId: string,
    deadline: number,
    signal?: AbortSignal,
  ) {
    const result = await this.#invoke(
      ["image", "inspect", "--format", "{{json .}}", imageId],
      deadline,
      signal,
    );
    const image = decode(result, dockerImage);
    return (
      image?.Id === imageId && !Object.keys(image.Config.Volumes ?? {}).length
    );
  }

  async #inspect(id: string, deadline: number, signal?: AbortSignal) {
    const result = await this.#invoke(
      ["container", "inspect", "--format", "{{json .}}", id],
      deadline,
      signal,
    );
    return decode(result, dockerContainer);
  }

  async #cleanup(id: string) {
    const deadline = performance.now() + cleanupTimeMs;
    // The full ID came from this execution's successful create call. Docker's
    // scoped list distinguishes a confirmed absence from an unavailable daemon.
    await this.#invoke(["container", "rm", "--force", id], deadline);
    const result = await this.#invoke(
      [
        "container",
        "ls",
        "--all",
        "--quiet",
        "--no-trunc",
        "--filter",
        `id=${id}`,
      ],
      deadline,
    );
    return result.kind === "exited" &&
      result.code === 0 &&
      result.stdout.length === 0
      ? "confirmed"
      : "uncertain";
  }

  async run(
    name: string,
    phase: Phase,
    imageId: string,
    argv: readonly string[],
    input: string,
    archive: Buffer,
    deadline: number,
    outputBytes: number,
    signal: AbortSignal | undefined,
    phaseInput: Readonly<{ packageDigest: string } | { probe: ProbeAssertion }>,
  ): Promise<ContainerResult> {
    const before = interruption(deadline, signal);
    if (before) return blocked(before, "not-needed", null);
    const created = await this.#invoke(
      [
        "container",
        "create",
        ...containerPolicy,
        "--name",
        name,
        "--label",
        `${ownershipLabel}=${name}`,
        "--label",
        `${phaseLabel}=${phase}`,
        imageId,
        "-c",
        ...("probe" in phaseInput
          ? [keeper]
          : [
              bootstrap,
              "ai-runner-check",
              npmLauncher,
              phaseInput.packageDigest,
              ...argv,
            ]),
      ],
      deadline,
      signal,
    );
    const id =
      created.kind === "exited" && created.code === 0
        ? created.stdout.toString().trim()
        : "";
    if (!containerId.test(id)) {
      // The daemon may have accepted create before the client lost its reply.
      // Keep the unique name for reconciliation and never guess at ownership.
      return blocked(
        interruption(deadline, signal) ?? "docker-error",
        "uncertain",
        null,
      );
    }

    let result: ContainerResult;
    try {
      result = await this.#observe(
        id,
        name,
        imageId,
        archive,
        deadline,
        outputBytes,
        signal,
        "probe" in phaseInput
          ? { assertion: phaseInput.probe, argv, input }
          : undefined,
      );
    } catch {
      result = blocked("docker-error", "confirmed", id);
    }
    const cleanup = await this.#cleanup(id);
    // Completion evidence is usable only after scoped cleanup is established.
    return cleanup === "confirmed"
      ? result
      : blocked(
          result.kind === "exited" ? "docker-error" : result.kind,
          cleanup,
          id,
          result.bytes,
        );
  }

  async #observe(
    id: string,
    name: string,
    imageId: string,
    archive: Buffer,
    deadline: number,
    outputBytes: number,
    signal?: AbortSignal,
    probe?: Readonly<{
      assertion: ProbeAssertion;
      argv: readonly string[];
      input: string;
    }>,
  ): Promise<ContainerResult> {
    const container = await this.#inspect(id, deadline, signal);
    const host = container?.HostConfig;
    if (
      !container ||
      !host ||
      container.Id !== id ||
      container.Name !== `/${name}` ||
      container.Config.Labels[ownershipLabel] !== name ||
      container.Config.User !== "65532:65532" ||
      container.Image !== imageId ||
      container.State.Status !== "created" ||
      (host.Binds?.length ?? 0) > 0 ||
      (host.Devices?.length ?? 0) > 0 ||
      Object.keys(host.Tmpfs).sort().join(",") !== "/candidate,/tmp" ||
      container.Mounts.some(
        ({ Type, Destination }) =>
          Type !== "tmpfs" || !Object.hasOwn(host.Tmpfs, Destination),
      )
    ) {
      return blocked(
        interruption(deadline, signal) ?? "docker-error",
        "confirmed",
        id,
      );
    }
    if (probe) {
      return this.#runProbe(
        id,
        probe.assertion,
        probe.argv,
        probe.input,
        archive,
        deadline,
        outputBytes,
        signal,
      );
    }
    const attached = await this.#invoke(
      ["container", "start", "--attach", "--interactive", id],
      deadline,
      signal,
      archive,
      outputBytes + 1,
    );
    if (attached.kind !== "exited") {
      return blocked(
        attached.kind === "process-error" ? "docker-error" : attached.kind,
        "confirmed",
        id,
        attached.bytes,
      );
    }
    const proof = attached.stdout;
    const diagnostics = attached.bytes - proof.length;
    if (diagnostics > outputBytes) {
      return blocked("output-limit", "confirmed", id, diagnostics);
    }
    const after = await this.#inspect(id, deadline, signal);
    const state = after?.State;
    if (
      !state ||
      state.Status !== "exited" ||
      state.Running ||
      state.OOMKilled ||
      !!state.Error ||
      state.ExitCode !== attached.code ||
      proof.length !== 1 ||
      proof[0] !== state.ExitCode
    ) {
      return blocked(
        interruption(deadline, signal) ?? "docker-error",
        "confirmed",
        id,
        attached.bytes,
      );
    }
    return {
      kind: "exited",
      exitCode: state.ExitCode,
      stdout: Buffer.alloc(0),
      cleanup: "confirmed",
      container: id,
      bytes: diagnostics,
    };
  }
  async #runProbe(
    id: string,
    assertion: ProbeAssertion,
    argv: readonly string[],
    input: string,
    archive: Buffer,
    deadline: number,
    outputBytes: number,
    signal?: AbortSignal,
  ): Promise<ContainerResult> {
    const commandFailure = (result: ProcessResult, bytes = 0) =>
      blocked(
        result.kind === "exited" || result.kind === "process-error"
          ? "docker-error"
          : result.kind,
        "confirmed",
        id,
        bytes,
      );
    const started = await this.#invoke(
      ["container", "start", id],
      deadline,
      signal,
    );
    if (started.kind !== "exited" || started.code !== 0)
      return commandFailure(started);
    const unpacked = await this.#invoke(
      ["container", "exec", "--interactive", id, ...extract],
      deadline,
      signal,
      archive,
    );
    if (unpacked.kind !== "exited" || unpacked.code !== 0)
      return commandFailure(unpacked);
    const probe = await this.#invoke(
      [
        "container",
        "exec",
        "--interactive",
        "--workdir=/candidate",
        id,
        ...cleanExecutable,
        checkerRuntime,
        "-e",
        probeLauncher,
        "--",
        String(outputBytes),
        ...argv,
      ],
      deadline,
      signal,
      Buffer.from(input),
      outputBytes + probeHeaderBytes,
    );
    if (probe.kind !== "exited") return commandFailure(probe, probe.bytes);
    const frame = probe.stdout;
    if (probe.bytes !== frame.length) return commandFailure(probe);
    if (probe.code === 125 && frame.length === 1 && frame[0] === 1)
      return blocked("output-limit", "confirmed", id, outputBytes);
    if (
      frame.length < probeHeaderBytes ||
      frame[0] !== 0 ||
      frame[1] !== probe.code
    )
      return commandFailure(probe);
    const output = frame.subarray(probeHeaderBytes);
    const outputSize = frame.readUInt32BE(2);
    if (outputSize < output.length || outputSize > outputBytes)
      return commandFailure(probe);

    const running = await this.#inspect(id, deadline, signal);
    if (
      !running?.State.Running ||
      running.State.OOMKilled ||
      running.State.Error
    ) {
      return blocked(
        interruption(deadline, signal) ?? "docker-error",
        "confirmed",
        id,
        outputSize,
      );
    }

    const observation = {
      kind: "exited" as const,
      exitCode: probe.code,
      stdout: output,
      cleanup: "confirmed" as const,
      container: id,
      bytes: outputSize,
      artifact: null,
    };
    const digest =
      "sha256:" + createHash("sha256").update(output).digest("hex");
    if (
      probe.code !== 0 ||
      !output.length ||
      digest !== assertion.expectedDigest
    )
      return observation;

    const remaining = outputBytes - outputSize;
    const artifact = await this.#invoke(
      [
        "container",
        "exec",
        "--user",
        artifactUser,
        id,
        ...cleanExecutable,
        checkerRuntime,
        "-e",
        artifactReader,
        "--",
        assertion.artifact,
        String(remaining),
      ],
      deadline,
      signal,
      undefined,
      remaining,
    );
    const bytes = outputSize + artifact.bytes;
    if (artifact.kind !== "exited") return commandFailure(artifact, bytes);
    if (artifact.code === 11)
      return blocked("output-limit", "confirmed", id, bytes);
    if (artifact.code === 10 && artifact.bytes === 0) return observation;
    if (artifact.code !== 0) return commandFailure(artifact, bytes);
    return { ...observation, artifact: artifact.stdout, bytes };
  }
}
