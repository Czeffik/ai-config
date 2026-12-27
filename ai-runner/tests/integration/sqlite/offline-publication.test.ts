import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  renameSync,
  symlinkSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import {
  initializeOfflinePublicationLedger,
  openOfflinePublication,
} from "../../../src/infrastructure/sqlite/offline-publication.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import {
  disposablePublication,
  pathIdentity,
} from "./offline-publication-fixture.js";

function gate<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}

it("publishes one entire sealed collection and verifies the exact replay after reopen", async () => {
  // given: private file-backed storage and independently observed approval
  using f = disposablePublication();
  let original;
  {
    using writer = f.open();
    // when: the first invocation stages and publishes the approved collection
    original = await writer.publish(f.command);
    expect(original).toMatchObject({
      kind: "published",
      evidence: { stageId: "sealed-attempt-a" },
    });
  }

  // then: reopening returns the original evidence with no stage or write
  using replay = f.open();
  using reader = f.inspect();
  const version = reader.prepare("PRAGMA data_version").get();
  expect(await replay.publish(f.command)).toEqual(original);
  expect(reader.prepare("PRAGMA data_version").get()).toEqual(version);
  expect(f.local.calls).toEqual(["attempt-a"]);
  expect(
    reader
      .prepare(
        "SELECT count(*) AS count FROM publications WHERE state = 'published'",
      )
      .get(),
  ).toMatchObject({ count: 1 });
  f.local.verifyReference = (reference) => ({
    ...reference,
    inventoryDigest: "sha256:" + "f".repeat(64),
  });
  expect(await replay.publish(f.command)).toMatchObject({
    kind: "held",
    reason: "unverified-publication",
  });
  const reference = f.local.reference!;
  f.local.verifyReference = (value) => value;
  renameSync(reference.location.path, reference.location.path + ".previous");
  mkdirSync(reference.location.path, { mode: 0o500 });
  expect(await replay.publish(f.command)).toMatchObject({
    kind: "held",
    reason: "unverified-publication",
  });
  expect(f.local.calls).toEqual(["attempt-a"]);
});

it("fences both keys before staging and exposes no reference to competing connections until completion", async () => {
  // given: independent writers and a stager blocked on an explicit barrier
  using f = disposablePublication();
  using first = f.open();
  using second = f.open();
  using reader = f.inspect();
  const started = gate<void>();
  const finish = gate<boolean>();
  f.local.stage = () => {
    started.resolve();
    return finish.promise;
  };

  // when: observation occurs under an immediate writer transaction
  let guardedReads = 0;
  f.local.beforeObservation = () => {
    guardedReads++;
    expect(() => reader.exec("BEGIN IMMEDIATE")).toThrow(/locked/);
  };

  // and: the first writer stages and the second submits competing requests
  const winner = first.publish(f.command);
  void winner.catch(started.reject);
  await started.promise;
  const read = reader.prepare("SELECT state, completion FROM publications");
  try {
    expect(read.get()).toMatchObject({ state: "claimed", completion: null });
    expect(() =>
      reader.exec("UPDATE publications SET state = 'published'"),
    ).toThrow(/constraint/i);
    expect(guardedReads).toBe(2);
    expect(await second.publish(f.command)).toMatchObject({
      kind: "held",
      reason: "claim-already-held",
    });
    expect(
      await second.publish({ ...f.command, attemptId: "competitor" }),
    ).toMatchObject({ kind: "rejected", reason: "conflicting-attempt" });
    expect(f.local.calls).toEqual(["attempt-a"]);
  } finally {
    finish.resolve(true);
    await winner;
  }

  // then: the single completed row contains a reference to the complete staged identity
  expect(await winner).toMatchObject({ kind: "published" });
  const completed = read.get();
  expect(completed?.state).toBe("published");
  expect(JSON.parse(String(completed?.completion))).toMatchObject({
    reference: f.local.reference,
  });
});

it.each([
  {
    loss: "after fence",
    commit: 1,
    occursAfter: true,
    state: "unresolved",
    launches: 0,
    replay: "held",
  },
  {
    loss: "before claim",
    commit: 2,
    occursAfter: false,
    state: "unresolved",
    launches: 0,
    replay: "held",
  },
  {
    loss: "after claim",
    commit: 2,
    occursAfter: true,
    state: "claimed",
    launches: 0,
    replay: "held",
  },
  {
    loss: "before retaining the seal",
    commit: 3,
    occursAfter: false,
    state: "claimed",
    launches: 1,
    replay: "held",
  },
  {
    loss: "after retaining the seal",
    commit: 3,
    occursAfter: true,
    state: "claimed",
    launches: 1,
    replay: "held",
  },
  {
    loss: "before publication",
    commit: 4,
    occursAfter: false,
    state: "claimed",
    launches: 1,
    replay: "held",
  },
  {
    loss: "after publication",
    commit: 4,
    occursAfter: true,
    state: "published",
    launches: 1,
    replay: "published",
  },
])(
  "retains the original slot with a lost result $loss",
  async ({ commit, occursAfter, state, launches, replay }) => {
    // given: a real SQLite connection with an interrupted acknowledgement at one commit boundary
    using f = disposablePublication();
    const original = DatabaseSync.prototype.exec;
    {
      using writer = f.open();
      let seen = 0;
      const fault = vi
        .spyOn(DatabaseSync.prototype, "exec")
        .mockImplementation(function (this: DatabaseSync, sql: string) {
          if (sql === "COMMIT" && ++seen === commit) {
            if (occursAfter) original.call(this, sql);
            throw new Error("lost SQLite commit acknowledgement");
          }
          return original.call(this, sql);
        });
      try {
        // when: execution loses the selected commit acknowledgement
        const result = writer.publish(f.command);
        await expect(result).resolves.toMatchObject({
          kind: "held",
          reason:
            commit < 3
              ? "unknown-claim"
              : commit === 3
                ? "unknown-staging"
                : "unknown-publication",
        });
      } finally {
        fault.mockRestore();
      }
    }

    // then: reopening keeps both keys held and authorizes no duplicate staging
    using reopened = f.open();
    using reader = f.inspect();
    const read = reader.prepare(
      "SELECT state, allocation, seal, completion FROM publications",
    );
    const retained = read.get();
    expect(retained).toMatchObject({ state, allocation: expect.any(String) });
    const reference = f.local.reference;
    if (reference) {
      expect(retained?.allocation).toBe(dirname(reference.location.path));
    } else {
      expect(
        lstatSync(String(retained?.allocation), { throwIfNoEntry: false }),
      ).toBeUndefined();
    }
    const hasSeal = commit > 3 || (commit === 3 && occursAfter);
    expect(retained?.seal).toBe(hasSeal ? JSON.stringify(reference) : null);
    if (state !== "published") expect(retained?.completion).toBeNull();

    // and: a fresh observation receives the exact physical identity from the journal
    const verify = vi.fn((sealed) => sealed);
    f.local.reference = null;
    f.local.verifyReference = verify;
    const outcome = await reopened.publish(f.command);
    expect(outcome).toMatchObject({ kind: replay });
    if (replay === "held") expect(outcome).not.toHaveProperty("evidence");
    expect(verify.mock.calls).toEqual(hasSeal ? [[reference]] : []);
    if (hasSeal && reference)
      expect(pathIdentity(reference.location.path)).toEqual(reference.location);
    expect(read.get()).toEqual(retained);
    expect(
      await reopened.publish({ ...f.command, attemptId: "replacement" }),
    ).toMatchObject({ kind: "rejected", reason: "conflicting-attempt" });
    expect(f.local.calls).toHaveLength(launches);
  },
);

it("keeps the original fence when claim commit and rollback both fail", async () => {
  // given: the initial fence commits, but the next transaction loses both operations
  using f = disposablePublication();
  {
    using writer = f.open();
    const original = DatabaseSync.prototype.exec;
    let commits = 0;
    const fault = vi
      .spyOn(DatabaseSync.prototype, "exec")
      .mockImplementation(function (this: DatabaseSync, sql: string) {
        if ((sql === "COMMIT" && ++commits === 2) || sql === "ROLLBACK")
          throw new Error("transaction outcome unavailable");
        return original.call(this, sql);
      });
    try {
      // when: the live invocation cannot confirm the second commit
      await expect(writer.publish(f.command)).resolves.toMatchObject({
        kind: "held",
        reason: "unknown-claim",
      });
      using reader = f.inspect();
      expect(
        reader
          .prepare("SELECT state, claim, completion FROM publications")
          .get(),
      ).toMatchObject({ state: "unresolved", claim: null, completion: null });
    } finally {
      fault.mockRestore();
    }
  }

  // then: closing the abandoned connection cannot release either durable key
  using reopened = f.open();
  expect(await reopened.publish(f.command)).toMatchObject({
    kind: "held",
    reason: "claim-already-held",
  });
  expect(f.local.calls).toEqual([]);
});

it("reports a technical failure when the initial fence never commits", async () => {
  // given: a first commit that throws before writing the fence
  using f = disposablePublication();
  using writer = f.open();
  const original = DatabaseSync.prototype.exec;
  const fault = vi
    .spyOn(DatabaseSync.prototype, "exec")
    .mockImplementation(function (this: DatabaseSync, sql: string) {
      if (sql === "COMMIT") throw new Error("commit did not run");
      return original.call(this, sql);
    });
  try {
    // when: there is no durable operation to recover
    await expect(writer.publish(f.command)).rejects.toThrow(
      "No confirmed offline publication fence",
    );
  } finally {
    fault.mockRestore();
  }

  // then: no claim or staging exists, and a fresh authorized operation can succeed
  using reader = f.inspect();
  expect(
    reader.prepare("SELECT count(*) AS count FROM publications").get(),
  ).toMatchObject({ count: 0 });
  expect(f.local.calls).toEqual([]);
  using reopened = f.open();
  expect(await reopened.publish(f.command)).toMatchObject({
    kind: "published",
  });
});

it("persists no runnable claim on denial and never consumes a fence with changed approval", async () => {
  // given: an independently denied initial observation
  using f = disposablePublication();
  using writer = f.open();
  using reader = f.inspect();
  const rows = reader.prepare(
    "SELECT state, claim, completion FROM publications",
  );
  f.local.changeFacts = (facts) => ({ ...facts, approval: null });
  expect(await writer.publish(f.command)).toMatchObject({
    kind: "rejected",
    reason: "unauthorized",
  });
  expect(rows.all()).toEqual([]);

  // when: approval changes between the initial reservation and the guarded claim
  let reads = 0;
  f.local.changeFacts = (facts) => {
    if (++reads === 1 || !facts.approval) return facts;
    expect(rows.get()).toMatchObject({
      state: "unresolved",
      claim: null,
      completion: null,
    });
    return { ...facts, approval: { ...facts.approval, expiresAtMs: 200 } };
  };
  expect(await writer.publish(f.command)).toMatchObject({
    kind: "rejected",
    reason: "scope-mismatch",
  });

  // then: the original attempt keeps both keys fenced without staged assets
  expect(rows.get()).toMatchObject({
    state: "unresolved",
    claim: null,
    completion: null,
  });
  f.local.changeFacts = (facts) => facts;
  using reopened = f.open();
  expect(await reopened.publish(f.command)).toMatchObject({
    kind: "held",
    reason: "claim-already-held",
  });
  expect(f.local.calls).toEqual([]);
});

it.each([
  "failed stage",
  "changed approval",
  "changed custody",
  "unverified seal",
])("retains the claim and exposes no completion for %s", async (change) => {
  // given: a stage that fails or loses independently verified evidence before settlement
  using f = disposablePublication();
  if (change === "failed stage") {
    f.local.stage = () => {
      throw new Error("partial inventory");
    };
  }
  f.local.afterSeal = () => {
    switch (change) {
      case "changed approval":
        f.local.changeFacts = (facts) => ({ ...facts, approval: null });
        break;
      case "changed custody":
        f.local.changeFacts = (facts) => ({
          ...facts,
          custody: { kind: "unsafe" },
        });
        break;
      default:
        f.local.verifyReference = () => null;
    }
  };
  // when: attempting publication
  using writer = f.open();
  await expect(writer.publish(f.command)).resolves.toMatchObject(
    change === "failed stage"
      ? { kind: "held", reason: "unknown-staging" }
      : change === "changed approval"
        ? { kind: "rejected", reason: "unauthorized" }
        : change === "changed custody"
          ? { kind: "rejected", reason: "unverified-destination" }
          : { kind: "held", reason: "unverified-staging" },
  );

  // then: the claim survives and no later process stages it again
  using reader = f.inspect();
  expect(
    reader.prepare("SELECT state, completion FROM publications").get(),
  ).toMatchObject({ state: "claimed", completion: null });
  f.local.changeFacts = (facts) => facts;
  using reopened = f.open();
  expect(await reopened.publish(f.command)).toMatchObject({
    kind: "held",
    reason: "claim-already-held",
  });
  expect(f.local.calls).toEqual(["attempt-a"]);
});

it("uses independent physical parents, refuses aliases, and rejects crossed keys", async () => {
  // given: two real parents with the same digest, and a symlink alias to one of them
  using f = disposablePublication();
  const firstParent = dirname(f.command.scope.destination);
  const secondParent = join(firstParent, "Another");
  const alias = join(firstParent, "alias");
  mkdirSync(secondParent, { mode: 0o700 });
  symlinkSync(secondParent, alias, "dir");
  const leaf = basename(f.command.scope.destination);
  const adjacent = {
    ...f.command,
    attemptId: "attempt-b",
    scope: { ...f.command.scope, destination: join(secondParent, leaf) },
  };
  using writer = f.open();

  // when: the digest is published independently in two physical parents
  expect(await writer.publish(f.command)).toMatchObject({ kind: "published" });
  expect(await writer.publish(adjacent)).toMatchObject({ kind: "published" });

  // then: crossed keys and aliased parents cannot reserve anything
  expect(
    await writer.publish({ ...adjacent, attemptId: f.command.attemptId }),
  ).toMatchObject({ kind: "rejected", reason: "conflicting-attempt" });
  for (const destination of [
    join(alias, leaf),
    join(firstParent, "another", leaf),
  ]) {
    expect(
      await writer.publish({
        ...adjacent,
        attemptId: "attempt-c",
        scope: { ...adjacent.scope, destination },
      }),
    ).toMatchObject({ kind: "rejected", reason: "unverified-destination" });
  }
  expect(f.local.calls).toEqual(["attempt-a", "attempt-b"]);
});

it("rejects foreign, replaced and non-private ledger files", () => {
  // given: an existing installation with a retained physical pin
  using f = disposablePublication();
  const open = (pin: typeof f.pin) =>
    openOfflinePublication({ ...f.authority, readPin: () => pin }, f.stage);
  // when / then: a mismatching ledger identity or permissions cannot open a writer
  expect(() =>
    open({
      ...f.pin,
      installation: { ...f.installation, ledgerId: "other-ledger" },
    }),
  ).toThrow();
  expect(() =>
    open({
      ...f.pin,
      installation: {
        ...f.installation,
        ownerUid: f.installation.ownerUid + 1,
      },
    }),
  ).toThrow();
  chmodSync(f.pin.file.path, 0o644);
  expect(() => f.open()).toThrow();
  chmodSync(f.pin.file.path, 0o600);
  linkSync(f.pin.file.path, join(f.root, "ledger-alias"));
  expect(() => f.open()).toThrow();
  expect(() => initializeOfflinePublicationLedger(f.installation)).toThrow();

  // and: a real v1 store at the selected filename still fails dedicated identity checks
  const file = f.pin.file.path;
  renameSync(file, file + ".old");
  {
    using run = openStorage(join(f.root, "v1"));
    expect(
      run.write((tx) => tx.insert("receipt", ["proof"], { retained: true })),
    ).toBe("recorded");
  }
  renameSync(join(f.root, "v1", "runner.sqlite"), file);
  expect(() => f.open()).toThrow();
  expect(() => open({ ...f.pin, file: pathIdentity(file) })).toThrow();
});

it("cannot use an already-open writer after trusted ledger selection changes", async () => {
  // given: an open writer originally selected by the trusted installation
  using f = disposablePublication();
  let selected: typeof f.pin | null = f.pin;
  using writer = openOfflinePublication(
    { ...f.authority, readPin: () => selected },
    f.stage,
  );

  // when: the installation loses or changes its pin
  selected = null;
  await expect(writer.publish(f.command)).rejects.toThrow(
    "No confirmed offline publication fence",
  );

  // then: the original ledger gained no reservation and no stage started
  using reader = f.inspect();
  expect(
    reader.prepare("SELECT count(*) AS count FROM publications").get(),
  ).toMatchObject({ count: 0 });
  expect(f.local.calls).toEqual([]);
});

it("uses indexed exact lookups for the attempt, canonical destination and physical destination", async () => {
  // given: a committed publication in the production schema
  using f = disposablePublication();
  using writer = f.open();
  expect(await writer.publish(f.command)).toMatchObject({ kind: "published" });
  using reader = f.inspect();

  // when / then: SQLite searches unique keys for the same predicates used by the adapter
  for (const [where, parameters] of [
    ["attempt_id = ?", [f.command.attemptId]],
    ["destination = ?", [f.command.scope.destination]],
    [
      "parent_device = ? AND parent_inode = ? AND leaf = ?",
      [
        f.installation.publicationRoot.device,
        f.installation.publicationRoot.inode,
        basename(f.command.scope.destination),
      ],
    ],
  ] as const) {
    const plan = reader
      .prepare("EXPLAIN QUERY PLAN SELECT * FROM publications WHERE " + where)
      .all(...parameters);
    expect(plan).toHaveLength(1);
    expect(plan[0]?.detail).toMatch(
      /^SEARCH publications USING (?:PRIMARY KEY|INDEX) /,
    );
  }
});

it.each(["failed stage", "finished stage"])(
  "expires the guarded claim reader after a %s",
  async (finish) => {
    // given: a stager that retains its inspection callback and substitutes the physical parent
    using f = disposablePublication();
    const parent = join(f.installation.publicationRoot.path, "claim-parent");
    mkdirSync(parent, { mode: 0o700 });
    const command = {
      ...f.command,
      scope: {
        ...f.command.scope,
        destination: join(parent, basename(f.command.scope.destination)),
      },
    };
    let inspectLater: () => void = () => {
      throw new Error("missing stage callback");
    };
    let locateCalls = 0;
    const inspected: unknown[] = [];
    using writer = openOfflinePublication(
      {
        ...f.authority,
        locate(destination) {
          locateCalls++;
          return f.authority.locate(destination);
        },
      },
      async (expected, inspectClaim) => {
        inspectLater = () => {
          expect(inspectClaim()).toBeNull();
        };
        inspected.push(expected, inspectClaim());
        renameSync(parent, parent + "-original");
        mkdirSync(parent, { mode: 0o700 });
        inspected.push(inspectClaim());
        if (finish === "failed stage") throw new Error("stage failed");
        return null;
      },
    );

    // when: the winning invocation leaves staging
    expect(await writer.publish(command)).toMatchObject({
      kind: "held",
      reason: "unknown-staging",
    });
    const readsAtExit = locateCalls;
    inspectLater();

    // then: the retained callback cannot reconsider or read any claim after stage exit
    expect(locateCalls).toBe(readsAtExit);
    expect(inspected).toHaveLength(3);
    expect(inspected[0]).toMatchObject({ command });
    expect(inspected[1]).toEqual(inspected[0]);
    expect(inspected[2]).toBeNull();
    using reader = f.inspect();
    expect(
      reader.prepare("SELECT state, completion FROM publications").get(),
    ).toMatchObject({ state: "claimed", completion: null });
  },
);

it.each(["returns", "throws"])(
  "expires one-time JVM transfer admission when the stager %s",
  async (finish) => {
    // given: two copies of the original claim in one winning stage
    using f = disposablePublication();
    const grants: boolean[] = [];
    const inspections: boolean[] = [];
    let consumeLater: (() => boolean) | undefined;
    let consumeOriginalLater: (() => boolean) | undefined;
    using writer = openOfflinePublication(
      f.authority,
      async (claim, inspectClaim, consumeTransfer) => {
        const first = structuredClone(claim);
        const second = structuredClone(claim);
        consumeLater = () => consumeTransfer(second);
        consumeOriginalLater = () => consumeTransfer(claim);
        grants.push(consumeTransfer(first));
        if (finish === "throws")
          throw new Error("stage failed before transfer");
        grants.push(consumeTransfer(claim));
        grants.push(consumeTransfer(second));
        grants.push(consumeTransfer(claim));
        inspections.push(inspectClaim()?.claimedAtMs === claim.claimedAtMs);
        inspections.push(inspectClaim()?.claimedAtMs === claim.claimedAtMs);
        return null;
      },
    );

    // when: the stage settles without a sealed collection
    expect(await writer.publish(f.command)).toMatchObject({
      kind: "held",
      reason: "unknown-staging",
    });

    // then: only the first matching request consumes the live grant
    expect(grants).toEqual(
      finish === "returns" ? [false, true, false, false] : [false],
    );
    expect(inspections).toEqual(finish === "returns" ? [true, true] : []);
    expect(consumeLater?.()).toBe(false);
    expect(consumeOriginalLater?.()).toBe(false);
  },
);

it("keeps a collection private when the stager returns an unrecorded seal", async () => {
  // given: a stager finalizes a directory without durably retaining its identity
  using f = disposablePublication();
  using writer = openOfflinePublication(
    f.authority,
    (claim, inspectClaim, consumeTransfer, staging) =>
      f.stage(claim, inspectClaim, consumeTransfer, {
        ...staging,
        retainSeal: () => true,
      }),
  );

  // when: the result contains a reference with no retained seal
  expect(await writer.publish(f.command)).toMatchObject({
    kind: "held",
    reason: "unknown-staging",
  });

  // then: the original allocation survives, and replay cannot infer a seal
  const reference = f.local.reference!;
  expect(pathIdentity(reference.location.path)).toEqual(reference.location);
  using reader = f.inspect();
  expect(
    reader
      .prepare("SELECT state, allocation, seal, completion FROM publications")
      .get(),
  ).toEqual({
    state: "claimed",
    allocation: dirname(reference.location.path),
    seal: null,
    completion: null,
  });
  using reopened = f.open();
  expect(await reopened.publish(f.command)).toEqual({
    kind: "held",
    attemptId: f.command.attemptId,
    reason: "claim-already-held",
  });
  expect(f.local.calls).toEqual([f.command.attemptId]);
});

it.each(["unverified content", "different allocation", "verified content"])(
  "only attempts to retain a seal once for %s",
  async (content) => {
    // given: a stager can finalize bytes once and asks to record the same reference twice
    using f = disposablePublication();
    const retained: boolean[] = [];
    const transferAfterSeal: boolean[] = [];
    let retainLater: (() => boolean) | undefined;
    const authority = {
      ...f.authority,
      observe(...args: Parameters<typeof f.authority.observe>) {
        const observation = f.authority.observe(...args);
        const staged = observation?.facts.staged;
        if (!observation || !staged || content !== "unverified content")
          return observation;
        return {
          ...observation,
          facts: {
            ...observation.facts,
            staged: { ...staged, contentDigest: "sha256:" + "a".repeat(64) },
          },
        };
      },
    };
    using writer = openOfflinePublication(
      authority,
      (claim, inspectClaim, consumeTransfer, staging) =>
        f.stage(claim, inspectClaim, consumeTransfer, {
          ...staging,
          directory:
            content === "different allocation"
              ? join(f.installation.stagingRoot.path, "different-allocation")
              : staging.directory,
          retainSeal(reference) {
            const first = staging.retainSeal(reference);
            retained.push(first, staging.retainSeal(reference));
            transferAfterSeal.push(consumeTransfer(claim));
            retainLater = () => staging.retainSeal(reference);
            return first;
          },
        }),
    );

    // when: the independently observed content is either exact or different
    const outcome = await writer.publish(f.command);

    // then: only verified content is retained and both live capabilities expire
    const verified = content === "verified content";
    expect(retained).toEqual([verified, false]);
    expect(transferAfterSeal).toEqual([false]);
    expect(retainLater?.()).toBe(false);
    expect(outcome).toMatchObject(
      verified
        ? { kind: "published" }
        : { kind: "held", reason: "unknown-staging" },
    );
    using reader = f.inspect();
    expect(reader.prepare("SELECT seal FROM publications").get()).toEqual({
      seal: verified ? JSON.stringify(f.local.reference) : null,
    });
  },
);

it("declines transfer when the original physical destination no longer holds the claim", async () => {
  // given: a separately owned destination parent and one winning stage
  using f = disposablePublication();
  const parent = join(f.installation.publicationRoot.path, "parent");
  mkdirSync(parent, { mode: 0o700 });
  const command = {
    ...f.command,
    scope: {
      ...f.command.scope,
      destination: join(parent, basename(f.command.scope.destination)),
    },
  };
  const granted: boolean[] = [];
  let inspection: unknown;
  using writer = openOfflinePublication(
    f.authority,
    async (claim, inspectClaim, consumeTransfer) => {
      // when: the physical parent at the canonical path is replaced during staging
      renameSync(parent, parent + "-original");
      mkdirSync(parent, { mode: 0o700 });
      granted.push(consumeTransfer(claim));
      renameSync(parent, parent + "-replacement");
      renameSync(parent + "-original", parent);
      granted.push(consumeTransfer(claim));
      inspection = inspectClaim();
      return null;
    },
  );

  // then: neither the stale lookup nor its retry permits a transfer
  expect(await writer.publish(command)).toMatchObject({
    kind: "held",
    reason: "unknown-staging",
  });
  expect(granted).toEqual([false, false]);
  expect(inspection).toMatchObject({ command });
});

it("declines the transfer grant for a runtime installation claim", async () => {
  // given: an authorized runtime installation and an available trusted stager
  using f = disposablePublication();
  const packageDigest = "sha256:" + "a".repeat(64);
  const command = {
    ...f.command,
    scope: {
      kind: "runtime-release" as const,
      destination: join(f.installation.publicationRoot.path, packageDigest),
      authorityDigest: f.command.scope.authorityDigest,
      previewDigest: f.command.scope.previewDigest,
      packageDigest,
      sourceInventoryDigest: "sha256:" + "b".repeat(64),
    },
  };
  const grants: boolean[] = [];
  using writer = openOfflinePublication(
    f.authority,
    (claim, inspectClaim, consumeTransfer, staging) => {
      // when: the runtime stager asks to consume JVM transfer authority
      grants.push(consumeTransfer(claim));
      return f.stage(claim, inspectClaim, consumeTransfer, staging);
    },
  );

  // then: staging and publication can proceed with the approved local content alone
  expect(await writer.publish(command)).toMatchObject({ kind: "published" });
  expect(grants).toEqual([false]);
});
