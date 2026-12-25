import {
  decideEffect,
  recordEffect,
} from "../../../src/domain/coordination/effects.js";
import { newStageCheckGate } from "../../../src/domain/conflicts/checks.js";
import { expect, it } from "vitest";
import {
  ordinaryCheckProof,
  recordOrdinaryCheck,
  reserveOrdinaryCheck,
  type OrdinaryRetryDecision,
} from "../../../src/domain/coordination/ordinary-checks.js";
import { fixture } from "./ordinary-check-fixtures.js";

it("checks a registered stopped card at its exact candidate and records a real failure once", async () => {
  // given: an approved ordinary card with independently observed role and checkout
  const f = fixture("card");
  const request = f.request("card-check");

  // when: the role is live, uncertain, foreign or its checkout evidence is stale
  for (const status of ["running", "uncertain"] as const) {
    f.setStopped(status);
    expect((await reserveOrdinaryCheck(request, f.digest, f.port)).kind).toBe(
      "rejected",
    );
  }
  f.setStopped("stopped");
  f.setClaim({ ...f.claim!, planRef: "foreign" });
  expect((await reserveOrdinaryCheck(request, f.digest, f.port)).kind).toBe(
    "rejected",
  );
  f.setClaim({ ...f.claim!, generation: f.claim!.generation + 1 });
  expect((await reserveOrdinaryCheck(request, f.digest, f.port)).kind).toBe(
    "rejected",
  );
  f.setClaim(f.claim);
  for (const subject of [
    { ...f.subject, head: "f".repeat(40) },
    { ...f.subject, tree: "f".repeat(40) },
    { ...f.subject, ref: "wrong-ref" },
  ]) {
    expect(
      (await reserveOrdinaryCheck({ ...request, subject }, f.digest, f.port))
        .kind,
    ).toBe("rejected");
  }
  expect(f.events).toEqual([]);

  // then: only the confirmed stopped role permits one durable reservation
  expect((await reserveOrdinaryCheck(request, f.digest, f.port)).kind).toBe(
    "reserved",
  );
  expect((await reserveOrdinaryCheck(request, f.digest, f.port)).kind).toBe(
    "rejected",
  );
  expect(
    (await reserveOrdinaryCheck(f.request("second-check"), f.digest, f.port))
      .kind,
  ).toBe("rejected");

  // when: an independent observation has the wrong recipe or a fabricated pass
  const completion = await f.observe("card-check", false);
  const observed = f.execution();
  for (const receipt of [
    { ...observed.receipt, recipeId: "wrong-recipe" },
    { ...observed.receipt, attemptId: "wrong-attempt" },
    { ...observed.receipt, passed: true },
  ]) {
    f.changeExecution({ ...observed, receipt });
    expect((await recordOrdinaryCheck(completion, f.port)).kind).toBe(
      "rejected",
    );
  }
  f.changeExecution(observed);
  f.interrupt(true);
  expect((await recordOrdinaryCheck(completion, f.port)).kind).toBe("rejected");
  expect(f.records.size).toBe(0);
  expect(f.gate()?.pending).toHaveLength(1);
  f.interrupt(false);

  // then: the truthful failed observation records once, with no passing proof
  expect(await recordOrdinaryCheck(completion, f.port)).toMatchObject({
    kind: "recorded",
    disposition: "correction",
  });
  expect(await recordOrdinaryCheck(completion, f.port)).toMatchObject({
    kind: "duplicate",
  });
  expect(f.records.get("card-check")?.execution.receipt.passed).toBe(false);
  expect(f.gate()?.current).toEqual([]);
  expect(f.events).toEqual(["reserved-card-check", "recorded-card-check"]);
});

it("pauses an ordinary stage on failure and consumes one current authenticated retry", async () => {
  // given: all card receipts are recorded, sync is disabled and the stage is clean
  const f = fixture("stage");
  expect(
    (await reserveOrdinaryCheck(f.request("initial"), f.digest, f.port)).kind,
  ).toBe("reserved");
  expect(
    await recordOrdinaryCheck(await f.observe("initial", false), f.port),
  ).toMatchObject({ kind: "recorded", disposition: "paused" });
  const failure = f.records.get("initial")!;
  expect(f.gate()?.failures).toHaveLength(1);

  // when: a retry lacks a current authenticated decision for this exact failure
  const proposed = f.request("retry");
  const decision: OrdinaryRetryDecision = {
    id: "owner-decision",
    actor: f.authority.actor,
    proofId: "decision-proof",
    subject: f.subject,
    failureReceiptId: failure.execution.receipt.id,
    attemptId: proposed.attemptId,
    expectedVersion: proposed.expectedVersion,
  };
  expect((await reserveOrdinaryCheck(proposed, f.digest, f.port)).kind).toBe(
    "rejected",
  );
  expect(
    (
      await reserveOrdinaryCheck(
        { ...proposed, retry: decision },
        f.digest,
        f.port,
      )
    ).kind,
  ).toBe("rejected");
  f.setRetry({ ...decision, expectedVersion: decision.expectedVersion - 1 });
  expect(
    (
      await reserveOrdinaryCheck(
        { ...proposed, retry: decision },
        f.digest,
        f.port,
      )
    ).kind,
  ).toBe("rejected");
  f.setRetry({ ...decision, actor: "foreign" });
  expect(
    (
      await reserveOrdinaryCheck(
        { ...proposed, retry: { ...decision, actor: "foreign" } },
        f.digest,
        f.port,
      )
    ).kind,
  ).toBe("rejected");

  // then: exactly one matching attempt is admitted, and the original failure stays durable
  f.setRetry(decision);
  expect(
    (
      await reserveOrdinaryCheck(
        { ...proposed, retry: decision },
        f.digest,
        f.port,
      )
    ).kind,
  ).toBe("reserved");
  expect(
    (
      await reserveOrdinaryCheck(
        { ...f.request("retry-again"), retry: decision },
        f.digest,
        f.port,
      )
    ).kind,
  ).toBe("rejected");
  expect(f.gate()?.current).toEqual([]);
  expect(f.gate()?.failures).toHaveLength(1);
  expect(
    await recordOrdinaryCheck(await f.observe("retry", true), f.port),
  ).toMatchObject({ kind: "recorded", disposition: "passed" });
  expect(f.gate()?.failures).toEqual([]);
  expect(f.gate()?.pending).toEqual([]);
  expect(f.records.get("initial")).toEqual(failure);
  expect(f.events).toEqual([
    "reserved-initial",
    "recorded-initial",
    "reserved-retry",
    "recorded-retry",
  ]);
});

it("waits for all approved recipes and invalidates a pass as soon as its replacement is reserved", async () => {
  // given: two independently approved recipes at the same ordinary stage
  const f = fixture("stage", true);
  expect(
    (await reserveOrdinaryCheck(f.request("first"), f.digest, f.port)).kind,
  ).toBe("reserved");

  // when: only the first recipe passes
  expect(
    await recordOrdinaryCheck(await f.observe("first", true), f.port),
  ).toMatchObject({ disposition: "incomplete" });
  expect(f.run().phase).toBe("implementing");
  expect(
    ordinaryCheckProof(f.owner, f.run().version, f.digest, f.port),
  ).toBeNull();

  // then: review can depend on exact complete receipts only after the second recipe passes
  expect(
    (
      await reserveOrdinaryCheck(
        f.request("second", "stage-extra"),
        f.digest,
        f.port,
      )
    ).kind,
  ).toBe("reserved");
  expect(
    await recordOrdinaryCheck(await f.observe("second", true), f.port),
  ).toMatchObject({ disposition: "passed" });
  expect(f.run().phase).toBe("checked");
  expect(
    ordinaryCheckProof(
      f.owner,
      f.run().version,
      f.digest,
      f.port,
    )?.proof.records.map((record) => record.attempt.id),
  ).toEqual(["first", "second"]);

  // when: a replacement checker is reserved and its observation has yet to arrive
  expect(
    (await reserveOrdinaryCheck(f.request("replacement"), f.digest, f.port))
      .kind,
  ).toBe("reserved");

  // then: the older pass is still historical and cannot fill the pending recipe
  expect(f.records.has("first")).toBe(true);
  expect(f.gate()?.current.map((binding) => binding.attemptId)).toEqual([
    "second",
  ]);
  expect(
    ordinaryCheckProof(f.owner, f.run().version, f.digest, f.port),
  ).toBeNull();
});

it("requires a different current decision after an authorized stage retry also fails", async () => {
  // given: the initial stage check fails
  const f = fixture("stage");
  expect(
    (await reserveOrdinaryCheck(f.request("initial"), f.digest, f.port)).kind,
  ).toBe("reserved");
  expect(
    await recordOrdinaryCheck(await f.observe("initial", false), f.port),
  ).toMatchObject({ disposition: "paused" });

  // when: the first authenticated retry fails again
  const first = f.request("retry-first");
  const decision = {
    id: "first-decision",
    actor: f.authority.actor,
    proofId: "first-proof",
    subject: f.subject,
    failureReceiptId: "receipt-initial",
    attemptId: first.attemptId,
    expectedVersion: first.expectedVersion,
  };
  f.setRetry(decision);
  expect(
    (
      await reserveOrdinaryCheck(
        { ...first, retry: decision },
        f.digest,
        f.port,
      )
    ).kind,
  ).toBe("reserved");
  expect(
    await recordOrdinaryCheck(await f.observe("retry-first", false), f.port),
  ).toMatchObject({ disposition: "paused" });

  // then: a current owner decision naming the old failure cannot act on the newer pause
  const second = f.request("retry-second");
  const oldFailure = {
    ...decision,
    id: "second-decision",
    proofId: "second-proof",
    expectedVersion: second.expectedVersion,
    attemptId: second.attemptId,
  };
  f.setRetry(oldFailure);
  expect(
    (
      await reserveOrdinaryCheck(
        { ...second, retry: oldFailure },
        f.digest,
        f.port,
      )
    ).kind,
  ).toBe("rejected");
  const currentFailure = {
    ...oldFailure,
    failureReceiptId: "receipt-retry-first",
  };
  f.setRetry(currentFailure);
  expect(
    (
      await reserveOrdinaryCheck(
        { ...second, retry: currentFailure },
        f.digest,
        f.port,
      )
    ).kind,
  ).toBe("reserved");
  expect(
    await recordOrdinaryCheck(await f.observe("retry-second", true), f.port),
  ).toMatchObject({ disposition: "passed" });
  expect(f.gate()?.failures).toEqual([]);
  expect(f.records.size).toBe(3);
  expect(f.records.get("initial")?.execution.receipt.passed).toBe(false);
  expect(f.records.get("retry-first")?.execution.receipt.passed).toBe(false);
});

it("resumes remaining recipes when an ordinary stage retry clears the pause", async () => {
  // given: A fails before the checker has run B
  const f = fixture("stage", true);
  await reserveOrdinaryCheck(f.request("failed-A"), f.digest, f.port);
  expect(
    await recordOrdinaryCheck(await f.observe("failed-A", false), f.port),
  ).toMatchObject({ disposition: "paused" });

  // when: A passes on its one authorized retry
  const request = f.request("retry-A");
  const retry = {
    id: "retry-A-decision",
    actor: f.authority.actor,
    proofId: "owner-proof",
    subject: f.subject,
    failureReceiptId: "receipt-failed-A",
    attemptId: request.attemptId,
    expectedVersion: request.expectedVersion,
  };
  f.setRetry(retry);
  expect(
    (await reserveOrdinaryCheck({ ...request, retry }, f.digest, f.port)).kind,
  ).toBe("reserved");
  expect(
    await recordOrdinaryCheck(await f.observe("retry-A", true), f.port),
  ).toMatchObject({ disposition: "incomplete" });
  expect(
    ordinaryCheckProof(f.owner, f.run().version, f.digest, f.port),
  ).toBeNull();

  // then: B can proceed without another owner decision; only its pass makes the stage checked
  expect(
    (
      await reserveOrdinaryCheck(
        f.request("passing-B", "stage-extra"),
        f.digest,
        f.port,
      )
    ).kind,
  ).toBe("reserved");
  expect(
    await recordOrdinaryCheck(await f.observe("passing-B", true), f.port),
  ).toMatchObject({ disposition: "passed" });
  expect(f.run().phase).toBe("checked");
});

it.each(["start-result", "start-absence", "settle"] as const)(
  "a checker %s winner fences the competing transition on the same durable slot",
  async (winner) => {
    // given: a checker reserved durably but no process invocation has been admitted
    const f = fixture("stage");
    const id = "interrupted-checker";
    expect(
      (await reserveOrdinaryCheck(f.request(id), f.digest, f.port)).kind,
    ).toBe("reserved");
    expect(
      (await recordOrdinaryCheck(await f.observe(id, true, false), f.port))
        .kind,
    ).toBe("rejected");
    const start = f.startCommand(id);
    const absence = {
      id: "verified-absence",
      reservationId: start.reservation.id,
      owner: f.owner,
      target: start.reservation.target,
      status: "absent" as const,
      effectGeneration: f.slots.get(id)!.generation!,
    };
    f.setEffectObservation(id, absence);
    const before = f.effectFacts(id);
    const settle = {
      ...start,
      kind: "settle-unstarted" as const,
      observation: absence,
    };
    const first = decideEffect(winner !== "settle" ? start : settle, before);
    const competing = decideEffect(
      winner !== "settle" ? settle : start,
      before,
    );
    if (first.kind !== "eligible" || competing.kind !== "eligible")
      throw Error("expected both snapshots eligible");

    // when: both decisions use the same old snapshot and only one CAS wins
    expect(
      (
        await recordEffect(
          winner !== "settle" ? start : settle,
          before,
          f.effectPort,
        )
      ).kind,
    ).toBe(winner !== "settle" ? "started" : "reconciled");
    expect(await f.effectPort.apply(competing.intent)).toBe("conflict");

    // then: absence retires exactly that attempt, while a start requires a real result or reconciliation
    const facts = f.effectFacts(id);
    expect(
      (
        await recordEffect(
          winner !== "settle"
            ? { ...settle, expectedVersion: facts.version }
            : { ...start, expectedVersion: facts.version },
          facts,
          f.effectPort,
        )
      ).kind,
    ).toBe("rejected");
    expect(f.attempts.has(id)).toBe(true);
    if (winner === "settle") {
      expect(f.slots.get(id)?.state).toBe("verified-absent");
      expect(f.gate()?.pending).toEqual([]);
      expect(
        (await reserveOrdinaryCheck(f.request(id), f.digest, f.port)).kind,
      ).toBe("rejected");
      expect(
        (
          await reserveOrdinaryCheck(
            f.request("explicit-new-attempt"),
            f.digest,
            f.port,
          )
        ).kind,
      ).toBe("reserved");
    } else {
      expect(f.slots.get(id)?.state).toBe("executing");
      expect(
        (
          await reserveOrdinaryCheck(
            f.request("blocked-while-executing"),
            f.digest,
            f.port,
          )
        ).kind,
      ).toBe("rejected");
      const refreshed = {
        kind: "recover" as const,
        expectedVersion: f.run().version,
        reservation: start.reservation,
        observation: absence,
      };
      expect(
        await recordEffect(refreshed, f.effectFacts(id), f.effectPort),
      ).toMatchObject({ disposition: "pause", state: "uncertain" });
      expect(f.gate()?.pending).toHaveLength(1);
      const unknown = { ...absence, id: "unknown", status: "unknown" as const };
      f.setEffectObservation(id, unknown);
      expect(
        await recordEffect(
          {
            kind: "recover",
            expectedVersion: f.run().version,
            reservation: start.reservation,
            observation: unknown,
          },
          f.effectFacts(id),
          f.effectPort,
        ),
      ).toMatchObject({ disposition: "pause", state: "uncertain" });
      expect(
        (
          await recordEffect(
            f.startCommand(id),
            f.effectFacts(id),
            f.effectPort,
          )
        ).kind,
      ).toBe("paused");
      expect(
        (
          await reserveOrdinaryCheck(
            f.request("blocked-while-uncertain"),
            f.digest,
            f.port,
          )
        ).kind,
      ).toBe("rejected");
      if (winner === "start-absence") {
        const confirmed = {
          ...absence,
          id: "fresh-absence",
          effectGeneration: f.slots.get(id)!.generation!,
        };
        f.setEffectObservation(id, confirmed);
        expect(
          await recordEffect(
            {
              kind: "recover",
              expectedVersion: f.run().version,
              reservation: start.reservation,
              observation: confirmed,
            },
            f.effectFacts(id),
            f.effectPort,
          ),
        ).toMatchObject({ disposition: "preserve", state: "verified-absent" });
        expect(f.run().checkerEffect).toBeNull();
        expect(f.gate()?.pending).toEqual([]);
        expect(f.records.size).toBe(0);
        expect(
          (
            await reserveOrdinaryCheck(
              f.request("new-after-confirmed-absence"),
              f.digest,
              f.port,
            )
          ).kind,
        ).toBe("reserved");
        return;
      }
      const completion = await f.observe(id, true, false);
      expect(await recordOrdinaryCheck(completion, f.port)).toMatchObject({
        disposition: "passed",
      });
      expect((await recordOrdinaryCheck(completion, f.port)).kind).toBe(
        "duplicate",
      );
      expect(f.records.size).toBe(1);
      expect(f.slots.get(id)?.state).toBe("observed");
    }
  },
);

it("requires authoritative target readiness for opted-in stage checking only", async () => {
  // given: the same approved target sync policy at a card and at the final stage
  const card = fixture("card", false, true);
  const stage = fixture("stage", false, true);

  // when: authoritative target ancestry is missing
  expect(
    (
      await reserveOrdinaryCheck(
        stage.request("unknown-target"),
        stage.digest,
        stage.port,
      )
    ).kind,
  ).toBe("rejected");

  // then: card checking still works before the full delivery chain exists
  expect(
    (
      await reserveOrdinaryCheck(
        card.request("check-card"),
        card.digest,
        card.port,
      )
    ).kind,
  ).toBe("reserved");
});

it.each(["sync", "checker"] as const)(
  "a %s start winner prevents the competing ref or checker effect for the same run",
  async (winner) => {
    // given: an approved opt-in run, a checker and an already verified sync reservation
    const f = fixture("card", false, true);
    const branch = f.targetObservation().branches;
    const binding = { ...branch, targetPinId: null, previewId: "preview" };
    const syncSubject = {
      owner: f.owner,
      binding,
      tree: f.subject.tree,
      phase: "pre-sync" as const,
      sourceId: "preview",
      generation: f.run().version,
    };
    const checks = [
      {
        recipeId: "stage-recipe",
        receiptId: "checked-sync",
        attemptId: "sync-check",
        reservedVersion: 6,
      },
    ];
    f.setSyncFacts({
      sync: binding,
      stageCheckGate: { ...newStageCheckGate(syncSubject), current: checks },
    });
    const sync = {
      id: "sync",
      expectedVersion: f.run().version,
      owner: f.owner,
      target: {
        kind: "sync" as const,
        binding,
        stageReview: { subject: syncSubject, checks },
        update: {
          ref: branch.taskRef,
          commit: "f".repeat(40),
          tree: f.subject.tree,
          parents: [branch.taskHead, branch.mainTip] as const,
          mainTip: branch.mainTip,
        },
      },
    };
    f.reserveEffect(sync);
    expect(
      (await reserveOrdinaryCheck(f.request("checker"), f.digest, f.port)).kind,
    ).toBe("reserved");
    const competing = winner === "sync" ? "checker" : "sync";
    const first = decideEffect(f.startCommand(winner), f.effectFacts(winner));
    const second = decideEffect(
      f.startCommand(competing),
      f.effectFacts(competing),
    );
    if (first.kind !== "eligible" || second.kind !== "eligible")
      throw Error("expected valid starts from competing snapshots");

    // when: each ordering uses the same durable CAS for start
    expect(
      (
        await recordEffect(
          f.startCommand(winner),
          f.effectFacts(winner),
          f.effectPort,
        )
      ).kind,
    ).toBe("started");
    expect(await f.effectPort.apply(second.intent)).toBe("conflict");

    // then: refreshing the losing command cannot escape the current exclusive hold
    expect(
      (
        await recordEffect(
          f.startCommand(competing),
          f.effectFacts(competing),
          f.effectPort,
        )
      ).kind,
    ).toBe("rejected");
    expect(f.slots.get(winner)?.state).toBe("executing");
    expect(f.slots.get(competing)?.state).toBe("reserved");
    expect(f.run().checkerEffect?.attemptId ?? f.run().refEffect?.id).toBe(
      winner,
    );
    if (winner === "sync") {
      expect(
        await recordEffect(
          f.startCommand(sync.id),
          f.effectFacts(sync.id),
          f.effectPort,
        ),
      ).toEqual({ kind: "paused", reason: "effect-uncertain" });
      const unknown = {
        id: "unknown-sync",
        reservationId: sync.id,
        owner: f.owner,
        target: sync.target,
        status: "unknown" as const,
      };
      f.setEffectObservation(sync.id, unknown);
      expect(
        await recordEffect(
          {
            kind: "recover",
            expectedVersion: f.run().version,
            reservation: sync,
            observation: unknown,
          },
          f.effectFacts(sync.id),
          f.effectPort,
        ),
      ).toMatchObject({ state: "uncertain", disposition: "pause" });
      expect(
        await recordEffect(
          f.startCommand(sync.id),
          f.effectFacts(sync.id),
          f.effectPort,
        ),
      ).toEqual({ kind: "paused", reason: "effect-uncertain" });
    }
  },
);
