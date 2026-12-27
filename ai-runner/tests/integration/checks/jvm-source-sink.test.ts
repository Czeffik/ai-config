import {
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createJvmSourceFileSink } from "../../../src/infrastructure/checks/jvm-source-sink.js";
import {
  createSinkInClaim,
  disposableJvmSourceSink,
  disturbConfirmedBlob,
  openSinkInClaim,
  pendingFileDescriptors,
  privateBlobDirectory,
  privateBlobPath,
} from "../../fixtures/checks/jvm-source-sink.js";

const signal = () => new AbortController().signal;

it.for([
  "copied claim",
  "foreign directory",
  "claim drift",
  "wrong root pin",
  "custody unavailable",
  "changed preview",
] as const)("preserves the untouched allocation on %s", async (change) => {
  // Given: the real ledger persisted the winning claim and reserved a directory.
  using fixture = disposableJvmSourceSink();
  await createSinkInClaim(fixture, ([claim, , , staging], options) => {
    const altered = {
      ...options,
      inspectClaim:
        change === "claim drift"
          ? () => ({ ...claim, claimedAtMs: 0 })
          : options.inspectClaim,
      custody: {
        ...options.custody,
        root:
          change === "wrong root pin"
            ? { ...options.custody.root, birthtime: "0" }
            : options.custody.root,
        isHeld: () => change !== "custody unavailable",
      },
      sealedPreview:
        change === "changed preview"
          ? {
              ...options.sealedPreview,
              missingBlobs: [...options.sealedPreview.missingBlobs].reverse(),
            }
          : options.sealedPreview,
    };
    // When: the caller uses changed or unavailable facts.
    const openSink = createJvmSourceFileSink(altered);
    expect(() =>
      openSink(
        change === "copied claim" ? structuredClone(claim) : claim,
        change === "foreign directory"
          ? join(
              options.custody.root.path,
              "00000000-0000-0000-0000-000000000000",
            )
          : staging.directory,
      ),
    ).toThrow();
    // Then: it leaves the allocation untouched and spends the factory.
    expect(readdirSync(options.custody.root.path)).toEqual([]);
    expect(() => openSink(claim, staging.directory)).toThrow();
  })();
});

it.for(["directory", "symlink"] as const)(
  "refuses an existing allocation %s",
  async (kind) => {
    // Given: an existing object occupies the ledger's reserved allocation.
    using fixture = disposableJvmSourceSink();
    await createSinkInClaim(fixture, ([, , , { directory }], options) => {
      const target = kind === "directory" ? directory : fixture.ledger.root;
      if (kind === "directory") {
        mkdirSync(directory, { mode: 0o700 });
        writeFileSync(join(directory, "existing"), "unchanged");
      } else {
        symlinkSync(target, directory);
      }
      const before = lstatSync(directory, { bigint: true });
      // When: the factory attempts to allocate the directory.
      expect(() => openSinkInClaim(options)).toThrow();
      // Then: it preserves the pre-existing occupant.
      expect(lstatSync(directory, { bigint: true }).ino).toBe(before.ino);
      if (kind === "directory") {
        expect(readdirSync(directory)).toEqual(["existing"]);
        expect(readFileSync(join(directory, "existing"), "utf8")).toBe(
          "unchanged",
        );
      } else {
        expect(lstatSync(directory).isSymbolicLink()).toBe(true);
      }
    })();
  },
);

it.for(["existing file", "symlink", "case alias", "hard link"] as const)(
  "never overwrites a digest path occupied by a %s",
  async (existing) => {
    // Given: a protected object already exists at the private digest path.
    using fixture = disposableJvmSourceSink();
    await createSinkInClaim(fixture, ([, , , { directory }], options) => {
      const sink = openSinkInClaim(options);
      const blob = fixture.source.preview.missingBlobs[0]!;
      const destination = privateBlobPath(directory, blob.digest);
      const occupant =
        existing === "case alias"
          ? destination.replace("sha256:", "SHA256:")
          : destination;
      const target = join(fixture.ledger.root, "original");
      writeFileSync(target, "untouched");
      if (existing === "symlink") symlinkSync(target, occupant);
      else if (existing === "hard link") linkSync(target, occupant);
      else writeFileSync(occupant, "untouched");
      const before = lstatSync(occupant);
      // When: receipt tries to begin for the exact approved object.
      expect(() => sink.begin(blob)).toThrow();
      // Then: the occupant and original bytes remain unchanged.
      expect(lstatSync(occupant).ino).toBe(before.ino);
      expect(readFileSync(occupant, "utf8")).toBe("untouched");
      expect(readFileSync(target, "utf8")).toBe("untouched");
    })();
  },
);

it.for(["wrong size", "unexpected digest", "out of order"] as const)(
  "rejects %s before opening a file",
  async (change) => {
    // Given: a private allocation for an ordered set of measured blobs.
    using fixture = disposableJvmSourceSink();
    await createSinkInClaim(fixture, ([, , , { directory }], options) => {
      const sink = openSinkInClaim(options);
      const [first, second] = fixture.source.preview.missingBlobs;
      const candidate =
        change === "out of order"
          ? second!
          : {
              digest:
                change === "unexpected digest"
                  ? "sha256:" + "1".repeat(64)
                  : first!.digest,
              bytes: first!.bytes + Number(change === "wrong size"),
            };
      // When: one blob differs from the original approved sequence.
      expect(() => sink.begin(candidate)).toThrow();
      // Then: it leaves the private child empty and fences further access.
      expect(readdirSync(join(directory, privateBlobDirectory))).toEqual([]);
      expect(() => sink.begin(first!)).toThrow();
    })();
  },
);

it.for(["short", "oversized", "wrong digest", "changed disk bytes"] as const)(
  "refuses to confirm %s content",
  async (failure) => {
    // Given: an approved object opened exclusively for this allocation.
    using fixture = disposableJvmSourceSink();
    await createSinkInClaim(fixture, async ([, , , { directory }], options) => {
      const sink = openSinkInClaim(options);
      const blob = fixture.source.preview.missingBlobs[0]!;
      const expected = fixture.source.bytesByDigest.get(blob.digest)!;
      const writer = sink.begin(blob);
      const phase = signal();
      // When: the bytes are short, too long, or differ from the expected content.
      if (failure === "oversized") {
        await expect(
          writer.write(Buffer.alloc(expected.length + 1), phase),
        ).rejects.toThrow();
      } else {
        const chunk =
          failure === "short"
            ? expected.subarray(0, -1)
            : failure === "wrong digest"
              ? Buffer.alloc(expected.length, 0x7f)
              : expected;
        await writer.write(chunk, phase);
        if (failure === "changed disk bytes") {
          writeFileSync(
            privateBlobPath(directory, blob.digest),
            Buffer.alloc(expected.length, 0x7f),
          );
        }
      }
      await expect(writer.confirm(phase)).rejects.toThrow();
      // Then: the writer and the next object have no access to the allocation.
      const held = readFileSync(privateBlobPath(directory, blob.digest));
      await expect(writer.write(expected, phase)).rejects.toThrow();
      expect(() =>
        sink.begin(fixture.source.preview.missingBlobs[1]!),
      ).toThrow();
      expect(readFileSync(privateBlobPath(directory, blob.digest))).toEqual(
        held,
      );
    })();
  },
);

it("confirms only sequential objects and rejects a duplicate", async () => {
  // Given: two approved, distinct and ordered objects.
  using fixture = disposableJvmSourceSink();
  await createSinkInClaim(fixture, async ([, , , { directory }], options) => {
    const sink = openSinkInClaim(options);
    const [first, second] = fixture.source.preview.missingBlobs;
    const expected = fixture.source.bytesByDigest.get(first!.digest)!;
    const writer = sink.begin(first!);
    const phase = signal();
    // When: both chunks of the first approved object are written and measured.
    await writer.write(expected.subarray(0, 7), phase);
    await writer.write(expected.subarray(7), phase);
    expect(await writer.confirm(phase)).toEqual({
      digest: first!.digest,
      bytes: first!.bytes,
    });
    // Then: the file on disk is exact and read-only and the digest is spent.
    const path = privateBlobPath(directory, first!.digest);
    expect(readFileSync(path)).toEqual(expected);
    expect(lstatSync(path).mode & 0o7777).toBe(0o400);
    expect(() => sink.begin(first!)).toThrow();
    expect(() => sink.begin(second!)).toThrow();
  })();
});

it.for([
  "quarantine",
  "abort",
  "overlap",
  "custody loss",
  "deadline",
  "ancestor drift",
] as const)("abandons in-flight private work on %s", async (event) => {
  // Given: a private writer with a write about to be settled.
  using fixture = disposableJvmSourceSink();
  await createSinkInClaim(
    fixture,
    async ([claim, , , { directory }], options) => {
      let held = true;
      let current = claim.claimedAtMs;
      const observed = options.observePublication(claim.command)!;
      const sink = openSinkInClaim({
        ...options,
        nowMs: () => current,
        observePublication: () => ({
          ...observed,
          nowMs: current,
          observedAtMs: current,
        }),
        custody: { ...options.custody, isHeld: () => held },
      });
      const blob = fixture.source.preview.missingBlobs[0]!;
      const expected = fixture.source.bytesByDigest.get(blob.digest)!;
      const writer = sink.begin(blob);
      const abort = new AbortController();
      const writing = writer.write(expected, abort.signal);
      const abandoned = expect(writing).rejects.toThrow();
      let readable = directory;
      // When: the write loses the right to proceed.
      switch (event) {
        case "quarantine":
          sink.quarantine();
          break;
        case "abort":
          abort.abort();
          break;
        case "overlap":
          await expect(writer.confirm(abort.signal)).rejects.toThrow();
          break;
        case "custody loss":
          held = false;
          break;
        case "deadline":
          current += claim.approval.limits.maxDurationMs;
          break;
        case "ancestor drift": {
          const former = options.custody.root.path;
          const moved = former + "-moved";
          renameSync(former, moved);
          mkdirSync(former, { mode: 0o700 });
          readable = join(moved, directory.slice(former.length + 1));
          break;
        }
      }
      // Then: pending work settles without writing or confirming any content.
      await abandoned;
      await expect(writer.confirm(signal())).rejects.toThrow();
      const path = privateBlobPath(readable, blob.digest);
      expect(readFileSync(path)).toHaveLength(0);
      expect(pendingFileDescriptors(path)).toEqual([]);
    },
  )();
});

it("exhausts the factory after its first matching open", async () => {
  // Given: the admitted claim and exact SQLite allocation.
  using fixture = disposableJvmSourceSink();
  await createSinkInClaim(fixture, ([claim, , , staging], options) => {
    const openSink = createJvmSourceFileSink(options);
    const sink = openSink(claim, staging.directory);
    // When: the same trusted callback attempts to reopen its private sink.
    expect(() => openSink(claim, staging.directory)).toThrow();
    // Then: the existing directory is preserved and no writer can open.
    expect(() => sink.begin(fixture.source.preview.missingBlobs[0]!)).toThrow();
    expect(readdirSync(join(staging.directory, privateBlobDirectory))).toEqual(
      [],
    );
  })();
});

it("refuses a second writer while the current object is open", async () => {
  // Given: the approved first object has an active writer.
  using fixture = disposableJvmSourceSink();
  await createSinkInClaim(fixture, async ([, , , { directory }], options) => {
    const sink = openSinkInClaim(options);
    const [first, second] = fixture.source.preview.missingBlobs;
    const writer = sink.begin(first!);
    // When: the caller starts a different writer before the first settles.
    expect(() => sink.begin(second!)).toThrow();
    // Then: neither writer can alter the allocation.
    await expect(
      writer.write(fixture.source.bytesByDigest.get(first!.digest)!, signal()),
    ).rejects.toThrow();
    expect(readdirSync(join(directory, privateBlobDirectory))).toEqual([
      first!.digest,
    ]);
    expect(
      readFileSync(privateBlobPath(directory, first!.digest)),
    ).toHaveLength(0);
  })();
});

it("closes the read descriptor when cancellation revokes confirmation", async () => {
  // Given: exact bytes on disk and a live confirmation that will lose its grant
  // once the file is restricted and the read descriptor is still open.
  using fixture = disposableJvmSourceSink();
  await createSinkInClaim(fixture, async ([, , , { directory }], options) => {
    const phase = new AbortController();
    const blob = fixture.source.preview.missingBlobs[0]!;
    const path = privateBlobPath(directory, blob.digest);
    let cancelOnRestriction = false;
    let opened: number[] = [];
    const sink = openSinkInClaim({
      ...options,
      custody: {
        ...options.custody,
        isHeld() {
          if (
            cancelOnRestriction &&
            !phase.signal.aborted &&
            (lstatSync(path).mode & 0o7777) === 0o400
          ) {
            opened = pendingFileDescriptors(path);
            phase.abort();
          }
          return true;
        },
      },
    });
    const writer = sink.begin(blob);
    await writer.write(
      fixture.source.bytesByDigest.get(blob.digest)!,
      phase.signal,
    );
    expect(pendingFileDescriptors(path)).toEqual([]);
    // When: cancellation arrives after file restriction.
    cancelOnRestriction = true;
    await expect(writer.confirm(phase.signal)).rejects.toThrow();
    // Then: the private bytes remain held and the descriptor closes before settlement.
    expect(opened).toHaveLength(1);
    expect(pendingFileDescriptors(path)).toEqual([]);
    expect(readFileSync(path)).toEqual(
      fixture.source.bytesByDigest.get(blob.digest),
    );
  })();
});

it("rejects stale custody observations within the original time budget", async () => {
  // Given: independently observed startup facts whose age will exceed approval.
  using fixture = disposableJvmSourceSink();
  await createSinkInClaim(
    fixture,
    async ([claim, , , { directory }], options) => {
      const observed = options.observePublication(claim.command)!;
      let current = observed.nowMs;
      const sink = openSinkInClaim({
        ...options,
        nowMs: () => current,
        observePublication: () => observed,
      });
      const blob = fixture.source.preview.missingBlobs[0]!;
      const writer = sink.begin(blob);
      // When: the file writer receives bytes without a fresh custody observation.
      current += claim.approval.limits.maxObservationMs + 1;
      await expect(
        writer.write(fixture.source.bytesByDigest.get(blob.digest)!, signal()),
      ).rejects.toThrow();
      // Then: it leaves the file empty and releases every descriptor.
      const path = privateBlobPath(directory, blob.digest);
      expect(readFileSync(path)).toHaveLength(0);
      expect(pendingFileDescriptors(path)).toEqual([]);
    },
  )();
});

it.for(["swapped leaf", "linked leaf"] as const)(
  "preserves other paths when an active writer loses its file identity through a %s",
  async (change) => {
    // Given: a live writer previously created a new and empty digest file.
    using fixture = disposableJvmSourceSink();
    await createSinkInClaim(fixture, async ([, , , { directory }], options) => {
      const sink = openSinkInClaim(options);
      const blob = fixture.source.preview.missingBlobs[0]!;
      const writer = sink.begin(blob);
      const path = privateBlobPath(directory, blob.digest);
      const other = join(fixture.ledger.root, "other-object");
      // When: the current name no longer refers exclusively to the created file.
      if (change === "swapped leaf") {
        renameSync(path, other);
        writeFileSync(path, "replacement");
      } else {
        linkSync(path, other);
      }
      const before = readFileSync(path);
      const phase = signal();
      await expect(
        writer.write(fixture.source.bytesByDigest.get(blob.digest)!, phase),
      ).rejects.toThrow();
      await expect(writer.confirm(phase)).rejects.toThrow();
      // Then: both identities keep their prior contents and no handle survives.
      expect(readFileSync(path)).toEqual(before);
      expect(readFileSync(other)).toHaveLength(0);
      expect(pendingFileDescriptors(path)).toEqual([]);
      expect(pendingFileDescriptors(other)).toEqual([]);
    })();
  },
);

it.for(["replaced inode", "new hard link", "rewritten inode"] as const)(
  "withholds a later confirmation when a prior confirmed blob has a %s",
  async (change) => {
    // Given: the first approved object has been confirmed and a later writer is active.
    using fixture = disposableJvmSourceSink();
    await createSinkInClaim(fixture, async ([, , , { directory }], options) => {
      const sink = openSinkInClaim(options);
      const [first, second] = fixture.source.preview.missingBlobs;
      const firstPhase = signal();
      const firstWriter = sink.begin(first!);
      await firstWriter.write(
        fixture.source.bytesByDigest.get(first!.digest)!,
        firstPhase,
      );
      expect(await firstWriter.confirm(firstPhase)).toEqual({
        digest: first!.digest,
        bytes: first!.bytes,
      });
      const secondPhase = signal();
      const secondWriter = sink.begin(second!);
      await secondWriter.write(
        fixture.source.bytesByDigest.get(second!.digest)!,
        secondPhase,
      );

      // When: a previously confirmed leaf changes during the second receipt.
      const firstPath = privateBlobPath(directory, first!.digest);
      disturbConfirmedBlob(
        firstPath,
        join(fixture.ledger.root, "other-object"),
        change,
      );
      await expect(secondWriter.confirm(secondPhase)).rejects.toThrow();

      // Then: both files stay reserved and every descriptor is closed.
      const secondPath = privateBlobPath(directory, second!.digest);
      expect(readdirSync(join(directory, privateBlobDirectory)).sort()).toEqual(
        [first!.digest, second!.digest],
      );
      expect(readFileSync(firstPath)).toEqual(
        fixture.source.bytesByDigest.get(first!.digest),
      );
      expect(readFileSync(secondPath)).toEqual(
        fixture.source.bytesByDigest.get(second!.digest),
      );
      expect(pendingFileDescriptors(firstPath)).toEqual([]);
      expect(pendingFileDescriptors(secondPath)).toEqual([]);
    })();
  },
);
