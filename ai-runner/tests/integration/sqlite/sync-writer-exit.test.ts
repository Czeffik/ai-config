import { expect, it } from "vitest";
import type { EffectReservation } from "../../../src/domain/coordination/effects.js";
import { snapshot } from "../../../src/domain/coordination/identity.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { syncWriterExit } from "../../../src/infrastructure/sqlite/sync.js";
import { fixture } from "../../unit/coordination/ordinary-check-fixtures.js";
import { temporaryHome } from "./fixtures.js";

const { owner, subject } = fixture("stage");
const { tree, generation } = subject;
const binding = {
  repository: owner.repository,
  taskRef: `refs/heads/${subject.ref}`,
  taskHead: subject.head,
  mainRef: "refs/heads/main",
  mainTip: "1".repeat(40),
  previewId: "preview",
  targetPinId: "pin",
};
const reservation = snapshot({
  id: "sync-effect",
  owner,
  expectedVersion: 10,
  target: {
    kind: "sync",
    binding,
    update: {
      ref: binding.taskRef,
      commit: "f".repeat(40),
      tree,
      parents: [binding.taskHead, binding.mainTip],
      mainTip: binding.mainTip,
    },
    stageReview: {
      subject: {
        owner,
        binding,
        tree,
        phase: "pre-sync",
        sourceId: binding.previewId,
        generation,
      },
      checks: [],
    },
  },
} satisfies EffectReservation);

const startedVersion = 12;
const stopped = {
  kind: "stopped-absent",
  reservation,
  startedVersion,
} as const;
const observedMain = "3".repeat(40);
const rejectedMain = "2".repeat(40);
type WriterExit = NonNullable<ReturnType<typeof syncWriterExit>>;
const beforeWrite: WriterExit = {
  ...stopped,
  advance: { observedMain, rejectedMain: null },
};
const afterRejection: WriterExit = {
  ...stopped,
  advance: { observedMain, rejectedMain },
};
const stale = { ...reservation, expectedVersion: 9 };

it.each([
  {
    name: "recognizes an executed writer",
    marker: reservation,
    expected: { kind: "executed" },
  },
  {
    name: "retains the observed tip before materialization",
    marker: beforeWrite,
    expected: beforeWrite,
  },
  {
    name: "retains both tips after a rejected comparison",
    marker: afterRejection,
    expected: afterRejection,
  },
  {
    name: "rejects a stopped writer without lineage",
    marker: stopped,
    expected: null,
  },
  {
    name: "requires an explicit rejected tip or null",
    marker: { ...stopped, advance: { observedMain } },
    expected: null,
  },
  {
    name: "requires the observed tip",
    marker: { ...stopped, advance: { rejectedMain } },
    expected: null,
  },
  {
    name: "rejects a malformed observed tip",
    marker: { ...stopped, advance: { observedMain: "invalid", rejectedMain } },
    expected: null,
  },
  {
    name: "rejects a malformed rejected tip",
    marker: { ...stopped, advance: { observedMain, rejectedMain: "invalid" } },
    expected: null,
  },
  {
    name: "rejects execution for a stale reservation",
    marker: stale,
    expected: null,
  },
  {
    name: "rejects absence for a stale reservation",
    marker: { ...afterRejection, reservation: stale },
    expected: null,
  },
  {
    name: "rejects absence for another start",
    marker: { ...afterRejection, startedVersion: 13 },
    expected: null,
  },
  {
    name: "rejects absence without a recorded start",
    marker: afterRejection,
    start: null,
    expected: null,
  },
  {
    name: "rejects a matching but non-integer start",
    marker: { ...afterRejection, startedVersion: 12.5 },
    start: 12.5,
    expected: null,
  },
  {
    name: "rejects legacy split absence even with an exact reservation",
    marker: reservation,
    legacy: true,
    expected: null,
  },
])(
  "sync writer exit $name",
  ({ marker, legacy, start = startedVersion, expected }) => {
    // given: the writer's durable exit evidence and any recorded start
    using temp = temporaryHome();
    using store = openStorage(temp.home);
    const key = [reservation.id];
    expect(
      store.write((tx) => {
        if (start !== null) tx.insert("effect-start", key, start);
        tx.insert("sync-ref-writer-exited", key, marker);
        if (legacy)
          tx.insert("sync-ref-writer-main-advanced", key, reservation);
      }),
    ).toBe("recorded");

    // when: recovery reads the checkpoint for this reservation
    const exit = store.inspect((tx) => syncWriterExit(tx, reservation));

    // then: only a verified exit can supply evidence for reconciliation
    expect(exit).toStrictEqual(expected);
  },
);
