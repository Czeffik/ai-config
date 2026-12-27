import { z } from "zod";
import { freeze } from "../contract-values.js";
import {
  jvmProvisionManifest,
  type JvmProvisionManifest,
} from "../jvm-contracts.js";
import {
  canonicalJvmProvisionAuthority,
  canonicalJvmProvisionRecord,
  canonicalJvmUpstreamMap,
  compareText,
  hasDistinctJvmPaths,
  jvmInputRevision,
  jvmProjectInput,
  jvmProvisionDigest,
  validateJvmProvisionAuthority,
  verifyReviewedJvmSources,
  type JvmProvisionAuthority,
} from "./jvm-provision-authority.js";
import { canonicalJvmProvision } from "./jvm-selection.js";

export {
  canonicalJvmProvisionAuthority,
  canonicalJvmUpstreamMap,
  jvmProvisionAuthority,
  jvmUpstreamMap,
  type JvmProvisionAuthority,
  type JvmUpstreamMap,
} from "./jvm-provision-authority.js";

const command = z.strictObject({
  mode: z.enum(["preview", "verify"]),
  planRef: jvmProvisionDigest,
  inputRevision: jvmInputRevision,
  manifest: jvmProvisionManifest,
});

const project = z.strictObject({
  inputRevision: jvmInputRevision,
  inputs: z.array(jvmProjectInput),
  pins: z.json(),
});
const blobObservations = z.array(
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("missing"), digest: jvmProvisionDigest }),
    z.strictObject({
      kind: z.literal("unverifiable"),
      digest: jvmProvisionDigest,
    }),
    z.strictObject({
      kind: z.literal("present"),
      digest: jvmProvisionDigest,
      observedDigest: jvmProvisionDigest,
      bytes: z.int().nonnegative(),
    }),
  ]),
);

export type TrustedJvmProvisionFacts = Readonly<{
  approval: unknown;
  upstreams: unknown;
  project: unknown;
  blobs: unknown;
}>;

type Sha256 = (canonical: string) => string;
type ReviewedSource = NonNullable<
  ReturnType<typeof verifyReviewedJvmSources>
>[number];
type SourceBlob = Omit<ReviewedSource, "id"> & { inventoryIds: string[] };
type Rejection =
  | "invalid-command"
  | "invalid-authority"
  | "approval-mismatch"
  | "snapshot-mismatch"
  | "upstream-map-mismatch"
  | "stale-inputs"
  | "pins-mismatch"
  | "inventory-mismatch"
  | "limits-exceeded"
  | "invalid-blob-observation"
  | "blob-mismatch"
  | "incomplete-collection";

function reject(reason: Rejection) {
  return freeze({ kind: "rejected" as const, reason });
}

export function canonicalJvmProvisionPins(
  pins: JvmProvisionManifest["pins"],
): string {
  const { dependencySnapshotDigest: _self, ...observed } = pins;
  return canonicalJvmProvisionRecord(observed);
}

function validateJvmProvisionCommand(raw: unknown) {
  return command.safeParse(raw);
}

function validateObservedProject(raw: unknown) {
  return project.safeParse(raw);
}

function validateBlobObservations(raw: unknown) {
  return blobObservations.safeParse(raw);
}

function seal(canonical: string, sha256: Sha256): string {
  return `sha256:${sha256(canonical)}`;
}

/** All observations and approval come from independent readers in the trusted application. */
export function prepareJvmSourceBlobs(
  raw: unknown,
  trusted: TrustedJvmProvisionFacts,
  sha256: Sha256,
) {
  const parsed = validateJvmProvisionCommand(raw);
  if (!parsed.success) return reject("invalid-command");
  const { manifest, planRef, inputRevision, mode } = parsed.data;
  const authority = validateJvmProvisionAuthority(
    trusted.approval,
    trusted.upstreams,
  );
  if (!authority) return reject("invalid-authority");
  const { approval, upstreams } = authority;
  if (planRef !== approval.planRef || inputRevision !== approval.inputRevision)
    return reject("approval-mismatch");
  if (
    manifest.pins.dependencySnapshotDigest !== approval.snapshotDigest ||
    seal(canonicalJvmProvision(manifest), sha256) !== approval.snapshotDigest
  )
    return reject("snapshot-mismatch");
  if (
    upstreams.version !== approval.upstreamMapVersion ||
    seal(canonicalJvmUpstreamMap(upstreams), sha256) !==
      approval.upstreamMapDigest
  )
    return reject("upstream-map-mismatch");
  if (
    approval.inventoryIds.length > approval.limits.maxItems ||
    manifest.inventory.length > approval.limits.maxItems ||
    upstreams.items.length > approval.limits.maxItems
  )
    return reject("limits-exceeded");

  const projectRefusal = verifyProject(
    manifest,
    approval,
    trusted.project,
    sha256,
  );
  if (projectRefusal) return projectRefusal;
  const sources = verifyReviewedJvmSources(manifest, approval, upstreams);
  if (!sources) return reject("inventory-mismatch");
  const content = collectBlobs(sources, approval.limits);
  if (content.kind === "rejected") return content;
  const observations = verifyBlobs(content.collection, trusted.blobs);
  if (observations.kind === "rejected") return observations;

  const { collection, totalBytes } = content;
  const { missingBlobs, missingBytes } = observations;
  const authorityDigest = seal(
    canonicalJvmProvisionAuthority(approval),
    sha256,
  );
  const evidence = {
    planRef,
    inputRevision,
    snapshotDigest: approval.snapshotDigest,
    authorityDigest,
    collection,
    totalBytes,
  };
  if (mode === "verify") {
    if (missingBlobs.length) return reject("incomplete-collection");
    return freeze({ kind: "verified" as const, ...evidence });
  }
  const preview = {
    kind: "previewed" as const,
    ...evidence,
    limits: approval.limits,
    missingBlobs,
    missingBytes,
  };
  return freeze({
    ...preview,
    previewDigest: seal(canonicalJvmProvisionRecord(preview), sha256),
  });
}

function verifyProject(
  manifest: JvmProvisionManifest,
  approval: JvmProvisionAuthority,
  raw: unknown,
  sha256: Sha256,
) {
  const observed = validateObservedProject(raw);
  if (
    !observed.success ||
    observed.data.inputRevision !== approval.inputRevision ||
    !sameProjectFiles(manifest.inputs, observed.data.inputs)
  )
    return reject("stale-inputs");
  const pins = canonicalJvmProvisionPins(manifest.pins);
  if (
    !observed.data.pins ||
    typeof observed.data.pins !== "object" ||
    canonicalJvmProvisionRecord(observed.data.pins) !== pins ||
    seal(pins, sha256) !== approval.sourcePinsDigest
  )
    return reject("pins-mismatch");
  return undefined;
}

function sameProjectFiles(
  expected: JvmProvisionManifest["inputs"],
  observed: readonly z.infer<typeof jvmProjectInput>[],
): boolean {
  if (
    expected.length !== observed.length ||
    !hasDistinctJvmPaths(observed.map(({ path }) => path))
  )
    return false;
  const digests = new Map(observed.map(({ path, digest }) => [path, digest]));
  return expected.every(({ path, digest }) => digests.get(path) === digest);
}

function collectBlobs(
  sources: ReviewedSource[],
  limits: JvmProvisionAuthority["limits"],
) {
  const byDigest = new Map<string, SourceBlob>();
  let totalBytes = 0;
  for (const { id, ...source } of sources.sort((a, b) =>
    compareText(a.id, b.id),
  )) {
    const existing = byDigest.get(source.digest);
    if (existing) {
      if (existing.bytes !== source.bytes) return reject("inventory-mismatch");
      existing.inventoryIds.push(id);
      continue;
    }
    if (
      source.bytes > limits.maxBlobBytes ||
      source.bytes > limits.maxTotalBytes - totalBytes
    )
      return reject("limits-exceeded");
    byDigest.set(source.digest, { ...source, inventoryIds: [id] });
    totalBytes += source.bytes;
  }
  const collection = [...byDigest.values()].sort((a, b) =>
    compareText(a.digest, b.digest),
  );
  return { kind: "collected" as const, collection, totalBytes };
}

function verifyBlobs(collection: SourceBlob[], raw: unknown) {
  const parsed = validateBlobObservations(raw);
  if (!parsed.success) return reject("invalid-blob-observation");
  const observed = new Map(parsed.data.map((blob) => [blob.digest, blob]));
  if (
    observed.size !== parsed.data.length ||
    observed.size !== collection.length
  )
    return reject("invalid-blob-observation");
  const missingBlobs: SourceBlob[] = [];
  let missingBytes = 0;
  for (const blob of collection) {
    const actual = observed.get(blob.digest);
    if (!actual) return reject("invalid-blob-observation");
    if (
      actual.kind === "unverifiable" ||
      (actual.kind === "present" &&
        (actual.observedDigest !== blob.digest || actual.bytes !== blob.bytes))
    )
      return reject("blob-mismatch");
    if (actual.kind === "missing") {
      missingBlobs.push(blob);
      missingBytes += blob.bytes;
    }
  }
  return { kind: "observed" as const, missingBlobs, missingBytes };
}
