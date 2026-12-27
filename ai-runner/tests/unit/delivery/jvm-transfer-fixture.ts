import { vi } from "vitest";
import { same } from "../../../src/domain/coordination/identity.js";
import {
  publishOfflineCollection,
  type OfflinePublicationPort,
} from "../../../src/domain/coordination/offline-publication.js";
import {
  canonicalJvmProvisionPins,
  canonicalJvmUpstreamMap,
  prepareJvmSourceBlobs,
  type JvmUpstreamMap,
} from "../../../src/domain/delivery/jvm-provision.js";
import { canonicalJvmProvisionRecord } from "../../../src/domain/delivery/jvm-provision-authority.js";
import { canonicalJvmProvision } from "../../../src/domain/delivery/jvm-selection.js";
import {
  createJvmSourceTransferStage,
  type JvmSourceTransferFacts,
  type JvmSourceTransferPort,
} from "../../../src/domain/delivery/jvm-transfer.js";
import { jvmProvisionManifest } from "../../../src/domain/jvm-contracts.js";
import {
  jvmDigest,
  jvmProvisionManifestFixture,
} from "../../fixtures/jvm-contracts.js";
import { publicationFixture } from "../coordination/offline-publication-fixture.js";
import { sha256 } from "./jvm-selection-fixture.js";

export const mavenPrefix = "https://repo.maven.apache.org/maven2/";
export const vendorPrefix = "https://downloads.vendor.com/releases/";
const seal = (value: string) => `sha256:${sha256(value)}`;

function sourceFixture(present: readonly string[], root: string) {
  const manifest = jvmProvisionManifestFixture();
  manifest.origins = [mavenPrefix, root];
  for (const item of manifest.inventory.slice(2)) {
    item.origin = `${root}${item.id}/${item.version}/archive.tar`;
  }
  // Separate reviewed coordinates share one exact content object.
  manifest.inventory[0]!.digest = manifest.inventory[1]!.digest;
  const parsed = jvmProvisionManifest.parse(manifest);
  manifest.pins.dependencySnapshotDigest = seal(canonicalJvmProvision(parsed));

  const upstreams: JvmUpstreamMap = {
    kind: "jvm-upstream-map",
    version: 1,
    repositories: [
      { id: "central", kind: "maven", root: mavenPrefix },
      {
        id: "vendor",
        kind: "release",
        root,
        layout: { kind: "name-version-directory" },
      },
    ],
    items: parsed.inventory.map(({ origin, ...item }, index) => ({
      ...item,
      source:
        index < 2
          ? {
              kind: "maven",
              repositoryId: "central",
              artifactPath: origin.slice(mavenPrefix.length),
              coordinates: {
                group: "org.example",
                artifact: index === 0 ? "engine" : "core",
                version: item.version,
                extension: "jar",
              },
              bytes: 11,
            }
          : {
              kind: "release",
              repositoryId: "vendor",
              artifactPath: origin.slice(root.length),
              release: {
                name: item.id,
                version: item.version,
                asset: "archive.tar",
              },
              bytes: 11 + index,
            },
    })),
  };
  const observations = [
    ...new Map(
      upstreams.items.flatMap(({ digest, source }) =>
        source.kind === "derived"
          ? []
          : [
              [
                digest,
                {
                  kind: "present",
                  digest,
                  observedDigest: digest,
                  bytes: source.bytes,
                },
              ] as const,
            ],
      ),
    ).values(),
  ];
  const planRef = jvmDigest("b");
  const inputRevision = "a".repeat(40);
  const { dependencySnapshotDigest, ...pins } = manifest.pins;
  const command = { mode: "preview", planRef, inputRevision, manifest };
  const trusted = {
    approval: {
      kind: "jvm-provision-authority",
      version: 1,
      planRef,
      inputRevision,
      snapshotDigest: dependencySnapshotDigest,
      sourcePinsDigest: seal(canonicalJvmProvisionPins(parsed.pins)),
      upstreamMapVersion: 1,
      upstreamMapDigest: seal(canonicalJvmUpstreamMap(upstreams)),
      inventoryIds: manifest.inventory.map(({ id }) => id),
      sourceRoots: manifest.origins,
      limits: {
        maxItems: 5,
        maxBlobBytes: 15,
        maxTotalBytes: 54,
        maxSeconds: 1,
      },
    },
    upstreams,
    project: { inputRevision, pins, inputs: manifest.inputs },
    blobs: observations.map((blob) =>
      present.includes(blob.digest)
        ? blob
        : { kind: "missing", digest: blob.digest },
    ),
  };
  return { command, trusted, observations };
}

export function transferFixture(
  present: readonly string[] = [jvmDigest("1"), jvmDigest("d")],
  root = vendorPrefix,
) {
  const source = sourceFixture(present, root);
  const preview = prepareJvmSourceBlobs(source.command, source.trusted, sha256);
  if (preview.kind !== "previewed") throw new Error(preview.kind);
  const collectionDigest = seal(
    canonicalJvmProvisionRecord(preview.collection),
  );
  const fixture = publicationFixture({
    kind: "jvm-source-collection",
    destination: "/private-owner/jvm/" + collectionDigest,
    collectionDigest,
    previewDigest: preview.previewDigest,
    authorityDigest: preview.authorityDigest,
    snapshotDigest: preview.snapshotDigest,
  });
  const usage = {
    items: preview.collection.length,
    largestItemBytes: Math.max(...preview.collection.map(({ bytes }) => bytes)),
    totalBytes: preview.totalBytes,
  };
  const initial = fixture.state.facts;
  if (!initial.current || !initial.approval)
    throw new Error("Missing approval");
  fixture.state.facts = {
    ...initial,
    nowMs: 1_000,
    observedAtMs: 1_000,
    approval: {
      ...initial.approval,
      validFromMs: 1_000,
      expiresAtMs: 4_500,
      limits: {
        ...initial.approval.limits,
        maxItems: usage.items,
        maxItemBytes: usage.largestItemBytes,
        maxTotalBytes: usage.totalBytes,
        maxDurationMs: 2_500,
      },
    },
    current: { ...initial.current, usage },
  };
  const time = { nowMs: 1_000 };
  const abort = new AbortController();
  const read = vi.fn<JvmSourceTransferPort["observe"]>(() => ({
    publication: fixture.state.facts,
    sealedPreview: preview,
    sourceCommand: source.command,
    sourceFacts: source.trusted,
  }));
  const transfer = vi.fn<JvmSourceTransferPort["transfer"]>(
    async ({ digest, bytes }) => ({ kind: "verified", digest, bytes }),
  );
  type Claim = Parameters<OfflinePublicationPort["stage"]>[0];
  type Stage = (
    claim: Claim,
    inspect: () => Claim | null,
    consumeTransfer: (candidate: Claim) => boolean,
  ) => Promise<null>;
  const staging = vi.fn<Stage>(async () => null);
  const publishAtomically = vi.fn<OfflinePublicationPort["publishAtomically"]>(
    () => {
      throw new Error("Transfer study cannot publish any collection");
    },
  );

  const port = {
    observe: read,
    transfer,
    nowMs: () => time.nowMs,
    sha256,
    signal: abort.signal,
    allowedSourcePrefixes: [mavenPrefix, vendorPrefix],
  } satisfies JvmSourceTransferPort;
  const inspect = vi.fn(() => {
    const { slot } = fixture.state;
    return slot.kind === "claimed" ? structuredClone(slot.claim) : null;
  });
  const winningStage = vi.fn<Stage>((claim, inspectClaim, consumeTransfer) =>
    createJvmSourceTransferStage(port, staging)(
      claim,
      inspectClaim,
      consumeTransfer,
    ),
  );
  const publication: OfflinePublicationPort = {
    ...fixture.port,
    async stage(claim) {
      // The writer supplied this claim from the real publication decision.
      let live = true;
      let consumed = false;
      const consumeTransfer = (candidate: Claim) => {
        if (!live || consumed || candidate !== claim) return false;
        consumed = true;
        return true;
      };
      const inspectClaim = () => {
        if (!live) return null;
        const held = inspect();
        return held &&
          held.command.attemptId === claim.command.attemptId &&
          held.command.scope.destination === claim.command.scope.destination
          ? held
          : null;
      };
      try {
        if (
          fixture.state.slot.kind !== "claimed" ||
          !same(fixture.state.slot.claim, claim)
        )
          throw new Error("Missing guarded claim");
        await winningStage(claim, inspectClaim, consumeTransfer);
        return { kind: "unknown" };
      } finally {
        live = false;
      }
    },
    publishAtomically,
  };
  const publish = (command: unknown = fixture.command) =>
    publishOfflineCollection(command, fixture.lookup, publication);
  const change = (
    transform: (facts: JvmSourceTransferFacts) => JvmSourceTransferFacts | null,
  ) =>
    read.mockImplementationOnce(() => {
      const current = {
        publication: fixture.state.facts,
        sealedPreview: preview,
        sourceCommand: source.command,
        sourceFacts: source.trusted,
      };
      return transform(current);
    });
  return {
    ...fixture,
    source,
    preview,
    read,
    transfer,
    staging,
    winningStage,
    inspect,
    publish,
    publishAtomically,
    publication,
    port,
    time,
    abort,
    change,
  };
}
