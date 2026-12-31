import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { isAbsolute, join } from "node:path";
import { isDeepStrictEqual, stripVTControlCharacters } from "node:util";
import { z } from "zod";
import type {
  GateNotStarted,
  GateObservation,
} from "../../domain/project-gates.js";
import { interruption, runProcess, type ProcessResult } from "./process.js";

const outputBytes = 64 * 1024;
const cleanupMs = 10_000;
const ownershipLabel = "ai-runner.project-check";
const imageDigest = /^sha256:[a-f0-9]{64}$/u;
const fullId = /^[a-f0-9]{64}$/u;
const fixedEnvironment = [
  "-i",
  "PATH=/usr/local/bin:/usr/bin:/bin",
  "HOME=/scratch",
  "TMPDIR=/scratch",
  "TMP=/scratch",
  "TEMP=/scratch",
  "LC_ALL=C.UTF-8",
];

// The approved image supplies this shell and its utilities. Check actual mount
// and process flags before any candidate code runs, even on a daemon with a
// different default seccomp profile. The marker precedes all candidate output.
const bootstrap = `
source_ro= scratch_tmpfs= seccomp= no_new_privs= zero_caps=
while IFS=' ' read -r id parent device root point options rest; do
  case "$point:$options" in
    /candidate:ro|/candidate:ro,*) source_ro=1 ;;
    /scratch:rw|/scratch:rw,*)
      case " $rest" in *' - tmpfs '*) scratch_tmpfs=1 ;; esac ;;
  esac
done </proc/self/mountinfo
while read -r key value; do
  case "$key$value" in
    Seccomp:2) seccomp=1 ;;
    NoNewPrivs:1) no_new_privs=1 ;;
    CapEff:0000000000000000) zero_caps=1 ;;
  esac
done </proc/self/status
[ "$source_ro$scratch_tmpfs$seccomp$no_new_privs$zero_caps" = 11111 ] || exit 125
if [ "$1" = probe ]; then
  executable=$(/usr/bin/realpath -e -- "$3") || exit 125
  case "$executable" in
    /bin/*|/usr/bin/*|/usr/local/bin/*|/opt/*) [ -f "$executable" ] && [ -x "$executable" ] || exit 125 ;;
    *) exit 125 ;;
  esac
fi
umask 077
printf '%s\\n' "$2" || exit 125
shift 2
exec "$@"
`;

type ProjectDockerRequest = Readonly<{ image: string; timeoutSeconds: number }>;
type ProjectGate = ProjectDockerRequest &
  Readonly<{
    name: string;
    source: string;
    argv: readonly string[];
    suite: null | Readonly<{
      id: string;
      probe: readonly string[];
      input: string;
      expectedDigest: string;
      commandDigest: string;
    }>;
  }>;

type DockerBounds = {
  deadline: number;
  outputBytes: number;
  signal?: AbortSignal;
};
type Docker = (
  args: readonly string[],
  options: DockerBounds & { input?: Buffer },
) => Promise<ProcessResult>;
type Exited = Extract<ProcessResult, { kind: "exited" }>;
type ContainerPhase = "command" | "probe";

const readinessReasons = {
  imageId: "Project check requires an immutable image ID.",
  invalidTimeout: "Invalid project check timeout.",
  account: "Project checks require an unprivileged local account.",
  client: "Project check requires a trusted local Docker CLI and Unix socket.",
  config: "Project check could not create a private Docker client directory.",
  daemon: "Project check could not verify local Linux daemon resource bounds.",
  image: "Project check could not verify the approved local image.",
  imagePolicy:
    "Project check image identity or volume policy could not be verified.",
  reservation:
    "Project check could not query local Docker for the reservation.",
  timeout: "Project check Docker readiness inspection stopped (timeout).",
  cancelled: "Project check cancelled.",
} as const;
type ReadinessReason = (typeof readinessReasons)[keyof typeof readinessReasons];
type ProjectReadiness = Readonly<
  { kind: "ready" } | { kind: "refused"; reason: ReadinessReason }
>;

class ReadinessRefusal extends Error {
  constructor(readonly reason: ReadinessReason) {
    super(reason);
  }
}

const daemonPolicy = z.object({
  OSType: z.literal("linux"),
  MemoryLimit: z.literal(true),
  SwapLimit: z.literal(true),
  PidsLimit: z.literal(true),
  CpuCfsQuota: z.literal(true),
});
const imageInfo = z.object({
  Id: z.string(),
  Os: z.literal("linux"),
  Config: z.object({ Volumes: z.record(z.string(), z.unknown()).nullable() }),
});
const bind = z.object({
  Type: z.literal("bind"),
  Source: z.string(),
  Target: z.literal("/candidate"),
  ReadOnly: z.literal(true),
  BindOptions: z.object({
    Propagation: z.literal("rprivate"),
    NonRecursive: z.literal(true),
  }),
});
const noEntries = z.array(z.unknown()).length(0).nullable();
const containerInfo = z.object({
  Id: z.string(),
  Name: z.string(),
  Image: z.string(),
  Path: z.literal("/usr/bin/env"),
  Args: z.array(z.string()),
  RestartCount: z.literal(0),
  Mounts: z.tuple([
    z.object({
      Type: z.literal("bind"),
      Source: z.string(),
      Destination: z.literal("/candidate"),
      RW: z.literal(false),
      Propagation: z.literal("rprivate"),
    }),
  ]),
  Config: z.object({
    User: z.string(),
    WorkingDir: z.literal("/candidate"),
    Labels: z.record(z.string(), z.string()),
    Healthcheck: z.object({ Test: z.tuple([z.literal("NONE")]) }),
    AttachStdin: z.literal(true),
    AttachStdout: z.literal(true),
    AttachStderr: z.literal(true),
    Tty: z.literal(false),
    OpenStdin: z.literal(true),
  }),
  HostConfig: z.object({
    Privileged: z.literal(false),
    ReadonlyRootfs: z.literal(true),
    NetworkMode: z.literal("none"),
    PublishAllPorts: z.literal(false),
    PidMode: z.literal(""),
    IpcMode: z.literal("private"),
    CgroupnsMode: z.literal("private"),
    UTSMode: z.literal(""),
    UsernsMode: z.literal(""),
    CapDrop: z.tuple([z.literal("ALL")]),
    CapAdd: noEntries,
    Binds: noEntries,
    Devices: noEntries,
    DeviceCgroupRules: noEntries,
    DeviceRequests: noEntries,
    VolumesFrom: noEntries,
    GroupAdd: noEntries,
    AutoRemove: z.literal(false),
    RestartPolicy: z.object({ Name: z.literal("no") }),
    LogConfig: z.object({ Type: z.literal("none") }),
    PidsLimit: z.literal(64),
    NanoCpus: z.literal(1_000_000_000),
    Memory: z.literal(268_435_456),
    MemorySwap: z.literal(268_435_456),
    ShmSize: z.literal(16_777_216),
    Ulimits: z.tuple([
      z.object({
        Name: z.literal("core"),
        Hard: z.literal(0),
        Soft: z.literal(0),
      }),
    ]),
    SecurityOpt: z.array(z.string()).length(2),
    Mounts: z.tuple([bind]),
    Tmpfs: z.record(z.string(), z.string()),
  }),
  State: z.object({
    Status: z.enum(["created", "exited"]),
    Running: z.literal(false),
    Pid: z.literal(0),
    OOMKilled: z.literal(false),
    Dead: z.literal(false),
    Paused: z.literal(false),
    Restarting: z.literal(false),
    Error: z.literal(""),
    ExitCode: z.number().int().min(0).max(255),
    StartedAt: z.string(),
    FinishedAt: z.string(),
  }),
});
const neverStarted = "0001-01-01T00:00:00Z";

function validSourcePath(path: string) {
  return isAbsolute(path) && !/[\p{Cc},"]/u.test(path);
}

function checkReadinessRequest({
  image,
  timeoutSeconds,
}: ProjectDockerRequest) {
  if (typeof image !== "string" || !imageDigest.test(image))
    throw new ReadinessRefusal(readinessReasons.imageId);
  if (
    !Number.isInteger(timeoutSeconds) ||
    timeoutSeconds < 1 ||
    timeoutSeconds > 1800
  )
    throw new ReadinessRefusal(readinessReasons.invalidTimeout);
}

function checkRequest(gate: ProjectGate, signal?: AbortSignal) {
  if (signal?.aborted) throw new Error("Project check cancelled.");
  if (!/^ai-runner-[a-f0-9]{64}$/u.test(gate.name))
    throw new Error("Invalid project check reservation name.");
  checkReadinessRequest(gate);
  if (!validSourcePath(gate.source))
    throw new Error("Invalid project check source path.");
  function argvValid(argv: readonly string[]) {
    return (
      !!argv[0] &&
      argv.every((part) => typeof part === "string" && !part.includes("\0")) &&
      Buffer.byteLength(JSON.stringify(argv)) <= 16 * 1024
    );
  }
  if (!argvValid(gate.argv))
    throw new Error("Invalid project check arguments.");
  if (gate.suite !== null) {
    const { probe, input, expectedDigest, commandDigest, id } = gate.suite;

    if (
      !argvValid(probe) ||
      probe.length !== 3 ||
      probe[0] !== "/usr/local/bin/node" ||
      probe[1] !== "-e" ||
      !probe[2]?.trim() ||
      !imageDigest.test(expectedDigest) ||
      !imageDigest.test(commandDigest) ||
      [expectedDigest, commandDigest].includes(
        "sha256:" + createHash("sha256").digest("hex"),
      ) ||
      !id ||
      Buffer.byteLength(input) > outputBytes
    ) {
      throw new Error(
        "Project check requires an approved trusted probe and observation.",
      );
    }
  }
}

function completed(result: ProcessResult, operation: string): Exited {
  if (result.kind !== "exited")
    throw new Error(`Project check ${operation} stopped (${result.kind}).`);
  return result;
}

function decode<T>(
  command: ProcessResult,
  schema: z.ZodType<T>,
  failure: Error,
): T {
  if (command.kind === "exited" && command.code === 0) {
    try {
      const decoded = schema.safeParse(JSON.parse(command.stdout.toString()));
      if (decoded.success) return decoded.data;
    } catch {
      /* Treat any malformed daemon reply as unverified. */
    }
  }
  throw failure;
}

function diagnosticText(stdout: Buffer, stderr: Buffer) {
  return stripVTControlCharacters(
    Buffer.concat([stdout, Buffer.from("\n"), stderr]).toString("utf8"),
  )
    .replace(/[\p{Cc}\p{Cf}]/gu, (character) =>
      /[\n\t]/u.test(character) ? character : "",
    )
    .replace(
      /-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\n]*PRIVATE KEY-----|$)/gu,
      "[redacted private key]",
    )
    .replace(
      /\b(authorization\s*[:=]\s*)(?:bearer|basic)\s+[^\s,;]+/giu,
      "[redacted]",
    )
    .replace(
      /((?:api[_-]?key|token|password|passwd|secret|access[_-]?key)[\w-]*["']?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/giu,
      "[redacted]",
    )
    .replace(
      /\b(?:sk-[\w-]{8,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|xox[baprs]-[\w-]{8,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{35}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/gu,
      "[redacted]",
    )
    .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/giu, "$1[redacted]@")
    .trim();
}

function boundDiagnostic(text: string, limit: number, keepEnd = false) {
  const bytes = Buffer.from(text);
  if (bytes.length <= limit) return { output: text, truncated: false };
  const kept = keepEnd ? bytes.subarray(-limit) : bytes.subarray(0, limit);
  return {
    output: kept.toString("utf8").replace(/\uFFFD/gu, "?"),
    truncated: true,
  };
}

export function canRefuseAfterLookup(
  lookup: ProcessResult,
  phase: ContainerPhase,
): boolean {
  if (phase !== "command") return false;
  // Partial output can conceal a conflicting reservation. Keep it pending.
  return lookup.kind === "exited"
    ? lookup.code !== 0 && lookup.stdout.length === 0
    : lookup.bytes === 0;
}

async function runContainer(
  input: Readonly<{
    docker: Docker;
    source: string;
    image: string;
    name: string;
    user: string;
    scratch: string;
    deadline: number;
    signal: AbortSignal | undefined;
    argv: readonly string[];
    phase: ContainerPhase;
    stdin: Buffer;
  }>,
) {
  const {
    docker,
    source,
    image,
    name,
    user,
    scratch,
    deadline,
    signal,
    argv,
    phase,
    stdin,
  } = input;
  const bounds = { deadline, outputBytes, ...(signal && { signal }) };
  const nameFilter = [
    "container",
    "ls",
    "--all",
    "--quiet",
    "--no-trunc",
    "--filter",
    `name=^/${name}$`,
  ];
  const lookup = await docker(nameFilter, bounds);
  if (canRefuseAfterLookup(lookup, phase))
    throw new ReadinessRefusal(readinessReasons.reservation);
  const available = completed(lookup, "reservation lookup");
  if (available.code !== 0 || available.stdout.length !== 0)
    throw new Error(
      "Project check could not verify an unused container reservation.",
    );

  const startupWitness = `ai-runner-project-gate-ready-${randomBytes(16).toString("hex")}`;
  const ready = Buffer.from(`${startupWitness}\n`);
  const args = [
    ...fixedEnvironment,
    "/bin/sh",
    "-c",
    bootstrap,
    "project-gate",
    phase,
    startupWitness,
    ...argv,
  ];
  const create = await docker(
    [
      "container",
      "create",
      "--pull=never",
      "--interactive",
      `--name=${name}`,
      `--label=${ownershipLabel}=${name}`,
      `--user=${user}`,
      "--network=none",
      "--ipc=private",
      "--cgroupns=private",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--security-opt=seccomp=builtin",
      "--read-only",
      "--no-healthcheck",
      "--pids-limit=64",
      "--memory=256m",
      "--memory-swap=256m",
      "--cpus=1",
      "--ulimit=core=0:0",
      "--restart=no",
      "--log-driver=none",
      "--shm-size=16m",
      "--tmpfs",
      `/scratch:${scratch}`,
      "--mount",
      `type=bind,source=${source},target=/candidate,readonly,bind-propagation=rprivate,bind-recursive=disabled`,
      "--workdir=/candidate",
      "--entrypoint=/usr/bin/env",
      image,
      ...args,
    ],
    bounds,
  );
  const id =
    create.kind === "exited" && create.code === 0
      ? create.stdout.toString().trim()
      : "";
  // Docker may have accepted create before the client lost its reply. Preserve
  // the reservation and do not infer ownership of anything found by name.
  if (!fullId.test(id))
    throw new Error(
      `Project check create is uncertain (${create.kind}). Inspect reservation ${name}.`,
    );

  async function inspect() {
    const state = decode(
      completed(
        await docker(
          ["container", "inspect", "--format", "{{json .}}", id],
          bounds,
        ),
        "inspection",
      ),
      containerInfo,
      new Error(
        "Project check could not verify container isolation and state.",
      ),
    );
    const { Config: config, HostConfig: host } = state;
    if (
      state.Id !== id ||
      state.Name !== `/${name}` ||
      state.Image !== image ||
      config.User !== user ||
      config.Labels[ownershipLabel] !== name ||
      !isDeepStrictEqual(state.Args, args) ||
      state.Mounts[0].Source !== source ||
      host.Mounts[0].Source !== source ||
      !host.SecurityOpt.includes("seccomp=builtin") ||
      !host.SecurityOpt.some((option) =>
        /^no-new-privileges(?:=true)?$/u.test(option),
      ) ||
      !isDeepStrictEqual(Object.entries(host.Tmpfs), [["/scratch", scratch]])
    ) {
      throw new Error(
        "Project check could not verify the exact container isolation and inputs.",
      );
    }
    return state.State;
  }

  async function verifyRemoval() {
    const cleanup = { deadline: performance.now() + cleanupMs, outputBytes };
    await docker(["container", "rm", "--force", id], cleanup);
    // A verified private PID namespace terminates its children with its init.
    // Confirm exact removal against the daemon, including the reserved name.
    const listings = await Promise.all([
      docker(
        [
          "container",
          "ls",
          "--all",
          "--quiet",
          "--no-trunc",
          "--filter",
          `id=${id}`,
        ],
        cleanup,
      ),
      docker(nameFilter, cleanup),
    ]);
    if (
      listings.some(
        (listing) =>
          listing.kind !== "exited" ||
          listing.code !== 0 ||
          listing.stdout.length !== 0,
      )
    ) {
      throw new Error(
        `Project check cleanup is uncertain. Inspect reservation ${name}.`,
      );
    }
  }

  try {
    const initial = await inspect();
    if (initial.Status !== "created" || initial.StartedAt !== neverStarted)
      throw new Error("Project check container did not start unused.");
    const result = completed(
      await docker(["container", "start", "--attach", "--interactive", id], {
        ...bounds,
        input: stdin,
      }),
      "execution",
    );
    const settled = await inspect();
    if (
      settled.Status !== "exited" ||
      settled.StartedAt === neverStarted ||
      settled.FinishedAt === neverStarted ||
      settled.ExitCode !== result.code ||
      !result.stdout.subarray(0, ready.length).equals(ready)
    ) {
      throw new Error(
        "Project check could not verify the contained command exit.",
      );
    }
    return {
      exit: settled.ExitCode,
      stdout: result.stdout.subarray(ready.length),
      stderr: result.stderr,
    };
  } finally {
    await verifyRemoval();
  }
}

type ContainerExit = Awaited<ReturnType<typeof runContainer>>;

function probeEvidence(
  suite: NonNullable<ProjectGate["suite"]>,
  command: ContainerExit,
  probe: ContainerExit,
) {
  const digest =
    "sha256:" + createHash("sha256").update(probe.stdout).digest("hex");
  const commandDigest =
    "sha256:" + createHash("sha256").update(command.stdout).digest("hex");
  const observation = { exit: probe.exit, digest, commandDigest };
  const commandWarning =
    commandDigest === suite.commandDigest
      ? ""
      : "\nRequired command output was missing or differed from the approval.";
  if (probe.exit === 0 && digest === suite.expectedDigest)
    return { observation, suffix: commandWarning, log: null };

  const log = boundDiagnostic(
    diagnosticText(probe.stdout, probe.stderr),
    4096,
    true,
  );
  const suffix =
    commandWarning +
    `\nRequired suite observation did not match the approval (probe exit ${probe.exit}).\n${log.output}`;
  return { observation, suffix, log };
}

function localAccount() {
  let account;
  try {
    account = userInfo();
  } catch {
    throw new ReadinessRefusal(readinessReasons.account);
  }
  if (account.uid <= 0 || account.gid < 0)
    throw new ReadinessRefusal(readinessReasons.account);
  return account;
}

async function withDockerClient<T>(
  home: string,
  use: (docker: Docker) => Promise<T>,
): Promise<T> {
  const executable = ["/usr/local/bin/docker", "/usr/bin/docker"].find(
    existsSync,
  );
  const socket = [
    "/var/run/docker.sock",
    join(home, ".docker", "run", "docker.sock"),
  ].find(existsSync);
  if (
    !executable ||
    !socket ||
    !(await stat(socket).catch(() => null))?.isSocket()
  ) {
    throw new ReadinessRefusal(readinessReasons.client);
  }
  const configDir = await mkdtemp(
    join(tmpdir(), "ai-runner-project-check-"),
  ).catch(() => null);
  if (!configDir) throw new ReadinessRefusal(readinessReasons.config);
  try {
    const docker: Docker = (args, options) =>
      runProcess(
        executable,
        ["--host", `unix://${socket}`, "--config", configDir, ...args],
        { HOME: configDir, PATH: "/usr/bin:/bin" },
        options,
      );
    return await use(docker);
  } finally {
    await rm(configDir, { recursive: true, force: true }).catch(() => {
      throw new Error(
        "Project check could not remove its private Docker client directory.",
      );
    });
  }
}

function requireReadinessTime(deadline: number, signal?: AbortSignal) {
  const stopped = interruption(deadline, signal);
  if (stopped) throw new ReadinessRefusal(readinessReasons[stopped]);
}

async function requireReadyDocker(
  docker: Docker,
  image: string,
  bounds: DockerBounds,
) {
  // Join both clients before removing their shared private directory.
  const [daemon, inspected] = await Promise.allSettled([
    docker(["info", "--format", "{{json .}}"], bounds),
    docker(["image", "inspect", "--format", "{{json .}}", image], bounds),
  ]);
  if (daemon.status !== "fulfilled" || inspected.status !== "fulfilled")
    throw new Error("Project check could not complete its Docker inspections.");
  requireReadinessTime(bounds.deadline, bounds.signal);
  decode(
    daemon.value,
    daemonPolicy,
    new ReadinessRefusal(readinessReasons.daemon),
  );
  const pinned = decode(
    inspected.value,
    imageInfo,
    new ReadinessRefusal(readinessReasons.image),
  );
  if (pinned.Id !== image || Object.keys(pinned.Config.Volumes ?? {}).length)
    throw new ReadinessRefusal(readinessReasons.imagePolicy);
}

/** Inspect only the local prerequisites for a future project gate. */
export async function checkProjectReadiness(
  settings: ProjectDockerRequest,
): Promise<ProjectReadiness> {
  try {
    checkReadinessRequest(settings);
    const deadline = performance.now() + settings.timeoutSeconds * 1000;
    await withDockerClient(localAccount().homedir, (docker) =>
      requireReadyDocker(docker, settings.image, { deadline, outputBytes }),
    );
    requireReadinessTime(deadline);
    return { kind: "ready" };
  } catch (error) {
    if (error instanceof ReadinessRefusal)
      return { kind: "refused", reason: error.reason };
    throw new Error("Project check could not verify Docker readiness.");
  }
}

/** The caller owns the durable reservation and exclusive custody of the exact source copy. */
export async function runProjectGate(
  gate: ProjectGate,
  signal?: AbortSignal,
): Promise<GateObservation | GateNotStarted> {
  checkRequest(gate, signal);
  try {
    // Let client cleanup settle before admitting a refusal to retry.
    return await launchProjectGate(gate, signal);
  } catch (error) {
    if (error instanceof ReadinessRefusal)
      return { kind: "notStarted", reason: error.reason };
    throw error;
  }
}

async function launchProjectGate(
  gate: ProjectGate,
  signal?: AbortSignal,
): Promise<GateObservation> {
  const started = performance.now();
  const deadline = started + gate.timeoutSeconds * 1000;
  const { uid, gid, homedir } = localAccount();
  const projection = await lstat(gate.source).catch(() => null);
  const source = await realpath(gate.source).catch(() => null);
  if (
    !projection?.isDirectory() ||
    projection.uid !== uid ||
    (projection.mode & 0o077) !== 0 ||
    !source ||
    !validSourcePath(source)
  ) {
    throw new Error(
      "Project check requires a private runner-owned source directory.",
    );
  }
  const user = `${uid}:${gid}`;
  const scratch = `rw,exec,nosuid,nodev,size=67108864,uid=${uid},gid=${gid},mode=0700`;
  return withDockerClient(homedir, async (docker) => {
    const bounds = { deadline, outputBytes, ...(signal && { signal }) };
    await requireReadyDocker(docker, gate.image, bounds);
    const common = {
      docker,
      source,
      image: gate.image,
      user,
      scratch,
      deadline,
      signal,
    };
    const command = await runContainer({
      ...common,
      name: gate.name,
      argv: gate.argv,
      phase: "command",
      stdin: Buffer.alloc(0),
    });
    let probe: ReturnType<typeof probeEvidence> | null = null;
    if (command.exit === 0 && gate.suite !== null) {
      const observed = await runContainer({
        ...common,
        name: `${gate.name}-probe`,
        argv: [
          "/usr/local/bin/node",
          "--permission",
          "--allow-fs-read=/candidate",
          "-e",
          gate.suite.probe[2]!,
        ],
        phase: "probe",
        stdin: Buffer.from(gate.suite.input),
      });
      probe = probeEvidence(gate.suite, command, observed);
    }
    const stopped = interruption(deadline, signal);
    if (stopped) throw new Error(`Project check stopped (${stopped}).`);
    const suffix = probe?.suffix ?? "";
    const probeLog = probe?.log;
    const commandLog = boundDiagnostic(
      diagnosticText(command.stdout, command.stderr),
      outputBytes - Buffer.byteLength(suffix),
    );
    const logStatus =
      commandLog.truncated || probeLog?.truncated
        ? "truncated"
        : commandLog.output || probeLog?.output
          ? "available"
          : "unavailable";
    return {
      exit: command.exit,
      output: commandLog.output + suffix,
      logStatus,
      durationMs: Math.round(performance.now() - started),
      observation: probe?.observation ?? null,
    };
  });
}
