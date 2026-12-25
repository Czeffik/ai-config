import { expect, it } from "vitest";
import {
  effectKey,
  recordEffect,
  type EffectReservation,
} from "../../../src/domain/coordination/effects.js";
import {
  recordOrdinaryCheck,
  reserveOrdinaryCheck,
} from "../../../src/domain/coordination/ordinary-checks.js";
import { machineReceipt } from "../../../src/domain/evidence.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import { reserveEffect } from "../../../src/infrastructure/sqlite/effects.js";
import { fixture } from "../../unit/coordination/ordinary-check-fixtures.js";
import { temporaryHome } from "./fixtures.js";

it("stores a stopped check and mandatory stage failure with the exact attempt and observation", async () => {
  // given: an independently verified earlier card chain and ordinary stage subject
  using temp = temporaryHome();
  using store = openSqliteRunner(temp.home);
  using seed = openStorage(temp.home);
  const f = fixture("stage");
  const {
    state,
    version,
    phase,
    refEffect: _ref,
    checkerEffect: _checker,
    liveRole: _role,
    ...view
  } = f.run();
  expect(
    seed.write((tx) => {
      tx.insert("run", [f.owner.runId], {
        state,
        version,
        phase,
        sessionsStarted: 3,
        spentUsd: "0",
      });
      tx.insert("ordinary-subject", [f.owner.runId, f.owner.planRef], view);
      tx.insert("links", [f.owner.runId, f.owner.planRef], view.links);
      tx.insert("authority", [f.owner.runId, f.authority.proofId], f.authority);
      for (const link of view.links)
        tx.insert("integration", [link.id], f.port.integration!(link.id));
    }),
  ).toBe("recorded");
  const session = store.claimSupervisor(f.owner.runId, null)!;
  const s = store.run(session);
  const command = f.request("stage-attempt");
  const reserved = await reserveOrdinaryCheck(
    command,
    f.digest,
    s.ordinary.port,
  );
  expect(reserved.kind).toBe("reserved");
  if (reserved.kind !== "reserved")
    throw Error("Missing durable checker reservation");
  const authority = {
    owner: f.owner,
    reservationId: reserved.effect.id,
    executor: "checker",
    leaseId: "lease",
    until: 10,
  };
  expect(s.effects.authorize(authority)).toBe("recorded");
  const facts = s.effects.facts(reserved.effect.id)!;
  const action = {
    kind: "start" as const,
    expectedVersion: facts.version,
    reservation: reserved.effect,
    observation: null,
    authority,
    now: 1,
  };
  expect(await recordEffect(action, facts, s.effects.port)).toMatchObject({
    kind: "started",
  });
  expect(await recordEffect(action, facts, s.effects.port)).toMatchObject({
    kind: "rejected",
  });
  const now = store.readRun(f.owner.runId)!.version;
  const recipe = reserved.attempt.recipe;
  const execution = {
    id: "checker-exit",
    attemptId: reserved.attempt.id,
    subject: reserved.attempt.subject,
    effectGeneration: now,
    startedVersion: now,
    observedVersion: now,
    receipt: machineReceipt.parse({
      version: 1,
      kind: "check",
      id: "stage-check-failure",
      runId: f.owner.runId,
      planRef: f.owner.planRef,
      scope: "stage",
      recipeId: recipe.recipeId,
      attemptId: reserved.attempt.id,
      candidate: reserved.attempt.subject.tree,
      checkerDigest: reserved.attempt.checker.digest,
      imageId: reserved.attempt.checker.imageId,
      checkId: recipe.name,
      argv: recipe.argv,
      assertions: recipe.assertions,
      observedExitCode: 1,
      observedDigest: null,
      passed: false,
    }),
  };
  expect(
    s.ordinary.observeExecution({ ...execution, effectGeneration: now - 1 }),
  ).toBe("conflict");
  expect(s.ordinary.observeExecution(execution)).toBe("recorded");
  // when: the independently observed failure is recorded and the adapter is reopened
  const complete = {
    owner: f.owner,
    expectedVersion: now,
    attemptId: reserved.attempt.id,
    observationId: execution.id,
    eventId: "stage-check-finished",
  };
  expect(await recordOrdinaryCheck(complete, s.ordinary.port)).toMatchObject({
    kind: "recorded",
    disposition: "paused",
  });
  using reopened = openSqliteRunner(temp.home);
  const current = reopened.run(session);
  // then: the full receipt, original failed gate and observed slot survive together
  expect(
    current.ordinary.port.ordinaryCheckRecord(reserved.attempt.id)?.execution,
  ).toEqual(execution);
  expect(current.ordinary.port.ordinaryRun(f.owner)).toMatchObject({
    phase: "paused",
    checkerEffect: null,
  });
  expect(current.effects.effect(reserved.effect.id)?.state).toBe("observed");
  expect(
    await recordOrdinaryCheck(complete, current.ordinary.port),
  ).toMatchObject({ kind: "duplicate" });
});

it("retains the original observed sync absence when a forward repin admits a successor", async () => {
  // given: an interrupted ref-update reservation and its independently inspected absence
  using temp = temporaryHome();
  using store = openSqliteRunner(temp.home);
  using seed = openStorage(temp.home);
  const f = fixture("stage");
  const { state, version, phase } = f.run();
  const taskRef = `refs/heads/${f.subject.ref}`;
  const makeReservation = (
    id: string,
    generation: number,
    mainTip: string,
  ): EffectReservation => {
    const binding = {
      repository: f.owner.repository,
      taskRef,
      taskHead: f.subject.head,
      mainRef: "refs/heads/main",
      mainTip,
      targetPinId: `pin-${id}`,
      previewId: `preview-${id}`,
    };
    const tree = f.subject.tree;
    return {
      id,
      owner: f.owner,
      expectedVersion: generation,
      target: {
        kind: "sync",
        binding,
        update: {
          ref: taskRef,
          commit: "f".repeat(40),
          tree,
          parents: [f.subject.head, mainTip],
          mainTip,
        },
        stageReview: {
          subject: {
            owner: f.owner,
            binding,
            tree,
            phase: "pre-sync",
            sourceId: binding.previewId,
            generation,
          },
          checks: [],
        },
      },
    };
  };
  const original = makeReservation("original", version - 2, "1".repeat(40));
  const absent = {
    id: "verified-absence",
    reservationId: original.id,
    owner: f.owner,
    target: original.target,
    status: "absent" as const,
  };
  expect(
    seed.write((tx) => {
      tx.insert("run", [f.owner.runId], {
        state,
        version,
        phase,
        sessionsStarted: 1,
        spentUsd: "0",
      });
      tx.insert("effect", [original.id], {
        reservation: original,
        state: "executing",
      });
      tx.insert("effect-key", effectKey(original), original.id);
      tx.insert("effect-start", [original.id], version);
    }),
  ).toBe("recorded");
  const supervisor = store.claimSupervisor(f.owner.runId, null)!;
  const writer = store.run(supervisor);
  expect(writer.effects.observe(absent)).toBe("recorded");
  expect(
    await recordEffect(
      {
        kind: "recover",
        reservation: original,
        expectedVersion: version,
        observation: absent,
      },
      writer.effects.facts(original.id),
      writer.effects.port,
    ),
  ).toMatchObject({
    kind: "reconciled",
    disposition: "preserve",
    state: "verified-absent",
  });
  const originalSlot = writer.effects.effect(original.id)!;
  const successor = makeReservation("successor", version + 1, "2".repeat(40));
  // when: one CAS updates the same stable slot while preserving the original ID
  expect(seed.write((tx) => reserveEffect(tx, successor, originalSlot))).toBe(
    "recorded",
  );
  expect(
    seed.write((tx) =>
      reserveEffect(tx, { ...successor, id: "stale" }, originalSlot),
    ),
  ).toBe("conflict");
  // then: reopening returns both distinct reservations and the first observation
  using opened = openSqliteRunner(temp.home);
  const effects = opened.run(supervisor).effects;
  expect(effects.active(effectKey(original))).toMatchObject({
    reservation: successor,
    state: "reserved",
  });
  expect(effects.effect(original.id)).toEqual(originalSlot);
  expect(effects.observation(absent.id)).toEqual(absent);
});
