import { createHash } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { same } from "../../../src/domain/coordination/identity.js";
import {
  publishOfflineCollection,
  type OfflinePublicationCommand,
  type OfflinePublicationLookup,
  type OfflinePublicationObservation,
  type OfflinePublicationPort,
  type OfflinePublicationSlot,
} from "../../../src/domain/coordination/offline-publication.js";
import {
  canonicalJvmProvisionPins,
  canonicalJvmUpstreamMap,
  prepareJvmSourceBlobs,
  type JvmUpstreamMap,
} from "../../../src/domain/delivery/jvm-provision.js";
import { canonicalJvmProvisionRecord } from "../../../src/domain/delivery/jvm-provision-authority.js";
import { canonicalJvmProvision } from "../../../src/domain/delivery/jvm-selection.js";
import type { JvmSourceTransferFacts } from "../../../src/domain/delivery/jvm-transfer.js";
import { jvmProvisionManifest } from "../../../src/domain/jvm-contracts.js";
import {
  type JvmSourcePrivateSink,
  type JvmSourceStageContext,
} from "../../../src/infrastructure/checks/jvm-source.js";
import { jvmDigest, jvmProvisionManifestFixture } from "../jvm-contracts.js";

type Claim = Parameters<OfflinePublicationPort["stage"]>[0];
type FixtureStage = (
  claim: Claim,
  inspectClaim: () => Claim | null,
  consumeTransfer: (candidate: Claim) => boolean,
  context: JvmSourceStageContext & { retainSeal(reference: never): never },
) => Promise<null>;
const central = "https://repo.maven.apache.org/maven2/";
const gradle = "https://downloads.gradle.org/distributions/";
const hash = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");
const seal = (value: string | Buffer) => `sha256:${hash(value)}`;

export type JvmSourceFixtureOptions = {
  destinationRoot?: string;
  rootDigest?: string;
  attemptId?: string;
  ownerId?: string;
  releaseRoot?: string;
  presentIds?: readonly string[];
  engineBytes?: Buffer;
  maxDurationMs?: number;
  nowMs?: () => number;
};

export function createJvmSourceFixture(options: JvmSourceFixtureOptions = {}) {
  const raw = jvmProvisionManifestFixture();
  const releaseRoot = options.releaseRoot ?? gradle;
  raw.origins = [central, releaseRoot];
  const bytesByDigest = new Map<string, Buffer>();
  const engineBytes = options.engineBytes ?? Buffer.from("shared engine bytes");
  for (const [index, item] of raw.inventory.entries()) {
    const bytes = index < 2 ? engineBytes : Buffer.from(`fixture ${item.id}`);
    item.digest = seal(bytes);
    bytesByDigest.set(item.digest, bytes);
    if (index >= 2)
      item.origin = `${releaseRoot}${item.id}/${item.version}/archive.tar`;
  }
  raw.pins.jdk.distributionDigest = raw.inventory[2]!.digest;
  raw.pins.buildTool.distributionDigest = raw.inventory[3]!.digest;
  raw.pins.fixtures[0]!.digest = raw.inventory[4]!.digest;
  const manifest = jvmProvisionManifest.parse(raw);
  raw.pins.dependencySnapshotDigest = seal(canonicalJvmProvision(manifest));
  const upstreams: JvmUpstreamMap = {
    kind: "jvm-upstream-map",
    version: 1,
    repositories: [
      { id: "central", kind: "maven", root: central },
      {
        id: "releases",
        kind: "release",
        root: releaseRoot,
        layout: { kind: "name-version-directory" },
      },
    ],
    items: manifest.inventory.map(({ origin, ...item }, index) => {
      const bytes = bytesByDigest.get(item.digest)!.length;
      return {
        ...item,
        source:
          index < 2
            ? {
                kind: "maven",
                repositoryId: "central",
                artifactPath: origin.slice(central.length),
                coordinates: {
                  group: "org.example",
                  artifact: index === 0 ? "engine" : "core",
                  version: item.version,
                  extension: "jar",
                },
                bytes,
              }
            : {
                kind: "release",
                repositoryId: "releases",
                artifactPath: origin.slice(releaseRoot.length),
                release: {
                  name: item.id,
                  version: item.version,
                  asset: "archive.tar",
                },
                bytes,
              },
      };
    }),
  };
  const { dependencySnapshotDigest, ...pins } = raw.pins;
  const planRef = jvmDigest("b");
  const inputRevision = "a".repeat(40);
  const sourceCommand = {
    mode: "preview",
    planRef,
    inputRevision,
    manifest: raw,
  };
  const present = new Set(
    (options.presentIds ?? ["gradle", "database"]).map(
      (id) => raw.inventory.find((item) => item.id === id)!.digest,
    ),
  );
  const sourceFacts = {
    approval: {
      kind: "jvm-provision-authority",
      version: 1,
      planRef,
      inputRevision,
      snapshotDigest: dependencySnapshotDigest,
      sourcePinsDigest: seal(canonicalJvmProvisionPins(manifest.pins)),
      upstreamMapVersion: 1,
      upstreamMapDigest: seal(canonicalJvmUpstreamMap(upstreams)),
      inventoryIds: raw.inventory.map(({ id }) => id),
      sourceRoots: raw.origins,
      limits: {
        maxItems: raw.inventory.length,
        maxBlobBytes: Math.max(
          ...[...bytesByDigest.values()].map(({ length }) => length),
        ),
        maxTotalBytes: [...bytesByDigest.values()].reduce(
          (sum, { length }) => sum + length,
          0,
        ),
        maxSeconds: 5,
      },
    },
    upstreams,
    project: { inputRevision, pins, inputs: raw.inputs },
    blobs: [...bytesByDigest].map(([digest, bytes]) =>
      present.has(digest)
        ? {
            kind: "present",
            digest,
            observedDigest: seal(bytes),
            bytes: bytes.length,
          }
        : { kind: "missing", digest },
    ),
  };
  const preview = prepareJvmSourceBlobs(sourceCommand, sourceFacts, hash);
  if (preview.kind !== "previewed")
    throw new Error(
      preview.kind === "rejected" ? preview.reason : preview.kind,
    );
  const collectionDigest = seal(
    canonicalJvmProvisionRecord(preview.collection),
  );
  const command: OfflinePublicationCommand = {
    version: 1,
    attemptId: options.attemptId ?? "fixture-attempt",
    approvalId: "fixture-approval",
    ownerId: options.ownerId ?? "fixture-owner",
    revision: 7,
    scope: {
      kind: "jvm-source-collection",
      destination: `${options.destinationRoot ?? "/private-owner/jvm"}/${collectionDigest}`,
      collectionDigest,
      authorityDigest: preview.authorityDigest,
      previewDigest: preview.previewDigest,
      snapshotDigest: preview.snapshotDigest,
    },
  };
  const nowMs = options.nowMs ?? Date.now;
  const validFromMs = nowMs();
  const usage = {
    items: preview.collection.length,
    totalBytes: preview.totalBytes,
    largestItemBytes: Math.max(...preview.collection.map(({ bytes }) => bytes)),
  };
  const state: {
    principalId: string;
    approval: OfflinePublicationObservation["approval"];
    custody: OfflinePublicationObservation["custody"];
    current: OfflinePublicationObservation["current"];
  } = {
    principalId: command.ownerId,
    approval: {
      ownerId: command.ownerId,
      approvalId: command.approvalId,
      revision: command.revision,
      scope: command.scope,
      validFromMs,
      expiresAtMs: validFromMs + 30_000,
      limits: {
        maxItems: usage.items,
        maxItemBytes: usage.largestItemBytes,
        maxTotalBytes: usage.totalBytes,
        maxObservationMs: 500,
        maxDurationMs: options.maxDurationMs ?? 3_000,
      },
    },
    custody: {
      kind: "vacant",
      destination: command.scope.destination,
      ownerId: command.ownerId,
      rootDigest: options.rootDigest ?? jvmDigest("4"),
    },
    current: {
      scope: command.scope,
      revision: command.revision,
      usage,
    },
  };
  const lookup: OfflinePublicationLookup = {
    observe() {
      const time = nowMs();
      return { ...state, nowMs: time, observedAtMs: time, staged: null };
    },
  };
  const observe = (
    request: OfflinePublicationCommand,
  ): JvmSourceTransferFacts | null => {
    const publication = lookup.observe(request);
    return (
      publication && {
        publication,
        sealedPreview: preview,
        sourceCommand,
        sourceFacts,
      }
    );
  };
  return {
    command,
    lookup,
    observe,
    nowMs,
    sourceFacts,
    preview,
    state,
    bytesByDigest,
  };
}

export function createJvmSourceWinner(
  fixture: ReturnType<typeof createJvmSourceFixture>,
  directory: string,
) {
  let slot: OfflinePublicationSlot = { kind: "vacant" };
  const claims: Claim[] = [];
  const port = (stage: FixtureStage): OfflinePublicationPort => ({
    reserveAndClaim(_command, decide) {
      const decision = decide(slot);
      if (decision.kind === "claimed") {
        claims.push(decision.claim);
        slot = decision;
      }
      return decision;
    },
    async stage(claim) {
      let live = true;
      let consumed = false;
      const inspect = () =>
        live && slot.kind === "claimed" && same(slot.claim, claim)
          ? structuredClone(slot.claim)
          : null;
      const consume = (candidate: Claim) => {
        if (!live || consumed || candidate !== claim || !inspect())
          return false;
        consumed = true;
        return true;
      };
      try {
        if (!inspect()) throw new Error("Missing guarded claim");
        await stage(claim, inspect, consume, {
          directory,
          retainSeal() {
            throw new Error("Fixture stage cannot retain a seal");
          },
        });
        return { kind: "unknown" };
      } finally {
        live = false;
      }
    },
    publishAtomically() {
      throw new Error("Transfer fixture cannot publish");
    },
  });
  return {
    claims,
    publish(stage: FixtureStage) {
      return publishOfflineCollection(
        fixture.command,
        fixture.lookup,
        port(stage),
      );
    },
  };
}

type SinkHooks = {
  onOpen?: () => void;
  onQuarantine?: () => void;
  beforeWrite?: (signal: AbortSignal) => Promise<void>;
  beforeConfirm?: (signal: AbortSignal) => Promise<void>;
  confirmation?: (measured: { bytes: number; digest: string }) => {
    bytes: number;
    digest: string;
  };
  retainContent?: boolean;
};
export function createJvmSourceMemorySink(hooks: SinkHooks = {}) {
  const measurements = new Map<
    string,
    { bytes: number; digest: string; content: Buffer[] }
  >();
  let quarantined = false;
  let writes = 0;
  let largestChunk = 0;
  const bindings: { claim: Claim; directory: string }[] = [];
  const openSink = (claim: Claim, directory: string): JvmSourcePrivateSink => {
    if (bindings.length) throw new Error("Private sink already bound");
    bindings.push({ claim, directory });
    hooks.onOpen?.();
    return {
      begin({ digest }) {
        if (quarantined || measurements.has(digest))
          throw new Error("Private object unavailable");
        let bytes = 0;
        const content: Buffer[] = [];
        const measured = createHash("sha256");
        const check = (signal: AbortSignal) => {
          if (quarantined) throw new Error("Private sink quarantined");
          signal.throwIfAborted();
        };
        return {
          async write(chunk, signal) {
            await hooks.beforeWrite?.(signal);
            check(signal);
            writes++;
            largestChunk = Math.max(chunk.length, largestChunk);
            measured.update(chunk);
            bytes += chunk.length;
            if (hooks.retainContent !== false) content.push(Buffer.from(chunk));
          },
          async confirm(signal) {
            await hooks.beforeConfirm?.(signal);
            check(signal);
            const evidence = {
              bytes,
              digest: `sha256:${measured.digest("hex")}`,
            };
            measurements.set(digest, { ...evidence, content });
            return hooks.confirmation?.(evidence) ?? evidence;
          },
        };
      },
      quarantine() {
        hooks.onQuarantine?.();
        quarantined = true;
      },
    };
  };
  return {
    openSink,
    bindings,
    measurements,
    get quarantined() {
      return quarantined;
    },
    get writes() {
      return writes;
    },
    get largestChunk() {
      return largestChunk;
    },
  };
}

export function responseForJvmSource(
  fixture: ReturnType<typeof createJvmSourceFixture>,
  request: IncomingMessage,
) {
  const blob = fixture.preview.missingBlobs.find(
    ({ url }) => new URL(url).pathname === request.url,
  );
  if (!blob) throw new Error("Unexpected JVM source request");
  return fixture.bytesByDigest.get(blob.digest)!;
}

export async function startJvmSourceServer(
  context: { onTestFinished: (cleanup: () => Promise<void>) => void },
  respond: (request: IncomingMessage, response: ServerResponse) => void,
) {
  const requests: {
    method: string | undefined;
    url: string | undefined;
    headers: IncomingMessage["headers"];
  }[] = [];
  const server = createServer((request, response) => {
    requests.push({
      method: request.method,
      url: request.url,
      headers: request.headers,
    });
    respond(request, response);
  });
  let connections = 0;
  let closed = 0;
  server.on("connection", (socket) => {
    connections++;
    socket.once("close", () => {
      closed++;
    });
  });
  context.onTestFinished(async () => {
    if (!server.listening) return;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
  });
  const address = "127.0.0.1" as const;
  await new Promise<void>((ready, reject) => {
    server.once("error", reject);
    server.listen(0, address, () => {
      server.off("error", reject);
      ready();
    });
  });
  const bound = server.address();
  if (!bound || typeof bound === "string" || bound.address !== address)
    throw new Error("Missing IPv4 loopback listener");
  return {
    endpoint: { address, port: bound.port },
    requests,
    get connections() {
      return connections;
    },
    get closed() {
      return closed;
    },
  };
}
