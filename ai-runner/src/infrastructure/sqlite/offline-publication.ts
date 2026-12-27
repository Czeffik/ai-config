import { randomUUID } from "node:crypto";
import {
  closeSync,
  lstatSync,
  openSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { same, snapshot } from "../../domain/coordination/identity.js";
import {
  publishOfflineCollection,
  type OfflinePublicationCommand,
  type OfflinePublicationObservation,
  type OfflinePublicationOutcome,
  type OfflinePublicationPort,
  type OfflinePublicationSlot,
} from "../../domain/coordination/offline-publication.js";
import {
  checkLocalFilesystem,
  checkOwnership,
  guardSidecars,
} from "./storage.js";

type Claimed = Extract<OfflinePublicationSlot, { kind: "claimed" }>;
type Claim = Claimed["claim"];
type Evidence = Extract<
  OfflinePublicationSlot,
  { kind: "published" }
>["evidence"];

export type OfflinePublicationPathIdentity = Readonly<{
  path: string;
  device: string;
  inode: string;
  birthtime: string;
}>;

/** The trusted installation selector provisions one ledger for this root and
 * retains its original file pin. Commands cannot select these roots or the ledger. */
export type OfflinePublicationInstallation = Readonly<{
  ledgerId: string;
  ownerId: string;
  ownerUid: number;
  ledgerDirectory: OfflinePublicationPathIdentity;
  publicationRoot: OfflinePublicationPathIdentity;
  stagingRoot: OfflinePublicationPathIdentity;
}>;

export type OfflinePublicationLedgerPin = Readonly<{
  installation: OfflinePublicationInstallation;
  file: OfflinePublicationPathIdentity;
}>;

export type OfflinePublicationReference = Readonly<{
  stageId: string;
  directoryIdentityDigest: string;
  inventoryDigest: string;
  location: OfflinePublicationPathIdentity;
}>;

type Collection = Readonly<{
  kind: "staged" | "published";
  directory: string;
  reference: OfflinePublicationReference;
}>;

export interface OfflinePublicationAuthority {
  /** Read the sole configured installation ledger. This selector is trusted
   * composition and is independent of every publication command. */
  readPin(): OfflinePublicationLedgerPin | null;
  /** Verify the exact canonical destination and physical parent independently
   * of the command, including volume, ownership, and custody. */
  locate(destination: string): Readonly<{
    canonicalPath: string;
    parent: OfflinePublicationPathIdentity;
  }> | null;
  /** Read live trusted facts under the guard, revalidating the exact sealed
   * reference if supplied. Any inventory hashing and staging happen outside
   * this callback. verifiedReference attests current immutable custody of
   * the complete inventory and stable namespace, including the content seal. */
  observe(
    command: OfflinePublicationCommand,
    collection: Collection | null,
  ): Readonly<{
    facts: OfflinePublicationObservation;
    verifiedReference: OfflinePublicationReference | null;
  }> | null;
}

export type OfflinePublicationStaging = Readonly<{
  /** The original private allocation, reserved by the ledger before staging. */
  directory: string;
  /** Record the complete, durably sealed digest leaf before returning its reference. */
  retainSeal: (reference: OfflinePublicationReference) => boolean;
}>;

/** Stage once under the original claim. The stager owns approved access,
 * limits, full inventory verification, and durable immutable finalization.
 * All three capabilities expire when this call settles. */
export type OfflinePublicationStager = (
  claim: Claim,
  inspectClaim: () => Claim | null,
  consumeTransfer: (candidate: Claim) => boolean,
  staging: OfflinePublicationStaging,
) => Promise<OfflinePublicationReference | null>;

const applicationId = 0x41494f50;
const schemaVersion = 1;
const fileName = "offline-publication.sqlite";
const allocationName = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

const installationSchema = `CREATE TABLE installation (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  binding TEXT NOT NULL CHECK (json_type(binding) IS 'object')
) STRICT`;

const publicationsSchema = `CREATE TABLE publications (
  attempt_id TEXT PRIMARY KEY,
  destination TEXT NOT NULL UNIQUE,
  parent_device TEXT NOT NULL,
  parent_inode TEXT NOT NULL,
  parent_birthtime TEXT NOT NULL,
  leaf TEXT NOT NULL,
  allocation TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL,
  command TEXT NOT NULL CHECK (
    json_type(command) IS 'object' AND
    json_extract(command, '$.attemptId') IS attempt_id AND
    json_extract(command, '$.scope.destination') IS destination
  ),
  claim TEXT CHECK (
    claim IS NULL OR (
      json_type(claim) IS 'object' AND json_extract(claim, '$.command') IS command
    )
  ),
  seal TEXT CHECK (
    seal IS NULL OR (
      json_type(seal) IS 'object' AND
      json_type(seal, '$.stageId') IS 'text' AND
      json_type(seal, '$.directoryIdentityDigest') IS 'text' AND
      json_type(seal, '$.inventoryDigest') IS 'text' AND
      json_type(seal, '$.location') IS 'object'
    )
  ),
  completion TEXT CHECK (
    completion IS NULL OR (
      json_type(completion) IS 'object' AND
      json_extract(completion, '$.evidence.claim') IS claim AND
      json_extract(completion, '$.reference') IS seal AND
      json_extract(completion, '$.evidence.stageId') IS json_extract(completion, '$.reference.stageId') AND
      json_extract(completion, '$.evidence.directoryIdentityDigest') IS json_extract(completion, '$.reference.directoryIdentityDigest') AND
      json_extract(completion, '$.evidence.inventoryDigest') IS json_extract(completion, '$.reference.inventoryDigest')
    )
  ),
  CHECK (
    (state = 'unresolved' AND claim IS NULL AND seal IS NULL AND completion IS NULL) OR
    (state = 'claimed' AND claim IS NOT NULL AND completion IS NULL) OR
    (state = 'published' AND claim IS NOT NULL AND seal IS NOT NULL AND completion IS NOT NULL)
  ),
  UNIQUE (parent_device, parent_inode, leaf)
) STRICT, WITHOUT ROWID`;

function pathIdentity(path: string): OfflinePublicationPathIdentity {
  const stat = lstatSync(path, { bigint: true });
  return {
    path,
    device: String(stat.dev),
    inode: String(stat.ino),
    birthtime: String(stat.birthtimeNs),
  };
}

function inside(path: string, root: string) {
  return path.startsWith(root + sep);
}

function canonicalDirectory(path: string) {
  if (
    !path.startsWith(sep) ||
    path === sep ||
    path !== resolve(path) ||
    path !== path.normalize("NFC") ||
    realpathSync.native(path) !== path
  )
    throw new Error("Offline publication requires a canonical directory");
  for (let entry = path; entry !== sep; entry = dirname(entry)) {
    const stat = lstatSync(entry);
    if (
      !stat.isDirectory() ||
      (stat.uid !== 0 && stat.uid !== process.getuid?.()) ||
      ((stat.mode & 0o022) !== 0 && !(stat.uid === 0 && stat.mode & 0o1000)) ||
      !readdirSync(dirname(entry)).includes(basename(entry)) ||
      lstatSync(join(entry, ".git"), { throwIfNoEntry: false })
    )
      throw new Error("Unsafe offline publication directory");
  }
  return pathIdentity(path);
}

function validateInstallation(installation: OfflinePublicationInstallation) {
  const {
    ledgerDirectory,
    publicationRoot,
    stagingRoot,
    ledgerId,
    ownerId,
    ownerUid,
  } = installation;
  if (
    !ledgerId ||
    !ownerId ||
    ownerUid !== process.getuid?.() ||
    !Number.isSafeInteger(ownerUid)
  )
    throw new Error("The offline publication installation changed");
  const roots = [ledgerDirectory, publicationRoot, stagingRoot];
  for (const [index, root] of roots.entries()) {
    if (
      roots.some(
        (other, otherIndex) =>
          otherIndex !== index &&
          (other.path === root.path || inside(root.path, other.path)),
      ) ||
      !same(canonicalDirectory(root.path), root)
    )
      throw new Error("The offline publication installation changed");
    checkOwnership(root.path, true);
  }
}

function validateLedgerFile(pin: OfflinePublicationLedgerPin) {
  validateInstallation(pin.installation);
  const { path } = pin.file;
  if (
    path !== join(pin.installation.ledgerDirectory.path, fileName) ||
    !same(pathIdentity(path), pin.file) ||
    !readdirSync(dirname(path)).includes(fileName)
  )
    throw new Error("The offline publication ledger file changed");
  checkOwnership(path, false);
  guardSidecars(path);
}

function connect(path: string, readOnly: boolean) {
  const db = new DatabaseSync(path, {
    defensive: true,
    readOnly,
    timeout: 250,
  });
  try {
    db.exec("PRAGMA trusted_schema = OFF");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function immediate<T>(db: DatabaseSync, run: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) {
      try {
        db.exec("ROLLBACK");
      } catch (rollback) {
        throw new AggregateError(
          [error, rollback],
          "Offline publication rollback is uncertain",
        );
      }
    }
    throw error;
  }
}

/** Explicit, one-time trusted setup. Reopening never creates or replaces a ledger. */
export function initializeOfflinePublicationLedger(
  selected: OfflinePublicationInstallation,
): OfflinePublicationLedgerPin {
  const installation = snapshot(selected);
  validateInstallation(installation);
  checkLocalFilesystem(installation.ledgerDirectory.path);
  checkLocalFilesystem(installation.stagingRoot.path);
  const path = join(installation.ledgerDirectory.path, fileName);
  guardSidecars(path);
  closeSync(openSync(path, "wx", 0o600));
  const pin = snapshot({ installation, file: pathIdentity(path) });
  validateLedgerFile(pin);
  using db = connect(path, false);
  db.exec("PRAGMA synchronous = FULL");
  immediate(db, () => {
    db.exec(installationSchema);
    db.exec(publicationsSchema);
    db.exec(
      `PRAGMA application_id = ${applicationId}; PRAGMA user_version = ${schemaVersion}`,
    );
    db.prepare("INSERT INTO installation VALUES (1, ?)").run(
      JSON.stringify(pin),
    );
    validateLedgerFile(pin);
  });
  return pin;
}

function verifyLedger(db: DatabaseSync, pin: OfflinePublicationLedgerPin) {
  const schema = db
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name",
    )
    .all();
  if (
    db.prepare("PRAGMA application_id").get()?.application_id !==
      applicationId ||
    db.prepare("PRAGMA user_version").get()?.user_version !== schemaVersion ||
    !same(
      schema.map((row) => row.sql),
      [installationSchema, publicationsSchema],
    ) ||
    !same(
      JSON.parse(
        String(
          db
            .prepare("SELECT binding FROM installation WHERE singleton = 1")
            .get()?.binding,
        ),
      ),
      pin,
    )
  )
    throw new Error(
      "Unrecognized offline publication ledger identity or schema",
    );
}

function openLedger(pin: OfflinePublicationLedgerPin) {
  validateLedgerFile(pin);
  const { path } = pin.file;
  checkLocalFilesystem(dirname(path));
  checkLocalFilesystem(path);
  checkLocalFilesystem(pin.installation.stagingRoot.path);
  {
    using probe = connect(path, true);
    validateLedgerFile(pin);
    verifyLedger(probe, pin);
  }
  const db = connect(path, false);
  try {
    validateLedgerFile(pin);
    verifyLedger(db, pin);
    if (db.prepare("PRAGMA journal_mode = WAL").get()?.journal_mode !== "wal")
      throw new Error("Offline publication requires SQLite WAL mode");
    db.exec("PRAGMA synchronous = FULL");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

type Destination = Readonly<{
  path: string;
  parent: OfflinePublicationPathIdentity;
  leaf: string;
}>;

function verifiedDestination(
  pin: OfflinePublicationLedgerPin,
  authority: OfflinePublicationAuthority,
  command: OfflinePublicationCommand,
): Destination | null {
  const path = command.scope.destination;
  const root = pin.installation.publicationRoot.path;
  if (command.ownerId !== pin.installation.ownerId || !inside(path, root))
    return null;
  try {
    const parent = canonicalDirectory(dirname(path));
    const leaf = basename(path);
    const alias = readdirSync(parent.path).some(
      (entry) => entry !== leaf && entry.toLowerCase() === leaf,
    );
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (alias || (entry && !entry.isDirectory())) return null;
    const observed = authority.locate(path);
    if (observed?.canonicalPath !== path || !same(observed.parent, parent))
      return null;
    return { path, parent, leaf };
  } catch {
    return null;
  }
}

function collectionDigest({ scope }: OfflinePublicationCommand) {
  return scope.kind === "runtime-release"
    ? scope.packageDigest
    : scope.collectionDigest;
}

function verifiedLocation(
  command: OfflinePublicationCommand,
  { directory, reference }: Collection,
) {
  try {
    const { path } = reference.location;
    if (path !== join(directory, collectionDigest(command))) return false;
    checkOwnership(directory, true);
    const entry = lstatSync(path);
    return (
      same(canonicalDirectory(path), reference.location) &&
      (entry.mode & 0o777) === 0o500 &&
      entry.uid === process.getuid?.()
    );
  } catch {
    return false;
  }
}

type Row = {
  attempt_id: string;
  destination: string;
  parent_device: string;
  parent_inode: string;
  parent_birthtime: string;
  leaf: string;
  allocation: string;
  state: "unresolved" | "claimed" | "published";
  command: string;
  claim: string | null;
  seal: string | null;
  completion: string | null;
};
type Completion = Readonly<{
  evidence: Evidence;
  reference: OfflinePublicationReference;
}>;

function queries(db: DatabaseSync) {
  return {
    attempt: db.prepare("SELECT * FROM publications WHERE attempt_id = ?"),
    path: db.prepare("SELECT * FROM publications WHERE destination = ?"),
    physical: db.prepare(
      "SELECT * FROM publications WHERE parent_device = ? AND parent_inode = ? AND leaf = ?",
    ),
    fence: db.prepare(`INSERT INTO publications
      (attempt_id, destination, parent_device, parent_inode, parent_birthtime, leaf, allocation, command, state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'unresolved')`),
    claim: db.prepare(
      "UPDATE publications SET state = 'claimed', claim = ? WHERE attempt_id = ? AND state = 'unresolved'",
    ),
    retainSeal: db.prepare(
      "UPDATE publications SET seal = ? WHERE attempt_id = ? AND state = 'claimed' AND seal IS NULL",
    ),
    publish: db.prepare(
      "UPDATE publications SET state = 'published', completion = ? WHERE attempt_id = ? AND state = 'claimed' AND seal IS NOT NULL",
    ),
  };
}
type Queries = ReturnType<typeof queries>;

function readSlot(
  sql: Queries,
  command: OfflinePublicationCommand,
  { path, parent, leaf }: Destination,
  stagingRoot: string,
): Readonly<{
  slot: OfflinePublicationSlot;
  directory: string | null;
  collection: Collection | null;
}> | null {
  const attempt = sql.attempt.get(command.attemptId) as Row | undefined;
  const destination = sql.path.get(path) as Row | undefined;
  const physical = sql.physical.get(parent.device, parent.inode, leaf) as
    Row | undefined;
  if (!attempt && !destination && !physical)
    return { slot: { kind: "vacant" }, directory: null, collection: null };
  if (
    !attempt ||
    destination?.attempt_id !== command.attemptId ||
    physical?.attempt_id !== command.attemptId ||
    attempt.parent_birthtime !== parent.birthtime ||
    dirname(attempt.allocation) !== stagingRoot ||
    !allocationName.test(basename(attempt.allocation)) ||
    !same(JSON.parse(attempt.command), command)
  )
    return null;
  const directory = attempt.allocation;
  if (
    attempt.state === "unresolved" &&
    attempt.claim === null &&
    attempt.seal === null &&
    attempt.completion === null
  )
    return {
      slot: { kind: "unresolved", command },
      directory,
      collection: null,
    };
  if (!attempt.claim) return null;
  const claim: Claim = snapshot(JSON.parse(attempt.claim));
  if (!same(claim.command, command)) return null;
  const reference: OfflinePublicationReference | null = attempt.seal
    ? snapshot(JSON.parse(attempt.seal))
    : null;
  if (
    reference &&
    reference.location.path !== join(directory, collectionDigest(command))
  )
    return null;
  if (attempt.state === "claimed" && attempt.completion === null)
    return {
      slot: { kind: "claimed", claim },
      directory,
      collection: reference && { kind: "staged", directory, reference },
    };
  if (attempt.state !== "published" || !attempt.completion || !reference)
    return null;
  const completion: Completion = snapshot(JSON.parse(attempt.completion));
  if (
    !same(completion.evidence.claim, claim) ||
    !same(completion.reference, reference) ||
    !referenceMatches(completion.evidence, reference)
  )
    return null;
  return {
    slot: { kind: "published", evidence: completion.evidence },
    directory,
    collection: { kind: "published", directory, reference },
  };
}

function referenceMatches(
  evidence: Omit<OfflinePublicationReference, "location">,
  reference: OfflinePublicationReference,
) {
  return (
    !!reference &&
    evidence.stageId === reference.stageId &&
    evidence.directoryIdentityDigest === reference.directoryIdentityDigest &&
    evidence.inventoryDigest === reference.inventoryDigest
  );
}

function observe(
  authority: OfflinePublicationAuthority,
  command: OfflinePublicationCommand,
  collection: Collection | null,
) {
  const observation = authority.observe(command, collection);
  if (!observation) return null;
  const { facts, verifiedReference } = observation;
  if (
    !collection ||
    (same(verifiedReference, collection.reference) &&
      verifiedLocation(command, collection))
  )
    return facts;
  return collection.kind === "published"
    ? { ...facts, custody: { kind: "unknown" as const } }
    : { ...facts, staged: null };
}

function independentlyVerifiesSeal(
  authority: OfflinePublicationAuthority,
  claim: Claim,
  collection: Collection,
) {
  const { command } = claim;
  const facts = observe(authority, command, collection);
  const staged = facts?.staged;
  const custody = facts?.custody;
  return (
    !!staged &&
    custody?.kind === "vacant" &&
    custody.destination === command.scope.destination &&
    custody.ownerId === command.ownerId &&
    custody.rootDigest === claim.rootDigest &&
    referenceMatches(staged, collection.reference) &&
    staged.attemptId === command.attemptId &&
    same(staged.scope, command.scope) &&
    same(staged.usage, claim.usage) &&
    staged.contentDigest === collectionDigest(command)
  );
}

const unknown = Object.freeze({ kind: "unknown" } as const);
const conflict = Object.freeze({
  kind: "rejected",
  reason: "conflicting-attempt",
} as const);
const unverified = Object.freeze({
  kind: "rejected",
  reason: "unverified-destination",
} as const);

/** Open only the existing trusted ledger for an authorized publication flow. */
export function openOfflinePublication(
  authority: OfflinePublicationAuthority,
  stageCollection: OfflinePublicationStager,
) {
  const selected = authority.readPin();
  if (!selected) throw new Error("No trusted offline publication ledger");
  const pin = snapshot(selected);
  const db = openLedger(pin);
  const sql = queries(db);
  const stagingRoot = pin.installation.stagingRoot.path;

  function validateSelection() {
    if (!same(authority.readPin(), pin))
      throw new Error("The selected offline publication ledger changed");
    validateLedgerFile(pin);
  }

  function guard<T>(run: () => T) {
    validateSelection();
    return immediate(db, () => {
      validateSelection();
      const result = run();
      validateSelection();
      return result;
    });
  }

  function readClaim(claim: Claim, directory: string) {
    const { command } = claim;
    const destination = verifiedDestination(pin, authority, command);
    if (!destination) return null;
    const retained = readSlot(sql, command, destination, stagingRoot);
    return retained?.slot.kind === "claimed" &&
      retained.directory === directory &&
      same(retained.slot.claim, claim)
      ? { ...retained, slot: retained.slot, destination }
      : null;
  }

  function fenceIsRetained(
    command: OfflinePublicationCommand,
    {
      destination,
      directory,
    }: Readonly<{ destination: Destination; directory: string }>,
  ) {
    if (db.isTransaction) return false;
    try {
      return guard(() => {
        const retained = readSlot(sql, command, destination, stagingRoot);
        return (
          retained?.slot.kind === "unresolved" &&
          retained.directory === directory
        );
      });
    } catch {
      return false;
    }
  }

  return {
    [Symbol.dispose]: () => db.close(),
    publish(raw: unknown): Promise<OfflinePublicationOutcome> {
      // These capabilities belong to this invocation and never come from disk.
      let liveStage: Readonly<{ claim: Claim; directory: string }> | null =
        null;
      let sealedStage: Collection | null = null;
      let observing: Collection | null = null;
      const port: OfflinePublicationPort = {
        reserveAndClaim(command, decide) {
          let fenced: Readonly<{
            destination: Destination;
            directory: string;
          }> | null = null;
          const fence = () => {
            const destination = verifiedDestination(pin, authority, command);
            if (!destination) return unverified;
            const retained = readSlot(sql, command, destination, stagingRoot);
            if (!retained) return conflict;
            observing = retained.collection;
            const decision = decide(retained.slot);
            observing = null;
            if (
              (decision.kind === "claimed" || decision.kind === "published") &&
              !same(verifiedDestination(pin, authority, command), destination)
            )
              return unverified;
            if (decision.kind !== "claimed") return decision;
            if (retained.slot.kind !== "vacant") return conflict;
            const directory = join(stagingRoot, randomUUID());
            if (lstatSync(directory, { throwIfNoEntry: false }))
              return conflict;
            sql.fence.run(
              command.attemptId,
              destination.path,
              destination.parent.device,
              destination.parent.inode,
              destination.parent.birthtime,
              destination.leaf,
              directory,
              JSON.stringify(command),
            );
            fenced = { destination, directory };
            return {
              kind: "fenced" as const,
              destination,
              directory,
              intent: decision.claim,
            };
          };
          let admission: ReturnType<typeof fence>;
          try {
            admission = guard(fence);
          } catch (error) {
            if (fenced && fenceIsRetained(command, fenced)) return unknown;
            throw new Error("No confirmed offline publication fence", {
              cause: error,
            });
          }
          if (admission.kind !== "fenced") return admission;

          const { destination, directory, intent } = admission;
          try {
            const checked = guard(() => {
              if (
                !same(verifiedDestination(pin, authority, command), destination)
              )
                return unverified;
              const retained = readSlot(sql, command, destination, stagingRoot);
              if (
                retained?.slot.kind !== "unresolved" ||
                retained.directory !== directory ||
                lstatSync(directory, { throwIfNoEntry: false })
              )
                return conflict;
              // Re-evaluate the exact prospective claim with fresh trusted facts.
              // Only this live invocation can treat its own retained fence as eligible.
              const decision = decide({ kind: "vacant" });
              if (decision.kind !== "claimed") return decision;
              if (
                !same(
                  { ...decision.claim, claimedAtMs: intent.claimedAtMs },
                  intent,
                )
              )
                return Object.freeze({
                  kind: "rejected",
                  reason: "scope-mismatch",
                } as const);
              if (
                !same(verifiedDestination(pin, authority, command), destination)
              )
                return unverified;
              if (
                sql.claim.run(JSON.stringify(decision.claim), command.attemptId)
                  .changes !== 1
              )
                return conflict;
              return decision;
            });
            if (checked.kind === "claimed")
              liveStage = { claim: checked.claim, directory };
            return checked;
          } catch {
            return unknown;
          }
        },
        async stage(claim) {
          if (claim !== liveStage?.claim) return unknown;
          const { directory } = liveStage;
          liveStage = null;
          let active = true;
          let transferAttempted = false;
          let retentionAttempted = false;
          const stage: { retained: Collection | null } = { retained: null };
          const inspectClaim = () => {
            if (!active) return null;
            try {
              return guard(
                () => readClaim(claim, directory)?.slot.claim ?? null,
              );
            } catch {
              return null;
            }
          };
          const consumeTransfer = (candidate: Claim) => {
            if (
              !active ||
              transferAttempted ||
              retentionAttempted ||
              candidate !== claim ||
              claim.command.scope.kind !== "jvm-source-collection"
            )
              return false;
            // Spend the live grant before inspection so a reentrant caller cannot use it.
            transferAttempted = true;
            return inspectClaim() !== null;
          };
          const retainSeal = (candidate: OfflinePublicationReference) => {
            if (!active || retentionAttempted) return false;
            retentionAttempted = true;
            try {
              const collection = snapshot({
                kind: "staged" as const,
                directory,
                reference: candidate,
              });
              const { command } = claim;
              const retained = guard(() => {
                const current = readClaim(claim, directory);
                if (
                  !current ||
                  current.collection ||
                  !independentlyVerifiesSeal(authority, claim, collection) ||
                  !same(
                    verifiedDestination(pin, authority, command),
                    current.destination,
                  ) ||
                  !verifiedLocation(command, collection)
                )
                  return false;
                return (
                  sql.retainSeal.run(
                    JSON.stringify(collection.reference),
                    command.attemptId,
                  ).changes === 1
                );
              });
              if (retained) stage.retained = collection;
              return retained;
            } catch {
              return false;
            }
          };
          try {
            const result = await stageCollection(
              claim,
              inspectClaim,
              consumeTransfer,
              Object.freeze({ directory, retainSeal }),
            );
            if (!stage.retained || !same(result, stage.retained.reference))
              return unknown;
            sealedStage = stage.retained;
            const { stageId, directoryIdentityDigest, inventoryDigest } =
              sealedStage.reference;
            return {
              kind: "staged",
              stageId,
              directoryIdentityDigest,
              inventoryDigest,
            };
          } catch {
            return unknown;
          } finally {
            active = false;
          }
        },
        publishAtomically(claim, stageId, decide) {
          const staged = sealedStage;
          sealedStage = null;
          if (!staged || staged.reference.stageId !== stageId) return unknown;
          const { command } = claim;
          try {
            return guard(() => {
              const retained = readClaim(claim, staged.directory);
              if (!retained || !same(retained.collection, staged))
                return unknown;
              observing = retained.collection;
              const decision = decide(retained.slot);
              observing = null;
              if (decision.kind !== "published") return decision;
              if (
                !same(
                  verifiedDestination(pin, authority, command),
                  retained.destination,
                ) ||
                !referenceMatches(decision.evidence, staged.reference) ||
                !verifiedLocation(command, staged)
              )
                return unknown;
              const completion: Completion = {
                evidence: decision.evidence,
                reference: staged.reference,
              };
              if (
                sql.publish.run(JSON.stringify(completion), command.attemptId)
                  .changes !== 1
              )
                return unknown;
              return decision;
            });
          } catch {
            return unknown;
          }
        },
      };
      return publishOfflineCollection(
        raw,
        { observe: (command) => observe(authority, command, observing) },
        port,
      );
    },
  };
}
