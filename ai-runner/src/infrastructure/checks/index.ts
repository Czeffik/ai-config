import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, normalize } from "node:path";
import { z } from "zod";
import type { SyncCheckAttempt } from "../../domain/conflicts/checks.js";
import type { OrdinaryCheckAttempt } from "../../domain/coordination/ordinary-checks.js";
import {
  approvedProfile,
  checkRecipeId,
  freeze,
  relativePath,
  type ApprovedProfile,
} from "../../domain/contracts.js";
import {
  same,
  validVersion,
  type Owner,
} from "../../domain/coordination/identity.js";
import { machineReceipt, type MachineReceipt } from "../../domain/evidence.js";
import {
  exactArchive,
  hasRequiredTest,
  type CandidateFile,
} from "./candidate.js";
import {
  bootstrap,
  containerPolicy,
  DockerChecker,
  npmLauncher,
  probePolicy,
  type Cleanup,
  type DockerConfig,
  type Phase,
} from "./docker.js";
import { interruption, type Interruption } from "./process.js";

export type { CandidateFile } from "./candidate.js";

const npmTest = Object.freeze(["/usr/local/bin/npm", "test"]);
const maxTimerMs = 2 ** 31 - 1;
const maxOutputBytes = 16 * 1024 * 1024;
const hash = (bytes: string | Buffer) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** Probe input, argv, behavioral expectation and file expectation come from
 * the reviewed harness. Probe stdout and artifact bytes are observed separately. */
const manifest = z
  .strictObject({
    version: z.literal(1),
    probes: z
      .array(
        z.strictObject({
          recipeId: checkRecipeId,
          artifact: relativePath,
          argv: z.tuple(
            [z.string().regex(/^\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/u)],
            z
              .string()
              .max(4096)
              .refine((value) => !value.includes("\0")),
          ),
          input: z
            .string()
            .max(8192)
            .refine((value) => !value.includes("\0")),
          expectedDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
          expectedArtifactDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
        }),
      )
      .min(1)
      .refine(
        (probes) =>
          new Set(probes.map(({ recipeId }) => recipeId)).size ===
          probes.length,
      ),
  })
  .transform(freeze);
export type CheckHarness = z.infer<typeof manifest>;

export function harnessDigest(harness: CheckHarness) {
  const identity = [
    harness.version,
    containerPolicy,
    bootstrap,
    npmLauncher,
    probePolicy,
    npmTest,
    harness.probes.map(
      ({
        recipeId,
        artifact,
        argv,
        input,
        expectedDigest,
        expectedArtifactDigest,
      }) => [
        recipeId,
        artifact,
        argv,
        input,
        expectedDigest,
        expectedArtifactDigest,
      ],
    ),
  ];
  return hash(JSON.stringify(identity));
}

type Attempt = OrdinaryCheckAttempt | SyncCheckAttempt;
export type OfflineCheckRequest = Readonly<{
  attempt: Attempt;
  profile: ApprovedProfile;
  candidate: readonly CandidateFile[];
  /** Loaded through the application-owned, single-winner effect start. The
   * application must independently verify model termination before invoking. */
  effect: Readonly<{
    attemptId: string;
    generation: number;
    startedVersion: number;
    state: "executing" | "uncertain";
    modelTermination: "verified" | "running" | "uncertain";
  }>;
}>;

const parseCheckerProfile = approvedProfile.parse;

export function checkerProfileDigest(profile: ApprovedProfile) {
  return hash(JSON.stringify(parseCheckerProfile(profile)));
}

type StartIdentity = OfflineCheckRequest["effect"];
export type CheckerStartEvidence = Readonly<{
  start: StartIdentity & Readonly<{ attempt: Attempt }>;
  reservation: Readonly<{
    id: string;
    owner: Owner;
    expectedVersion: number;
    target: Readonly<{
      kind: "ordinary-check" | "sync-check";
      attempt: Attempt;
    }>;
  }>;
  approval: Readonly<{
    owner: Owner;
    profile: ApprovedProfile;
    digest: string;
  }>;
}>;

export interface CheckerAuthority {
  /** Independently load the exact executing start, historical reservation and
   * current approved profile from trusted state. Return null if any proof has
   * been superseded, termination is unresolved or admission cannot be verified.
   * The original dispatch still requires the application's single-winner CAS. */
  readStart(owner: Owner, attemptId: string): CheckerStartEvidence | null;
  /** Fence the first effectful Docker dispatch after read-only preflight. */
  authorizeDispatch?(evidence: CheckerStartEvidence): boolean;
}

type ProbeObservation = Readonly<{
  exitCode: number;
  outputDigest: string | null;
  passed: boolean;
}>;

type BlockReason =
  | Interruption
  | "unverified-start"
  | "invalid-approval"
  | "invalid-candidate"
  | "required-test-missing"
  | "image-unavailable"
  | "docker-error";
type Disposition = "passed" | "required-test-failed" | "assertion-failed";
type Effects = Readonly<{
  cleanup: Cleanup;
  containers: readonly string[];
  names: readonly string[];
}>;
export type OfflineCheckResult =
  | (Effects & Readonly<{ kind: "blocked"; reason: BlockReason }>)
  | (Effects &
      Readonly<{
        kind: "observed";
        disposition: Disposition;
        receipt: MachineReceipt;
        probe: ProbeObservation | null;
        failingAssertions: readonly string[];
        reproduction: Readonly<{
          recipeId: string;
          tree: string;
          checkerDigest: string;
          imageId: string;
        }>;
      }>);

function blocked(
  reason: BlockReason,
  effects: Effects = {
    cleanup: "not-needed",
    containers: [],
    names: [],
  },
): OfflineCheckResult {
  return freeze({ kind: "blocked", reason, ...effects });
}

function verifiedStart({ attempt, effect }: OfflineCheckRequest) {
  return (
    effect.state === "executing" &&
    effect.modelTermination === "verified" &&
    effect.attemptId === attempt.id &&
    [
      attempt.expectedVersion,
      attempt.reservedVersion,
      attempt.subject.generation,
      effect.startedVersion,
      effect.generation,
    ].every(validVersion) &&
    attempt.subject.generation <= attempt.expectedVersion &&
    attempt.reservedVersion === attempt.expectedVersion + 1 &&
    attempt.reservedVersion <= effect.startedVersion &&
    effect.startedVersion <= effect.generation
  );
}

function durableStart(
  request: OfflineCheckRequest,
  authority: CheckerAuthority,
) {
  const { attempt, effect } = request;
  const { owner, phase } = attempt.subject;
  try {
    const evidence = authority.readStart(owner, attempt.id);
    if (!evidence) return null;
    const { start, reservation, approval } = evidence;
    if (
      !same(start, { ...effect, attempt }) ||
      reservation.id !== attempt.id ||
      reservation.expectedVersion !== attempt.expectedVersion ||
      !same(reservation.owner, owner) ||
      reservation.target.kind !==
        (phase === "ordinary-card" || phase === "ordinary-stage"
          ? "ordinary-check"
          : "sync-check") ||
      !same(reservation.target.attempt, start.attempt) ||
      !same(approval.owner, owner) ||
      !same(approval.profile, request.profile) ||
      approval.digest !== checkerProfileDigest(approval.profile)
    )
      return null;
    return structuredClone(evidence);
  } catch {
    return null;
  }
}

/** Names are stable for the durable attempt and effect generation. An
 * interrupted create can be located independently during recovery. */
export function checkContainerName(
  attempt: Attempt,
  generation: number,
  phase: Phase,
) {
  const { owner } = attempt.subject;
  const suffix = hash(
    JSON.stringify([
      owner.repository,
      owner.runId,
      owner.planRef,
      attempt.id,
      generation,
    ]),
  ).slice(7, 47);
  return `ai-runner-check-${suffix}-${phase}`;
}

function validateApprovedInputs(
  request: OfflineCheckRequest,
  harnesses: ReadonlyMap<string, CheckHarness>,
) {
  const profile = approvedProfile.safeParse(request.profile);
  if (!profile.success || profile.data.version !== 1) return null;
  const { attempt } = request;
  const settings = profile.data;
  if (
    !same(settings.checker, attempt.checker) ||
    settings.target.repository !== attempt.subject.owner.repository
  )
    return null;
  const recipe = settings.checks.find((entry) => same(entry, attempt.recipe));
  const { subject } = attempt;
  if (
    subject.phase === "ordinary-card"
      ? recipe?.scope !== "card" || recipe.cardId !== subject.origin.cardId
      : recipe?.scope !== "stage"
  )
    return null;
  const probe = harnesses
    .get(settings.checker.digest)
    ?.probes.find((entry) => entry.recipeId === recipe?.recipeId);
  const timeoutMs = settings.limits.timeoutSeconds * 1000;
  if (
    !recipe ||
    !probe ||
    recipe.assertions[1].path !== probe.artifact ||
    recipe.assertions[1].digest !== probe.expectedArtifactDigest ||
    timeoutMs < 1 ||
    timeoutMs > maxTimerMs ||
    settings.limits.outputBytes > maxOutputBytes ||
    !attempt.id ||
    !attempt.subject.owner.runId ||
    !attempt.subject.owner.planRef
  )
    return null;
  return {
    recipe,
    probe,
    timeoutMs,
    outputBytes: settings.limits.outputBytes,
    checker: settings.checker,
  };
}

function validateDockerConfig(options: DockerConfig) {
  const { dockerExecutable, dockerSocket } = options;
  if (
    ![dockerExecutable, dockerSocket].every(
      (path) =>
        isAbsolute(path) && normalize(path) === path && !/[\p{Cc}]/u.test(path),
    )
  )
    throw new Error(
      "Absolute trusted Docker executable and local socket paths are required",
    );
  return Object.freeze({ dockerExecutable, dockerSocket });
}

function validateHarnesses(harnesses: readonly CheckHarness[]) {
  return new Map(
    harnesses.map((entry) => {
      const parsed = manifest.parse(entry);
      return [harnessDigest(parsed), parsed] as const;
    }),
  );
}

export class OfflineChecker {
  readonly #options: DockerConfig;
  readonly #harnesses: ReadonlyMap<string, CheckHarness>;
  readonly #authority: CheckerAuthority;

  constructor(
    options: DockerConfig &
      Readonly<{
        harnesses: readonly CheckHarness[];
        authority: CheckerAuthority;
      }>,
  ) {
    this.#options = validateDockerConfig(options);
    this.#authority = options.authority;
    this.#harnesses = validateHarnesses(options.harnesses);
  }

  async run(
    request: OfflineCheckRequest,
    signal?: AbortSignal,
  ): Promise<OfflineCheckResult> {
    if (signal?.aborted) return blocked("cancelled");
    if (!verifiedStart(request)) return blocked("unverified-start");

    const verified = durableStart(request, this.#authority);
    if (!verified) return blocked("unverified-start");
    const {
      start: { attempt, generation },
      approval: { profile },
    } = verified;
    const approved = validateApprovedInputs(
      { ...request, attempt, profile },
      this.#harnesses,
    );
    if (!approved) return blocked("invalid-approval");
    const deadline = performance.now() + approved.timeoutMs;
    const candidate = exactArchive(request.candidate, attempt.subject.tree);
    if (!candidate) return blocked("invalid-candidate");
    const { archive, packageManifest } = candidate;
    if (!packageManifest || !hasRequiredTest(packageManifest))
      return blocked("required-test-missing");
    const packageDigest = hash(packageManifest);
    const afterArchive = interruption(deadline, signal);
    if (afterArchive) return blocked(afterArchive);

    // Empty private CLI configuration prevents inherited contexts, credentials
    // and client-side proxy settings from reaching the daemon or the candidate.
    let directory: string;
    try {
      directory = mkdtempSync(join(tmpdir(), "ai-runner-check-client-"));
    } catch {
      return blocked("docker-error");
    }
    const names: string[] = [];
    const containers: string[] = [];
    let cleanup: Cleanup = "not-needed";
    let remainingOutput = approved.outputBytes;
    const effects = () => ({ cleanup, containers, names });
    const docker = new DockerChecker(this.#options, directory);
    const execute = async (
      phase: Phase,
      argv: readonly string[],
      input: string,
    ) => {
      const name = checkContainerName(attempt, generation, phase);
      const result = await docker.run(
        name,
        phase,
        approved.checker.imageId,
        argv,
        input,
        archive,
        deadline,
        remainingOutput,
        signal,
        phase === "probe" ? { probe: approved.probe } : { packageDigest },
      );
      if (result.cleanup !== "not-needed") {
        names.push(name);
        cleanup = result.cleanup;
      }
      if (result.container) containers.push(result.container);
      remainingOutput -= result.bytes;
      return result;
    };
    const collect = async () => {
      if (
        !(await docker.imageAvailable(
          approved.checker.imageId,
          deadline,
          signal,
        ))
      ) {
        return blocked(interruption(deadline, signal) ?? "image-unavailable");
      }
      if (this.#authority.authorizeDispatch) {
        const latest = durableStart(request, this.#authority);
        if (!latest || !this.#authority.authorizeDispatch(latest))
          return blocked("unverified-start");
      }
      const submitted = await execute("submitted", npmTest, "");
      if (submitted.kind !== "exited")
        return blocked(submitted.kind, effects());
      const afterSubmitted = interruption(deadline, signal);
      if (afterSubmitted) return blocked(afterSubmitted, effects());
      if (submitted.exitCode !== 0) {
        return observation(
          attempt,
          approved,
          "required-test-failed",
          submitted.exitCode,
          null,
          null,
          effects(),
        );
      }
      const probe = await execute(
        "probe",
        approved.probe.argv,
        approved.probe.input,
      );
      if (probe.kind !== "exited") return blocked(probe.kind, effects());
      const afterProbe = interruption(deadline, signal);
      if (afterProbe) return blocked(afterProbe, effects());
      const outputDigest = probe.stdout.length ? hash(probe.stdout) : null;
      const probeObservation = {
        exitCode: probe.exitCode,
        outputDigest,
        passed:
          probe.exitCode === 0 &&
          outputDigest === approved.probe.expectedDigest,
      };
      const observedDigest = probe.artifact ? hash(probe.artifact) : null;
      const passed =
        probeObservation.passed &&
        observedDigest === approved.probe.expectedArtifactDigest;
      return observation(
        attempt,
        approved,
        passed ? "passed" : "assertion-failed",
        submitted.exitCode,
        observedDigest,
        probeObservation,
        effects(),
      );
    };
    let result: OfflineCheckResult;
    try {
      result = await collect();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    const afterCleanup = interruption(deadline, signal);
    return result.kind === "observed" && afterCleanup
      ? blocked(afterCleanup, effects())
      : result;
  }
}

const parseCheckReceipt = machineReceipt.parse;

function observation(
  attempt: Attempt,
  { recipe, checker }: NonNullable<ReturnType<typeof validateApprovedInputs>>,
  disposition: Disposition,
  exitCode: number,
  observedDigest: string | null,
  probe: ProbeObservation | null,
  effects: Effects,
): OfflineCheckResult {
  const { owner, tree } = attempt.subject;
  const receipt = parseCheckReceipt({
    version: 1,
    kind: "check",
    id: randomUUID(),
    runId: owner.runId,
    planRef: owner.planRef,
    attemptId: attempt.id,
    candidate: tree,
    recipeId: recipe.recipeId,
    checkerDigest: checker.digest,
    imageId: checker.imageId,
    scope: recipe.scope,
    ...(recipe.scope === "card" && { cardId: recipe.cardId }),
    checkId: recipe.name,
    argv: recipe.argv,
    assertions: recipe.assertions,
    observedExitCode: exitCode,
    observedDigest,
    passed: disposition === "passed",
  });
  const failingAssertions = [
    ...(exitCode !== 0 ? ["exit-zero"] : []),
    ...(probe && !probe.passed ? ["behavioral-probe"] : []),
    ...(probe?.passed && observedDigest !== recipe.assertions[1].digest
      ? [recipe.assertions[1].path]
      : []),
  ];
  return freeze({
    kind: "observed",
    disposition,
    ...effects,
    receipt,
    probe,
    failingAssertions,
    reproduction: {
      recipeId: recipe.recipeId,
      tree,
      checkerDigest: checker.digest,
      imageId: checker.imageId,
    },
  });
}
