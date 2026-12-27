import { describe, expect, it, vi } from "vitest";
import {
  publishOfflineCollection,
  type OfflinePublicationObservation,
} from "../../../src/domain/coordination/offline-publication.js";
import {
  createJvmSourceTransferStage,
  type JvmSourceTransferFacts,
} from "../../../src/domain/delivery/jvm-transfer.js";
import { jvmDigest as digest } from "../../fixtures/jvm-contracts.js";
import {
  publicationFixture,
  runtimePreview,
} from "../coordination/offline-publication-fixture.js";
import {
  mavenPrefix,
  transferFixture,
  vendorPrefix,
} from "./jvm-transfer-fixture.js";

const held = {
  kind: "held",
  reason: "unknown-staging",
  attemptId: "attempt-a",
};

describe("JVM source transfers in a winning publication stage", () => {
  it("transfers only unique missing blobs in order under the live claim", async () => {
    // given: two missing digests, including one shared by two reviewed items
    const f = transferFixture();
    const seen: string[] = [];
    f.transfer.mockImplementation(
      async ({ digest, bytes, url, deadlineMs }, signal) => {
        expect(f.state.slot.kind).toBe("claimed");
        expect(f.inspect).toHaveBeenCalledTimes(seen.length + 1);
        expect(signal).toBe(f.abort.signal);
        expect(deadlineMs).toBe(2_000);
        seen.push(url);
        return { kind: "verified", digest, bytes };
      },
    );

    // when: the real publisher attempts a fresh claim
    const outcome = await f.publish();

    // then: requests contain the exact independently reviewed missing content
    expect(seen).toEqual([
      vendorPrefix + "temurin/27.0.1+2/archive.tar",
      mavenPrefix + "org/example/core/1.2.3/core-1.2.3.jar",
    ]);
    expect(
      f.transfer.mock.calls.map(([item]) => [item.digest, item.bytes]),
    ).toEqual([
      [digest("0"), 13],
      [digest("6"), 11],
    ]);
    expect(f.read).toHaveBeenCalledTimes(3);
    expect(f.staging).toHaveBeenCalledTimes(1);
    expect(f.publishAtomically).not.toHaveBeenCalled();
    expect(outcome).toEqual(held);
  });

  it("does no transfer when every blob is independently verified", async () => {
    // given: a genuine warm preview for the complete collection
    const f = transferFixture([
      digest("0"),
      digest("1"),
      digest("6"),
      digest("d"),
    ]);

    // when: the publisher reaches staging
    await f.publish();

    // then: it may continue to assembly with no download budget or requests consumed
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(f.transfer).not.toHaveBeenCalled();
    expect(f.staging).toHaveBeenCalledTimes(1);
    expect(f.publishAtomically).not.toHaveBeenCalled();
  });

  it("admits only the race winner and never restages a held attempt", async () => {
    // given: one publication slot and competing calls
    const f = transferFixture();

    // when: two calls overlap and the held attempt is replayed
    const [winner, duplicate] = await Promise.all([f.publish(), f.publish()]);
    const replay = await f.publish();

    // then: transfer is reached only by the winner
    expect(winner).toEqual(held);
    for (const result of [duplicate, replay]) {
      expect(result).toMatchObject({
        kind: "held",
        reason: "claim-already-held",
      });
    }
    expect(f.transfer).toHaveBeenCalledTimes(2);
    expect(f.staging).toHaveBeenCalledTimes(1);
  });

  it("admits only the original claim with one grant shared by concurrent wrappers", async () => {
    // given: two wrappers and one grant from the real winning invocation
    const f = transferFixture();
    const reference = { stageId: "assembled" };
    const assemble = vi.fn(async () => reference);
    const first = createJvmSourceTransferStage(f.port, assemble);
    const second = createJvmSourceTransferStage(f.port, assemble);
    f.winningStage.mockImplementationOnce(
      async (claim, inspectClaim, consumeTransfer) => {
        const cloned = structuredClone(claim);
        expect(await second(cloned, inspectClaim, consumeTransfer)).toBeNull();
        expect(f.read).not.toHaveBeenCalled();

        // when: both wrappers are invoked while the first transfer is in flight
        const result = await Promise.all([
          first(claim, inspectClaim, consumeTransfer),
          second(claim, inspectClaim, consumeTransfer),
          second(cloned, inspectClaim, consumeTransfer),
        ]);

        // then: only the original receives the assembled result and spends the grant
        expect(result).toEqual([reference, null, null]);
        expect(assemble).toHaveBeenCalledExactlyOnceWith(
          claim,
          inspectClaim,
          consumeTransfer,
        );
        expect(consumeTransfer(claim)).toBe(false);
        return null;
      },
    );

    expect(await f.publish()).toEqual(held);
    expect(f.transfer).toHaveBeenCalledTimes(2);
    expect(f.read).toHaveBeenCalledTimes(3);
  });

  it("keeps the shared winning grant spent after uncertainty", async () => {
    // given: the first wrapper will receive an uncertain transfer result
    const f = transferFixture();
    const assemble = vi.fn(async () => null);
    const first = createJvmSourceTransferStage(f.port, assemble);
    const second = createJvmSourceTransferStage(f.port, assemble);
    f.transfer.mockResolvedValueOnce({ kind: "unknown" });
    f.winningStage.mockImplementationOnce(
      async (claim, inspectClaim, consumeTransfer) => {
        expect(await first(claim, inspectClaim, consumeTransfer)).toBeNull();

        // when: another wrapper tries the original and a cloned claim while still in the live invocation
        expect(await second(claim, inspectClaim, consumeTransfer)).toBeNull();
        expect(
          await second(structuredClone(claim), inspectClaim, consumeTransfer),
        ).toBeNull();
        return null;
      },
    );

    // then: the grant stays spent and the durable claim stays held
    expect(await f.publish()).toEqual(held);
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(f.transfer).toHaveBeenCalledTimes(1);
    expect(assemble).not.toHaveBeenCalled();
    expect(f.state.slot.kind).toBe("claimed");
  });

  it("forwards the stage context after transfer admission", async () => {
    // given: an assembler with a typed fourth argument and a lazily opened sink
    const f = transferFixture();
    const context = {
      directory: "/private/stage",
      retainSeal: vi.fn(() => true),
    };
    const openSink = vi.fn();
    const stage = createJvmSourceTransferStage(
      {
        ...f.port,
        transfer: (blob, signal) => {
          openSink(context.directory);
          return f.transfer(blob, signal);
        },
      },
      async (_claim, _inspect, _consume, received: typeof context) => {
        expect(received).toBe(context);
        return received.directory;
      },
    );
    f.winningStage.mockImplementationOnce(
      async (claim, inspectClaim, consumeTransfer) => {
        // when: the copied claim attempts to open a sink before the real claim
        expect(
          await stage(
            structuredClone(claim),
            inspectClaim,
            consumeTransfer,
            context,
          ),
        ).toBeNull();
        expect(openSink).not.toHaveBeenCalled();

        // then: only the admitted stage opens sinks and the assembler has the same context
        expect(await stage(claim, inspectClaim, consumeTransfer, context)).toBe(
          context.directory,
        );
        expect(openSink).toHaveBeenCalledTimes(2);
        return null;
      },
    );

    expect(await f.publish()).toEqual(held);
  });

  it("holds if the full collection usage is missing from the claim", async () => {
    // given: the claim usage counts only the missing blobs
    const f = transferFixture();
    const { current } = f.state.facts;
    f.state.facts = {
      ...f.state.facts,
      current: {
        ...current!,
        usage: { items: 2, largestItemBytes: 13, totalBytes: 24 },
      },
    };

    // when: the complete recomputed collection is compared against that usage
    expect(await f.publish()).toEqual(held);

    // then: no transfer starts
    expect(f.transfer).not.toHaveBeenCalled();
  });

  it.each([
    { expiresAtMs: 1_020, maxDurationMs: 40, deadline: 1_020 },
    { expiresAtMs: 1_040, maxDurationMs: 20, deadline: 1_020 },
  ])(
    "passes the earliest transfer deadline for the live claim ($deadline)",
    async ({ expiresAtMs, maxDurationMs, deadline }) => {
      // given: the owner approval or claim duration is shorter than the source allowance
      const f = transferFixture();
      const approval = f.state.facts.approval!;
      f.state.facts = {
        ...f.state.facts,
        approval: {
          ...approval,
          expiresAtMs,
          limits: { ...approval.limits, maxDurationMs },
        },
      };

      // when: both items can complete within that budget
      expect(await f.publish()).toEqual(held);

      // then: both attempts use the original earliest deadline
      expect(f.transfer.mock.calls.map(([item]) => item.deadlineMs)).toEqual([
        deadline,
        deadline,
      ]);
    },
  );

  it("holds instead of assembling when the bound missing set moves during the last send", async () => {
    // given: a single missing blob and independently observed original source that changes
    const f = transferFixture([digest("1"), digest("6"), digest("d")]);
    f.transfer.mockImplementationOnce(async ({ digest, bytes }) => {
      f.source.trusted.blobs = f.source.observations;
      return { kind: "verified", digest, bytes };
    });

    // when: the last requested blob returns with matching bytes
    expect(await f.publish()).toEqual(held);

    // then: a changed missing set holds the original claim before assembly
    expect(f.transfer).toHaveBeenCalledTimes(1);
    expect(f.staging).not.toHaveBeenCalled();
  });

  it.each(["denied", "unresolved", "unknown claim result"] as const)(
    "opens no source stage for %s publication",
    async (scenario) => {
      // given: a command unable to obtain a new durable claim
      const f = transferFixture();
      if (scenario === "denied") {
        f.state.facts = { ...f.state.facts, principalId: "other-owner" };
      } else {
        f.state.loss =
          scenario === "unresolved" ? "before-claim" : "after-claim";
      }

      // when: publication evaluates authorization or durable admission
      const result = await f.publish();

      // then: the source store and transport are untouched
      expect(result.kind).toBe(scenario === "denied" ? "rejected" : "held");
      expect(f.read).not.toHaveBeenCalled();
      expect(f.inspect).not.toHaveBeenCalled();
      expect(f.transfer).not.toHaveBeenCalled();
      expect(f.staging).not.toHaveBeenCalled();
    },
  );

  it("does no transfer for a verified completed replay", async () => {
    // given: the actual publication decision can verify the exact completion
    const f = transferFixture();
    const publication = publicationFixture(f.command.scope);
    const { command, lookup, port } = publication;
    const first = await publishOfflineCollection(command, lookup, port);
    const stage = createJvmSourceTransferStage(f.port, (claim) =>
      port.stage(claim),
    );

    // when: the same trusted publication is requested again
    const replay = await publishOfflineCollection(command, lookup, {
      ...port,
      async stage(claim) {
        return (
          (await stage(
            claim,
            () => null,
            () => false,
          )) ?? { kind: "unknown" }
        );
      },
    });

    // then: the historical publication is returned without restaging
    expect(first.kind).toBe("published");
    expect(replay).toEqual(first);
    expect(f.read).not.toHaveBeenCalled();
    expect(f.transfer).not.toHaveBeenCalled();
  });

  it("leaves runtime staging to the existing stager without inspecting transfer authority", async () => {
    // given: a genuine runtime installation preview
    const preview = runtimePreview();
    if (preview.kind !== "previewed") throw new Error(preview.kind);
    const runtime = publicationFixture({
      kind: "runtime-release",
      destination: preview.release.path,
      authorityDigest: preview.release.authorityDigest,
      previewDigest: preview.previewId,
      packageDigest: preview.release.packageDigest,
      sourceInventoryDigest: preview.release.inventoryDigest,
    });
    const f = transferFixture();
    const consumeTransfer = vi.fn(() => false);
    const passGrant = vi.fn();
    const stage = createJvmSourceTransferStage(
      f.port,
      (claim, _inspect, grant) => {
        passGrant(grant);
        return runtime.port.stage(claim);
      },
    );

    // when: the shared publisher stages the runtime installation
    const result = await publishOfflineCollection(
      runtime.command,
      runtime.lookup,
      {
        ...runtime.port,
        async stage(claim) {
          return (
            (await stage(claim, () => null, consumeTransfer)) ?? {
              kind: "unknown",
            }
          );
        },
      },
    );

    // then: the JVM port sees no activity
    expect(result.kind).toBe("published");
    expect(passGrant).toHaveBeenCalledExactlyOnceWith(consumeTransfer);
    expect(consumeTransfer).not.toHaveBeenCalled();
    expect(f.read).not.toHaveBeenCalled();
    expect(f.transfer).not.toHaveBeenCalled();
  });

  const changePublication =
    (
      transform: (
        facts: OfflinePublicationObservation,
      ) => OfflinePublicationObservation,
    ) =>
    (facts: JvmSourceTransferFacts) => ({
      ...facts,
      publication: transform(facts.publication),
    });

  it.each([
    ["no observations", () => null],
    [
      "different principal",
      changePublication((p) => ({ ...p, principalId: "other" })),
    ],
    ["revoked approval", changePublication((p) => ({ ...p, approval: null }))],
    [
      "renewed approval",
      changePublication((p) => ({
        ...p,
        approval: { ...p.approval!, expiresAtMs: 5_000 },
      })),
    ],
    [
      "changed limits",
      changePublication((p) => ({
        ...p,
        approval: {
          ...p.approval!,
          limits: { ...p.approval!.limits, maxItems: 99 },
        },
      })),
    ],
    [
      "changed publication revision",
      changePublication((p) => ({
        ...p,
        current: { ...p.current!, revision: 8 },
      })),
    ],
    [
      "changed destination",
      changePublication((p) => ({
        ...p,
        custody: {
          ...p.custody,
          kind: "vacant",
          destination: "/other",
          ownerId: p.principalId,
          rootDigest: digest("1"),
        },
      })),
    ],
    [
      "changed destination root",
      changePublication((p) => ({
        ...p,
        custody: {
          ...p.custody,
          kind: "vacant",
          destination: p.current!.scope.destination,
          ownerId: p.principalId,
          rootDigest: digest("2"),
        },
      })),
    ],
    [
      "unexpected staged state",
      changePublication((p) => ({ ...p, custody: { kind: "unknown" } })),
    ],
    [
      "changed usage",
      changePublication((p) => ({
        ...p,
        current: {
          ...p.current!,
          usage: { ...p.current!.usage, totalBytes: 1 },
        },
      })),
    ],
    [
      "changed current scope",
      changePublication((p) => ({
        ...p,
        current: {
          ...p.current!,
          scope: { ...p.current!.scope, previewDigest: digest("a") },
        },
      })),
    ],
    [
      "stale observation",
      changePublication((p) => ({ ...p, observedAtMs: p.nowMs - 6 })),
    ],
    [
      "future observation",
      changePublication((p) => ({ ...p, observedAtMs: p.nowMs + 1 })),
    ],
    [
      "changed plan",
      (facts) => ({
        ...facts,
        sealedPreview: { ...facts.sealedPreview, planRef: digest("c") },
      }),
    ],
    [
      "changed input revision",
      (facts) => ({
        ...facts,
        sealedPreview: {
          ...facts.sealedPreview,
          inputRevision: "c".repeat(40),
        },
      }),
    ],
    [
      "changed local source facts",
      (facts) => ({
        ...facts,
        sourceFacts: { ...facts.sourceFacts, blobs: [] },
      }),
    ],
  ] satisfies [
    string,
    (facts: JvmSourceTransferFacts) => JvmSourceTransferFacts | null,
  ][])("holds the claim before a send with %s", async (_name, update) => {
    // given: admission saw the approved preview and fresh staging sees one changed fact
    const f = transferFixture();
    f.change(update);

    // when: the winning publication stage revalidates
    const outcome = await f.publish();

    // then: it retains the claim and never calls transfer or assembly
    expect(outcome).toEqual(held);
    expect(f.state.slot.kind).toBe("claimed");
    expect(f.transfer).not.toHaveBeenCalled();
    expect(f.staging).not.toHaveBeenCalled();
  });

  it.each([
    "previewDigest",
    "authorityDigest",
    "snapshotDigest",
    "collectionDigest",
  ] as const)(
    "recomputes the approved %s before the first send",
    async (field) => {
      // given: the approval and guarded claim agree on a different seal
      const f = transferFixture();
      const scope = {
        ...f.command.scope,
        [field]: digest("c"),
        ...(field === "collectionDigest" && {
          destination: "/private-owner/jvm/" + digest("c"),
        }),
      };
      const initial = f.state.facts;
      f.state.facts = {
        ...initial,
        approval: { ...initial.approval!, scope },
        current: { ...initial.current!, scope },
        custody: {
          kind: "vacant",
          destination: scope.destination,
          ownerId: f.command.ownerId,
          rootDigest: digest("1"),
        },
      };

      // when: the genuine fresh preview is compared under that claim
      const result = await f.publish({ ...f.command, scope });

      // then: no transfer or assembly follows
      expect(result).toEqual(held);
      expect(f.transfer).not.toHaveBeenCalled();
      expect(f.staging).not.toHaveBeenCalled();
    },
  );

  it.each([
    [vendorPrefix + "extra/", "segment"],
    [vendorPrefix.slice(0, -1), "boundary"],
    ["https://downloads.vendor.com:8443/releases/", "port"],
    ["https://vendor.com/releases/", "host"],
    ["http://downloads.vendor.com/releases/", "scheme"],
    [vendorPrefix + "?query", "query"],
    ["https://downloads.vendor.com/relea/", "partial path"],
  ])(
    "holds all work when the reviewed vendor differs by %s (%s)",
    async (prefix) => {
      // given: only the second missing blob's repository has a complete independent prefix
      const f = transferFixture();
      f.port.allowedSourcePrefixes = [mavenPrefix, prefix];

      // when: both missing sources are validated before the first transfer
      const result = await f.publish();

      // then: neither source is sent
      expect(result).toEqual(held);
      expect(f.transfer).not.toHaveBeenCalled();
      expect(f.staging).not.toHaveBeenCalled();
    },
  );

  it("holds the claim if a later blob is off the independently allowed path", async () => {
    // given: the first item is allowed and the later item's reviewed Maven URL is outside policy
    const f = transferFixture();
    f.port.allowedSourcePrefixes = [vendorPrefix, mavenPrefix + "another/"];

    // when: the initial collection is admitted
    expect(await f.publish()).toEqual(held);

    // then: even the first permitted URL has not been used
    expect(f.transfer).not.toHaveBeenCalled();
  });

  it("holds on ambiguous overlapping matches", async () => {
    // given: two prefixes grant authority over the same vendor path
    const f = transferFixture();
    f.port.allowedSourcePrefixes = [
      mavenPrefix,
      vendorPrefix,
      vendorPrefix + "temurin/",
    ];

    // when: the stage cannot map the blob to one independent prefix
    expect(await f.publish()).toEqual(held);

    // then: no request was admitted
    expect(f.transfer).not.toHaveBeenCalled();
  });

  it.each([
    "approval",
    "input revision",
    "missing set",
    "claim",
    "destination",
    "clock",
    "cancellation",
  ] as const)(
    "holds the original attempt if %s moves between blobs",
    async (change) => {
      // given: the first transfer starts from valid authority
      const f = transferFixture();
      f.transfer.mockImplementationOnce(async ({ digest, bytes }) => {
        if (change === "approval") {
          f.change(changePublication((p) => ({ ...p, approval: null })));
        } else if (change === "input revision") {
          f.source.trusted.project.inputRevision = "c".repeat(40);
        } else if (change === "missing set") {
          f.source.trusted.blobs = f.source.observations;
        } else if (change === "claim") {
          f.inspect.mockReturnValueOnce(null);
        } else if (change === "destination") {
          f.change(
            changePublication((p) => ({ ...p, custody: { kind: "unsafe" } })),
          );
        } else if (change === "clock") {
          f.time.nowMs = 999;
        } else {
          f.abort.abort();
        }
        return { kind: "verified", digest, bytes };
      });

      // when: it finishes and the stage would advance to the next item
      const result = await f.publish();

      // then: no second transfer, retry, assembly or publication occurs
      expect(result).toEqual(held);
      expect(f.state.slot.kind).toBe("claimed");
      expect(f.transfer).toHaveBeenCalledTimes(1);
      expect(f.staging).not.toHaveBeenCalled();
      expect(f.publishAtomically).not.toHaveBeenCalled();
      expect(await f.publish()).toMatchObject({ reason: "claim-already-held" });
      expect(f.transfer).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["ambiguous", "throw", "digest", "length", "expired"] as const)(
    "does not retry or continue after a %s transfer result",
    async (failure) => {
      // given: the first effect cannot produce timely matching evidence
      const f = transferFixture();
      f.transfer.mockImplementationOnce(async ({ digest: expected, bytes }) => {
        switch (failure) {
          case "ambiguous":
            return { kind: "unknown" };
          case "throw":
            throw new Error("private adapter details");
          case "digest":
            return { kind: "verified", digest: digest("f"), bytes };
          case "length":
            return { kind: "verified", digest: expected, bytes: bytes + 1 };
          case "expired":
            f.time.nowMs = 2_000;
            return { kind: "verified", digest: expected, bytes };
        }
      });

      // when: the domain receives that result under a live claim
      expect(await f.publish()).toEqual(held);

      // then: no sensitive exception or evidence leaves the unconfirmed stage
      expect(f.transfer).toHaveBeenCalledTimes(1);
      expect(f.staging).not.toHaveBeenCalled();
    },
  );
});
