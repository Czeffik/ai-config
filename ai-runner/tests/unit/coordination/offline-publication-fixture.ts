import { createHash } from "node:crypto";
import { same } from "../../../src/domain/coordination/identity.js";
import type {
  OfflinePublicationCommand,
  OfflinePublicationLookup,
  OfflinePublicationObservation,
  OfflinePublicationPort,
  OfflinePublicationSlot,
} from "../../../src/domain/coordination/offline-publication.js";
import { runtimeInstallManifest } from "../../../src/domain/runtime-contracts.js";
import {
  canonicalRuntimeInstallManifest,
  previewRuntimeInstall,
} from "../../../src/domain/runtime-install.js";
import {
  runtimeDigest as digest,
  validRuntimeInstallManifest,
} from "../../fixtures/runtime-contracts.js";

const hash = (input: string) =>
  createHash("sha256").update(input).digest("hex");
const ownerId = "installation-owner";
const rootDigest = digest("1");
const inventoryDigest = digest("2");
const directoryIdentityDigest = digest("7");

export function runtimePreview() {
  const installRoot = "/private-owner/runtime";
  const sourceRoot = "/distribution/runtime";
  const uid = 501;
  const span = { startedAtMs: 99, observedAtMs: 100 };
  const directory = (
    path: string,
    inode: number,
    mode: string,
    ownerId = uid,
  ) => ({
    path,
    canonicalPath: path,
    identity: { device: "1", inode: String(inode) },
    ownerId,
    kind: "directory",
    mode,
  });
  const manifest = validRuntimeInstallManifest();
  manifest.assets.push(
    {
      path: "bin/codex",
      digest: manifest.nativeRuntime.cliDigest,
      mode: "0500",
    },
    { path: "role/image.tar", digest: digest("f"), mode: "0400" },
  );
  manifest.packageDigest =
    "sha256:" +
    hash(
      canonicalRuntimeInstallManifest(runtimeInstallManifest.parse(manifest)),
    );
  const assets = manifest.assets.map((asset) => ({ ...asset, sizeBytes: 10 }));
  const closure = [
    {
      path: "runtime/index.mjs",
      imports: [
        {
          kind: "local",
          specifier: "./worker.mjs",
          path: "runtime/worker.mjs",
        },
      ],
    },
    { path: "runtime/worker.mjs", imports: [] },
    { path: "bin/supervisor", imports: [] },
  ];
  const platform = {
    host: "darwin/arm64",
    role: "linux/arm64",
    nodeVersion: "26.15.1",
  };
  const nativeAssets = {
    sdk: manifest.entrypoint,
    cli: "bin/codex",
    image: "role/image.tar",
  };
  return previewRuntimeInstall(
    { version: 1, packageDigest: manifest.packageDigest, installRoot },
    {
      nowMs: 100,
      authority: {
        span,
        record: {
          version: 1,
          packageDigest: manifest.packageDigest,
          assets,
          limits: {
            maxItems: 5,
            maxItemBytes: 10,
            maxTotalBytes: 50,
            maxObservationMs: 10,
          },
          platform,
          closure,
          nativeAssets,
        },
      },
      custody: {
        ownerId: uid,
        span,
        ancestors: [
          directory("/", 1, "0755", 0),
          directory("/private-owner", 2, "0711"),
          directory(installRoot, 3, "0700"),
        ],
        protectedRoots: {
          repositories: [],
          worktrees: [],
          projections: [],
          stores: [],
          sources: [sourceRoot],
        },
      },
      destination: {
        kind: "missing",
        path: installRoot + "/" + manifest.packageDigest,
        span,
      },
      source: {
        span,
        root: directory(sourceRoot, 10, "0500"),
        directories: ["bin", "role", "runtime"].map((path, index) => ({
          ...directory(sourceRoot + "/" + path, 11 + index, "0500"),
          path,
        })),
        files: assets.map((asset, index) => ({
          ...asset,
          canonicalPath: sourceRoot + "/" + asset.path,
          ownerId: uid,
          kind: "regular",
          linkCount: 1,
          identity: { device: "1", inode: String(20 + index) },
        })),
        manifest,
        closure,
        platform,
        nativeRuntime: manifest.nativeRuntime,
        nativeAssets,
      },
    },
    hash,
  );
}

export const jvmScope = {
  kind: "jvm-source-collection",
  destination: "/private-owner/jvm/" + digest("3"),
  collectionDigest: digest("3"),
  authorityDigest: digest("4"),
  snapshotDigest: digest("5"),
  previewDigest: digest("6"),
} as const;

export function publicationFixture(
  scope: OfflinePublicationCommand["scope"] = jvmScope,
) {
  const command: OfflinePublicationCommand = {
    version: 1,
    attemptId: "attempt-a",
    ownerId,
    approvalId: "approval",
    revision: 7,
    scope,
  };
  const usage =
    scope.kind === "runtime-release"
      ? { items: 5, totalBytes: 50, largestItemBytes: 10 }
      : { items: 3, totalBytes: 90, largestItemBytes: 60 };
  const contentDigest =
    scope.kind === "runtime-release"
      ? scope.packageDigest
      : scope.collectionDigest;
  const facts: OfflinePublicationObservation = {
    principalId: ownerId,
    approval: {
      ownerId,
      approvalId: command.approvalId,
      revision: command.revision,
      scope,
      validFromMs: 100,
      expiresAtMs: 150,
      limits: {
        maxItems: usage.items,
        maxItemBytes: usage.largestItemBytes,
        maxTotalBytes: usage.totalBytes,
        maxObservationMs: 5,
        maxDurationMs: 20,
      },
    },
    nowMs: 100,
    observedAtMs: 100,
    current: { scope, revision: command.revision, usage },
    custody: {
      kind: "vacant",
      destination: scope.destination,
      ownerId,
      rootDigest,
    },
    staged: null,
  };
  const state = {
    facts,
    slot: { kind: "vacant" } as OfflinePublicationSlot,
    loss: null as
      | null
      | "before-claim"
      | "after-claim"
      | "stage"
      | "before-publish"
      | "after-publish",
    beforePublishDecision: () => {},
  };
  const effects: string[] = [];
  const lookup: OfflinePublicationLookup = {
    observe: (_request, stageId) => ({
      ...state.facts,
      staged: stageId === undefined ? null : state.facts.staged,
    }),
  };
  const port: OfflinePublicationPort = {
    reserveAndClaim(request, decide) {
      const decision = decide(state.slot);
      if (decision.kind !== "claimed") return decision;
      if (state.loss === "before-claim") {
        effects.push("fence");
        state.slot = { kind: "unresolved", command: request };
        return { kind: "unknown" };
      }
      effects.push("reserve", "claim");
      state.slot = { kind: "claimed", claim: decision.claim };
      return state.loss === "after-claim" ? { kind: "unknown" } : decision;
    },
    async stage(claim) {
      if (state.slot.kind !== "claimed" || !same(claim, state.slot.claim))
        throw new Error("Staging without the exact durable claim");
      effects.push("stage");
      if (claim.command.scope.kind === "jvm-source-collection")
        effects.push("fetch");
      if (state.loss === "stage") return { kind: "unknown" };
      const stageId = "private-staging";
      state.facts = {
        ...state.facts,
        nowMs: 105,
        observedAtMs: 105,
        staged: {
          stageId,
          attemptId: claim.command.attemptId,
          scope,
          usage,
          contentDigest,
          directoryIdentityDigest,
          inventoryDigest,
        },
      };
      return {
        kind: "staged",
        stageId,
        directoryIdentityDigest,
        inventoryDigest,
      };
    },
    publishAtomically(_claim, _stageId, decide) {
      state.beforePublishDecision();
      const decision = decide(state.slot);
      if (decision.kind !== "published") return decision;
      if (state.loss === "before-publish") return { kind: "unknown" };
      effects.push("publish");
      state.slot = { kind: "published", evidence: decision.evidence };
      state.facts = {
        ...state.facts,
        staged: null,
        custody: {
          kind: "published",
          destination: scope.destination,
          ownerId,
          rootDigest,
          attemptId: decision.evidence.claim.command.attemptId,
          scope,
          contentDigest,
          stageId: decision.evidence.stageId,
          directoryIdentityDigest: decision.evidence.directoryIdentityDigest,
          inventoryDigest: decision.evidence.inventoryDigest,
          usage,
        },
      };
      return state.loss === "after-publish" ? { kind: "unknown" } : decision;
    },
  };
  return { command, state, lookup, port, effects };
}
