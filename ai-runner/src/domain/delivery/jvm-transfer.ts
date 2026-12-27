import { same, validVersion } from "../coordination/identity.js";
import type {
  OfflinePublicationCommand,
  OfflinePublicationObservation,
  OfflinePublicationPort,
} from "../coordination/offline-publication.js";
import {
  prepareJvmSourceBlobs,
  type TrustedJvmProvisionFacts,
} from "./jvm-provision.js";
import { canonicalJvmProvisionRecord } from "./jvm-provision-authority.js";

type Claim = Parameters<OfflinePublicationPort["stage"]>[0];
type InspectClaim = () => Claim | null;
type ConsumeTransfer = (candidate: Claim) => boolean;
type Preview = Extract<
  ReturnType<typeof prepareJvmSourceBlobs>,
  { kind: "previewed" }
>;
type Stage<Reference, Context extends unknown[]> = (
  claim: Claim,
  inspectClaim: InspectClaim,
  consumeTransfer: ConsumeTransfer,
  ...context: Context
) => Promise<Reference | null>;

export type JvmSourceTransferFacts = Readonly<{
  publication: OfflinePublicationObservation;
  /** Retained output of the originally approved source preview. */
  sealedPreview: Preview;
  /** Independently loaded preview inputs, including the approved manifest. */
  sourceCommand: unknown;
  sourceFacts: TrustedJvmProvisionFacts;
}>;

export type JvmSourceBlobTransfer = Readonly<{
  url: string;
  digest: string;
  bytes: number;
  deadlineMs: number;
}>;

export interface JvmSourceTransferPort {
  /** Fixed, independently reviewed HTTPS prefixes in canonical URL form, ending in /. */
  readonly allowedSourcePrefixes: readonly string[];
  readonly signal: AbortSignal;
  /** The same trusted millisecond clock as the guarded publication observations. */
  nowMs(): number;
  sha256(canonical: string): string;
  /** Reload current approval, preview inputs and custody from trusted sources.
   * Observe the original source store independently of this attempt's staging. */
  observe(command: OfflinePublicationCommand): JvmSourceTransferFacts | null;
  /** Immediately request one exact blob, once. Report verified only after the
   * private sink has confirmed independently measured bytes and digest. Enforce
   * the deadline and signal throughout the request, sink and cleanup. Keep
   * incomplete or uncertain work quarantined. Never report raw diagnostics. */
  transfer(
    blob: JvmSourceBlobTransfer,
    signal: AbortSignal,
  ): Promise<
    | Readonly<{ kind: "verified"; digest: string; bytes: number }>
    | Readonly<{ kind: "unknown" }>
  >;
}

function readBoundPreview(claim: Claim, port: JvmSourceTransferPort) {
  const { command } = claim;
  const { scope } = command;
  if (scope.kind !== "jvm-source-collection") return null;
  const facts = port.observe(command);
  if (!facts) return null;
  const { publication, sealedPreview } = facts;
  const { principalId, approval, current, custody, nowMs, observedAtMs } =
    publication;
  if (
    principalId !== command.ownerId ||
    !same(approval, claim.approval) ||
    !current ||
    current.revision !== command.revision ||
    !same(current.scope, scope) ||
    !same(current.usage, claim.usage) ||
    custody.kind !== "vacant" ||
    custody.ownerId !== command.ownerId ||
    custody.destination !== scope.destination ||
    custody.rootDigest !== claim.rootDigest ||
    publication.staged !== null ||
    !validVersion(nowMs) ||
    !validVersion(observedAtMs) ||
    observedAtMs < claim.claimedAtMs ||
    observedAtMs > nowMs
  )
    return null;

  const preview = prepareJvmSourceBlobs(
    facts.sourceCommand,
    facts.sourceFacts,
    (canonical) => port.sha256(canonical),
  );
  if (
    preview.kind !== "previewed" ||
    !same(preview, sealedPreview) ||
    preview.previewDigest !== scope.previewDigest ||
    preview.authorityDigest !== scope.authorityDigest ||
    preview.snapshotDigest !== scope.snapshotDigest ||
    `sha256:${port.sha256(canonicalJvmProvisionRecord(preview.collection))}` !==
      scope.collectionDigest ||
    preview.collection.length !== claim.usage.items ||
    preview.totalBytes !== claim.usage.totalBytes ||
    preview.collection.reduce(
      (largest, { bytes }) => Math.max(largest, bytes),
      0,
    ) !== claim.usage.largestItemBytes
  )
    return null;
  return { preview, nowMs, observedAtMs };
}

function validPrefix(prefix: string): boolean {
  const url = URL.parse(prefix);
  return (
    !!url &&
    url.href === prefix &&
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    /^\/(?:[A-Za-z0-9._+~/-]+\/)?$/.test(url.pathname) &&
    !url.search &&
    !url.hash &&
    prefix.endsWith("/")
  );
}

async function transferMissingBlobs(
  claim: Claim,
  inspectClaim: InspectClaim,
  port: JvmSourceTransferPort,
  allowedPrefixes: readonly string[],
): Promise<boolean> {
  const baseline = readBoundPreview(claim, port);
  if (!baseline || port.signal.aborted) return false;
  const { preview } = baseline;
  const { missingBlobs } = preview;

  // Validate every planned origin before the first send. A slash-terminated
  // canonical prefix matches the exact origin and complete path segments.
  if (
    missingBlobs.length &&
    (!allowedPrefixes.every(validPrefix) ||
      missingBlobs.some(
        ({ url }) =>
          allowedPrefixes.filter((prefix) => url.startsWith(prefix)).length !==
          1,
      ))
  )
    return false;

  const { limits, expiresAtMs } = claim.approval;
  const deadlineMs = Math.min(
    expiresAtMs,
    claim.claimedAtMs + limits.maxDurationMs,
    claim.claimedAtMs + preview.limits.maxSeconds * 1_000,
  );
  let previousMs = claim.claimedAtMs;
  const withinBudget = (nowMs: number, earliestMs: number) =>
    !port.signal.aborted &&
    validVersion(nowMs) &&
    nowMs >= earliestMs &&
    nowMs < deadlineMs;

  function liveAt(current: NonNullable<typeof baseline>) {
    if (!same(inspectClaim(), claim)) return null;
    const nowMs = port.nowMs();
    return withinBudget(nowMs, Math.max(current.nowMs, previousMs)) &&
      nowMs - current.observedAtMs <= limits.maxObservationMs
      ? nowMs
      : null;
  }

  let current = baseline;
  for (const blob of missingBlobs) {
    const startMs = liveAt(current);
    if (startMs === null) return false;

    const { url, digest, bytes } = blob;
    const result = await port.transfer(
      Object.freeze({ url, digest, bytes, deadlineMs }),
      port.signal,
    );
    const settledMs = port.nowMs();
    if (
      result.kind !== "verified" ||
      result.digest !== digest ||
      result.bytes !== bytes ||
      !withinBudget(settledMs, startMs)
    )
      return false;
    previousMs = settledMs;
    const refreshed = readBoundPreview(claim, port);
    if (!refreshed || !same(refreshed.preview.missingBlobs, missingBlobs))
      return false;
    current = refreshed;
  }
  return liveAt(current) !== null;
}

/** Compose only into the trusted publisher's winning stager. Its one-use grant
 * admits the exact live claim. Its inspector reads the durable claim independently
 * under both unique keys. Both capabilities end when the winning stager returns. */
export function createJvmSourceTransferStage<
  Reference,
  Context extends unknown[],
>(
  port: JvmSourceTransferPort,
  stageCollection: Stage<Reference, Context>,
): Stage<Reference, Context> {
  const allowedPrefixes = [...port.allowedSourcePrefixes];
  return async (claim, inspectClaim, consumeTransfer, ...context) => {
    if (claim.command.scope.kind === "jvm-source-collection") {
      try {
        if (consumeTransfer(claim) !== true) return null;
        if (
          !(await transferMissingBlobs(
            claim,
            inspectClaim,
            port,
            allowedPrefixes,
          ))
        )
          return null;
      } catch {
        return null;
      }
    }
    return stageCollection(claim, inspectClaim, consumeTransfer, ...context);
  };
}
