import { z } from "zod";
import { freeze, isCredential, type DeepReadonly } from "../contract-values.js";
import { same, snapshot, validVersion } from "./identity.js";

const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const identifier = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._@-]*$/)
  .refine((value) => !isCredential(value));
const destination = z.string().refine(
  (path) =>
    path.startsWith("/") &&
    path.normalize("NFC") === path &&
    !isCredential(path) &&
    path
      .slice(1)
      .split("/")
      .every((part) => part !== "" && part !== "." && part !== "..") &&
    [...path].every(
      (character) =>
        character >= " " && character !== "\x7f" && character !== "\\",
    ),
);
const scopeFields = {
  destination,
  authorityDigest: digest,
  previewDigest: digest,
};
const scopeSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("runtime-release"),
    ...scopeFields,
    packageDigest: digest,
    sourceInventoryDigest: digest,
  }),
  z.strictObject({
    kind: z.literal("jvm-source-collection"),
    ...scopeFields,
    snapshotDigest: digest,
    collectionDigest: digest,
  }),
]);
const commandSchema = z.strictObject({
  version: z.literal(1),
  attemptId: identifier,
  ownerId: identifier,
  approvalId: identifier,
  revision: z.number().int().safe().nonnegative(),
  scope: scopeSchema,
});

export type OfflinePublicationCommand = DeepReadonly<
  z.infer<typeof commandSchema>
>;
type Scope = OfflinePublicationCommand["scope"];
type Limits = Readonly<{
  maxItems: number;
  maxItemBytes: number;
  maxTotalBytes: number;
  maxObservationMs: number;
  maxDurationMs: number;
}>;
type Usage = Readonly<{
  items: number;
  largestItemBytes: number;
  totalBytes: number;
}>;
type Approval = Readonly<
  Pick<
    OfflinePublicationCommand,
    "approvalId" | "ownerId" | "revision" | "scope"
  > & {
    validFromMs: number;
    expiresAtMs: number;
    limits: Limits;
  }
>;
type SealedStage = Readonly<{
  stageId: string;
  directoryIdentityDigest: string;
  /** Seal of the complete physical inventory, stable at the published reference. */
  inventoryDigest: string;
}>;
type VerifiedCollection = Readonly<
  SealedStage & {
    attemptId: string;
    scope: Scope;
    usage: Usage;
    /** Portable digest independently recomputed from the complete observed collection. */
    contentDigest: string;
  }
>;
type DestinationIdentity = Readonly<{
  destination: string;
  ownerId: string;
  rootDigest: string;
}>;

export type OfflinePublicationObservation = Readonly<{
  principalId: string;
  approval: Approval | null;
  nowMs: number;
  /** Oldest contributing observation in this guarded read. */
  observedAtMs: number;
  current: Readonly<{ scope: Scope; revision: number; usage: Usage }> | null;
  custody:
    | Readonly<{ kind: "unknown" | "unsafe" }>
    | Readonly<DestinationIdentity & { kind: "vacant" }>
    | Readonly<
        DestinationIdentity & VerifiedCollection & { kind: "published" }
      >;
  staged: VerifiedCollection | null;
}>;

type Claim = Readonly<{
  command: OfflinePublicationCommand;
  approval: Approval;
  rootDigest: string;
  usage: Usage;
  claimedAtMs: number;
}>;
type PublicationEvidence = Readonly<
  SealedStage & {
    claim: Claim;
    publishedAtMs: number;
  }
>;
export type OfflinePublicationSlot =
  | Readonly<{ kind: "vacant" }>
  | Readonly<{ kind: "unresolved"; command: OfflinePublicationCommand }>
  | Readonly<{ kind: "claimed"; claim: Claim }>
  | Readonly<{ kind: "published"; evidence: PublicationEvidence }>;

type Rejection =
  | "invalid-command"
  | "unauthorized"
  | "conflicting-attempt"
  | "scope-mismatch"
  | "limits-exceeded"
  | "stale-evidence"
  | "unverified-destination";
type Hold =
  | "unknown-claim"
  | "claim-already-held"
  | "unknown-staging"
  | "unverified-staging"
  | "unknown-publication"
  | "unverified-publication";
export type OfflinePublicationOutcome =
  | Readonly<{ kind: "rejected"; reason: Rejection }>
  | Readonly<{ kind: "held"; attemptId: string; reason: Hold }>
  | Readonly<{ kind: "published"; evidence: PublicationEvidence }>;
type ClaimDecision =
  OfflinePublicationOutcome | Readonly<{ kind: "claimed"; claim: Claim }>;
type Unknown = Readonly<{ kind: "unknown" }>;

export interface OfflinePublicationLookup {
  /** Authenticate the actual principal and read the exact approval from independent custody.
   * Verify the live preview, authority and destination. For staged and published collections,
   * verify the physical inventory and derive the portable digest from the observed content in
   * the scope's canonical format. A runtime package digest requires verifying every asset
   * against its manifest. Read under the guard with fresh observations of sealed assets. */
  observe(
    command: OfflinePublicationCommand,
    stageId?: string,
  ): OfflinePublicationObservation | null;
}

export interface OfflinePublicationPort {
  /** Look up both the attempt ID and canonical destination under one exclusive guard.
   * If either exists, supply that slot. If they disagree, reject the conflict. Only the
   * invocation atomically persisting both the unique reservation and claim returns `claimed`.
   * A lost result, including one before the claim write, leaves the same attempt fenced
   * (`unresolved` or `claimed`). If the store cannot confirm the fence, fail closed for those keys. */
  reserveAndClaim(
    command: OfflinePublicationCommand,
    decide: (current: OfflinePublicationSlot) => ClaimDecision,
  ): ClaimDecision | Unknown;
  /** Use only this claim's bounded private staging and approved content. Only JVM source
   * staging may fetch. Enforce the claim's limits and expiration during staging. */
  stage(
    claim: Claim,
  ): Promise<Readonly<SealedStage & { kind: "staged" }> | Unknown>;
  /** Invoke the decision under the destination guard with the actual retained slot.
   * Keep the destination and verified stage sealed through one atomic publication of the
   * entire collection, its evidence and completion record. Return `published` only after
   * that commit. Any uncertainty retains the same claim or exact completed record. */
  publishAtomically(
    claim: Claim,
    stageId: string,
    decide: (current: OfflinePublicationSlot) => OfflinePublicationOutcome,
  ): OfflinePublicationOutcome | Unknown;
}

function reject(reason: Rejection): OfflinePublicationOutcome {
  return freeze({ kind: "rejected" as const, reason });
}

function hold(
  command: OfflinePublicationCommand,
  reason: Hold,
): OfflinePublicationOutcome {
  return freeze({
    kind: "held" as const,
    attemptId: command.attemptId,
    reason,
  });
}

function validatePublicationCommand(raw: unknown) {
  const parsed = commandSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { scope } = parsed.data;
  return scope.destination.endsWith("/" + approvedContentDigest(scope))
    ? freeze(parsed.data)
    : null;
}

function approvedContentDigest(scope: Scope) {
  return scope.kind === "runtime-release"
    ? scope.packageDigest
    : scope.collectionDigest;
}

function validDigest(value: string) {
  return digest.safeParse(value).success;
}

function validStageReference(stage: SealedStage) {
  return (
    identifier.safeParse(stage.stageId).success &&
    validDigest(stage.directoryIdentityDigest) &&
    validDigest(stage.inventoryDigest)
  );
}

function authenticApproval(
  command: OfflinePublicationCommand,
  facts: OfflinePublicationObservation | null,
): facts is OfflinePublicationObservation & { approval: Approval } {
  const approval = facts?.approval;
  return (
    !!approval &&
    facts.principalId === command.ownerId &&
    approval.ownerId === command.ownerId &&
    approval.approvalId === command.approvalId &&
    approval.revision === command.revision &&
    same(approval.scope, command.scope)
  );
}

function isFresh(
  facts: OfflinePublicationObservation,
  maxObservationMs: number,
) {
  return (
    validVersion(facts.nowMs) &&
    validVersion(facts.observedAtMs) &&
    facts.observedAtMs <= facts.nowMs &&
    facts.nowMs - facts.observedAtMs <= maxObservationMs
  );
}

function limitsAreValid(limits: Limits, usage: Usage) {
  return (
    [
      limits.maxItems,
      limits.maxItemBytes,
      limits.maxTotalBytes,
      limits.maxObservationMs,
      limits.maxDurationMs,
    ].every((limit) => validVersion(limit) && limit > 0) &&
    validVersion(usage.items) &&
    usage.items > 0 &&
    usage.items <= limits.maxItems &&
    validVersion(usage.totalBytes) &&
    usage.totalBytes <= limits.maxTotalBytes &&
    validVersion(usage.largestItemBytes) &&
    usage.largestItemBytes <= limits.maxItemBytes &&
    usage.largestItemBytes <= usage.totalBytes &&
    Math.ceil(usage.totalBytes / usage.items) <= usage.largestItemBytes
  );
}

function matchesDestination(
  command: OfflinePublicationCommand,
  custody: DestinationIdentity,
) {
  return (
    custody.destination === command.scope.destination &&
    custody.ownerId === command.ownerId &&
    validDigest(custody.rootDigest)
  );
}

function validateActivePublication(
  command: OfflinePublicationCommand,
  facts: OfflinePublicationObservation & { approval: Approval },
) {
  const { approval, current, custody } = facts;
  if (
    !current ||
    current.revision !== command.revision ||
    !same(current.scope, command.scope)
  )
    return { kind: "invalid" as const, reason: "scope-mismatch" as const };
  if (!limitsAreValid(approval.limits, current.usage))
    return { kind: "invalid" as const, reason: "limits-exceeded" as const };
  if (
    !validVersion(approval.validFromMs) ||
    !validVersion(approval.expiresAtMs) ||
    !isFresh(facts, approval.limits.maxObservationMs) ||
    facts.nowMs < approval.validFromMs ||
    facts.nowMs >= approval.expiresAtMs
  )
    return { kind: "invalid" as const, reason: "stale-evidence" as const };
  if (custody.kind !== "vacant" || !matchesDestination(command, custody))
    return {
      kind: "invalid" as const,
      reason: "unverified-destination" as const,
    };
  return {
    kind: "active" as const,
    usage: current.usage,
    rootDigest: custody.rootDigest,
  };
}

function matchesCollection(claim: Claim, collection: VerifiedCollection) {
  return (
    collection.attemptId === claim.command.attemptId &&
    same(collection.scope, claim.command.scope) &&
    same(collection.usage, claim.usage) &&
    collection.contentDigest === approvedContentDigest(claim.command.scope)
  );
}

function matchesStageReference(expected: SealedStage, observed: SealedStage) {
  return (
    validStageReference(expected) &&
    expected.stageId === observed.stageId &&
    expected.directoryIdentityDigest === observed.directoryIdentityDigest &&
    expected.inventoryDigest === observed.inventoryDigest
  );
}

function readPublished(
  command: OfflinePublicationCommand,
  facts: OfflinePublicationObservation,
  evidence: PublicationEvidence,
) {
  const { claim } = evidence;
  const { custody } = facts;
  if (
    custody.kind !== "published" ||
    !matchesDestination(command, custody) ||
    custody.rootDigest !== claim.rootDigest ||
    !matchesStageReference(evidence, custody) ||
    !matchesCollection(claim, custody) ||
    !isFresh(facts, claim.approval.limits.maxObservationMs) ||
    facts.observedAtMs < evidence.publishedAtMs
  )
    return hold(command, "unverified-publication");
  return snapshot({ kind: "published" as const, evidence });
}

function decideClaim(
  command: OfflinePublicationCommand,
  facts: OfflinePublicationObservation | null,
  slot: OfflinePublicationSlot,
): ClaimDecision {
  if (!authenticApproval(command, facts)) return reject("unauthorized");
  switch (slot.kind) {
    case "published":
      return same(slot.evidence.claim.command, command)
        ? readPublished(command, facts, slot.evidence)
        : reject("conflicting-attempt");
    case "claimed":
    case "unresolved":
      return same(
        slot.kind === "claimed" ? slot.claim.command : slot.command,
        command,
      )
        ? hold(command, "claim-already-held")
        : reject("conflicting-attempt");
    case "vacant": {
      const current = validateActivePublication(command, facts);
      if (current.kind === "invalid") return reject(current.reason);
      return snapshot({
        kind: "claimed" as const,
        claim: {
          command,
          approval: facts.approval,
          usage: current.usage,
          rootDigest: current.rootDigest,
          claimedAtMs: facts.nowMs,
        },
      });
    }
  }
}

function decidePublication(
  claim: Claim,
  stage: SealedStage,
  facts: OfflinePublicationObservation | null,
  slot: OfflinePublicationSlot,
): OfflinePublicationOutcome {
  const { command } = claim;
  if (slot.kind !== "claimed" || !same(slot.claim, claim))
    return hold(command, "unknown-publication");
  if (!authenticApproval(command, facts)) return reject("unauthorized");
  const current = validateActivePublication(command, facts);
  if (current.kind === "invalid") return reject(current.reason);
  if (
    !same(facts.approval, claim.approval) ||
    !same(current.usage, claim.usage)
  )
    return reject("scope-mismatch");
  if (current.rootDigest !== claim.rootDigest)
    return reject("unverified-destination");
  if (
    facts.observedAtMs < claim.claimedAtMs ||
    facts.nowMs - claim.claimedAtMs > claim.approval.limits.maxDurationMs
  )
    return reject("stale-evidence");
  const { staged } = facts;
  if (
    !staged ||
    !matchesStageReference(stage, staged) ||
    !matchesCollection(claim, staged)
  )
    return hold(command, "unverified-staging");
  return freeze({
    kind: "published" as const,
    evidence: {
      claim,
      stageId: staged.stageId,
      directoryIdentityDigest: staged.directoryIdentityDigest,
      inventoryDigest: staged.inventoryDigest,
      publishedAtMs: facts.nowMs,
    },
  });
}

/** Coordinate one offline publication. The held attempt never grants another staging launch. */
export async function publishOfflineCollection(
  raw: unknown,
  lookup: OfflinePublicationLookup,
  port: OfflinePublicationPort,
): Promise<OfflinePublicationOutcome> {
  const command = validatePublicationCommand(raw);
  if (!command) return reject("invalid-command");
  const admission = port.reserveAndClaim(command, (slot) =>
    decideClaim(command, lookup.observe(command), slot),
  );
  if (admission.kind === "unknown") return hold(command, "unknown-claim");
  if (admission.kind !== "claimed") return admission;
  const { claim } = admission;
  const staged = await port.stage(claim);
  if (staged.kind === "unknown" || !validStageReference(staged))
    return hold(command, "unknown-staging");
  const stage = snapshot(staged);
  const { stageId } = stage;
  const written = port.publishAtomically(claim, stageId, (slot) =>
    decidePublication(claim, stage, lookup.observe(command, stageId), slot),
  );
  return written.kind === "unknown"
    ? hold(command, "unknown-publication")
    : written;
}
