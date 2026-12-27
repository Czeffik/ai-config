import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  OfflinePublicationCommand,
  OfflinePublicationObservation,
} from "../../../src/domain/coordination/offline-publication.js";
import {
  initializeOfflinePublicationLedger,
  openOfflinePublication,
  type OfflinePublicationAuthority,
  type OfflinePublicationPathIdentity,
  type OfflinePublicationReference,
  type OfflinePublicationStager,
} from "../../../src/infrastructure/sqlite/offline-publication.js";
import {
  jvmScope,
  publicationFixture,
} from "../../unit/coordination/offline-publication-fixture.js";
import { runtimeDigest as digest } from "../../fixtures/runtime-contracts.js";
import { temporaryHome } from "./fixtures.js";

export function pathIdentity(path: string): OfflinePublicationPathIdentity {
  const stat = lstatSync(path, { bigint: true });
  return {
    path,
    device: String(stat.dev),
    inode: String(stat.ino),
    birthtime: String(stat.birthtimeNs),
  };
}

export function offlinePublicationFixture(root: string) {
  const privateRoot = realpathSync(root);
  function directory(name: string) {
    const path = join(privateRoot, name);
    mkdirSync(path, { mode: 0o700 });
    return path;
  }
  const ledgerDirectory = directory("ledger");
  const publicationRoot = directory("collections");
  const sealed = directory("sealed");
  const installation = {
    ledgerId: "owner-private-ledger",
    ownerId: "installation-owner",
    ownerUid: process.getuid!(),
    ledgerDirectory: pathIdentity(ledgerDirectory),
    publicationRoot: pathIdentity(publicationRoot),
    stagingRoot: pathIdentity(sealed),
  };
  const pin = initializeOfflinePublicationLedger(installation);
  const local = {
    calls: [] as string[],
    reference: null as OfflinePublicationReference | null,
    stage: (_command: OfflinePublicationCommand) =>
      true as boolean | Promise<boolean>,
    afterSeal: () => {},
    beforeObservation: () => {},
    changeFacts: (facts: OfflinePublicationObservation) => facts,
    verifyReference: (reference: OfflinePublicationReference) =>
      reference as OfflinePublicationReference | null,
  };
  const authority: OfflinePublicationAuthority = {
    readPin: () => pin,
    locate(destination) {
      return {
        canonicalPath: destination,
        parent: pathIdentity(dirname(destination)),
      };
    },
    observe(command, collection) {
      local.beforeObservation();
      const f = publicationFixture(command.scope);
      const facts = local.changeFacts({
        ...f.state.facts,
        ...(collection ? { nowMs: 105, observedAtMs: 105 } : {}),
      });
      const reference = collection
        ? local.verifyReference(collection.reference)
        : null;
      if (
        !reference ||
        !collection ||
        !facts.current ||
        facts.custody.kind !== "vacant"
      )
        return { facts, verifiedReference: reference };
      const verified = {
        stageId: reference.stageId,
        directoryIdentityDigest: reference.directoryIdentityDigest,
        inventoryDigest: reference.inventoryDigest,
        attemptId: command.attemptId,
        scope: command.scope,
        usage: facts.current.usage,
        contentDigest: approvedDigest(command.scope),
      };
      return {
        verifiedReference: reference,
        facts:
          collection.kind === "published"
            ? {
                ...facts,
                custody: { ...facts.custody, ...verified, kind: "published" },
              }
            : { ...facts, staged: verified },
      };
    },
  };
  const stage: OfflinePublicationStager = async (
    claim,
    _inspectClaim,
    _consumeTransfer,
    staging,
  ) => {
    local.calls.push(claim.command.attemptId);
    if (!(await local.stage(claim.command))) return null;
    const digestLeaf = approvedDigest(claim.command.scope);
    mkdirSync(staging.directory, { mode: 0o700 });
    const path = join(staging.directory, digestLeaf);
    mkdirSync(path, { mode: 0o500 });
    local.reference = {
      stageId: "sealed-" + claim.command.attemptId,
      directoryIdentityDigest: digest("d"),
      inventoryDigest: digest("e"),
      location: pathIdentity(path),
    };
    if (!staging.retainSeal(local.reference)) return null;
    local.afterSeal();
    return local.reference;
  };
  const command = publicationFixture({
    ...jvmScope,
    destination: join(publicationRoot, jvmScope.collectionDigest),
  }).command;
  return {
    pin,
    installation,
    local,
    command,
    authority,
    stage,
    open: () => openOfflinePublication(authority, stage),
    inspect: () => new DatabaseSync(pin.file.path, { timeout: 0 }),
  };
}

function approvedDigest(scope: OfflinePublicationCommand["scope"]) {
  return scope.kind === "runtime-release"
    ? scope.packageDigest
    : scope.collectionDigest;
}

export function disposablePublication() {
  const home = temporaryHome();
  try {
    return { ...home, ...offlinePublicationFixture(home.root) };
  } catch (error) {
    home[Symbol.dispose]();
    throw error;
  }
}
