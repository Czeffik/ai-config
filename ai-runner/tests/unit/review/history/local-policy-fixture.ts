import type { Check, Files, Ports } from "../../../../src/domain/local.js";
import type { HistoryCheckpoint } from "../../../../src/domain/review/history/checkpoints.js";
import type { LocalHistoryPorts } from "../../../../src/domain/review/history/workflow.js";
import { initialFiles, localFixture, passing } from "../../local-fixture.js";
import { pin, sha256 } from "./snapshot-fixture.js";

export function localHistoryFixture(
  steps: readonly unknown[],
  options: { files?: Files; baselineCheck?: Check } = {},
) {
  const baseline = options.files ?? initialFiles;
  const fixture = localFixture(steps, { files: baseline, approve: false });
  const identity = { runId: "local-policy-unit", pin };
  const initial = { sequence: 0, digest: "0".repeat(64) };
  let checkpoint: HistoryCheckpoint = {
    identity,
    cursor: initial,
    records: [],
    snapshots: [],
    pending: [],
  };
  const history: LocalHistoryPorts = {
    identity,
    initial,
    image: `sha256:${"a".repeat(64)}`,
    sha256,
    diff: ({ before, after }) => ({
      beforeStart: 0,
      beforeEnd: before.length,
      afterStart: 0,
      afterEnd: after.length,
    }),
    observe: () => ({
      kind: "observed",
      pin,
      status: [],
      files: Object.entries(fixture.ports.read()).map(([path, content]) => ({
        path,
        tracked: Object.hasOwn(baseline, path),
        mode: 0o644,
        content,
      })),
    }),
    utc: () => "2026-03-01T10:00:00.000Z",
    requested: () => null,
    usageKnown: () => null,
    baselineCheck: () => options.baselineCheck ?? passing,
    store: {
      read: (expected) =>
        expected.sequence === checkpoint.cursor.sequence &&
        expected.digest === checkpoint.cursor.digest
          ? { kind: "verified", checkpoint }
          : { kind: "refused", reason: "stale-cursor" },
      append: (expected, event, snapshot) => {
        if (
          expected.sequence !== checkpoint.cursor.sequence ||
          expected.digest !== checkpoint.cursor.digest
        )
          return { kind: "refused", reason: "stale-cursor" };
        const sequence = expected.sequence + 1;
        checkpoint = {
          ...checkpoint,
          cursor: { sequence, digest: sequence.toString(16).padStart(64, "0") },
          records: [...checkpoint.records, { sequence, event }],
          snapshots:
            snapshot &&
            !checkpoint.snapshots.some(({ ref }) => ref === snapshot.ref)
              ? [...checkpoint.snapshots, snapshot]
              : checkpoint.snapshots,
        };
        return { kind: "saved", checkpoint };
      },
    },
  };
  const approvalRefs: (string | undefined)[] = [];
  const ports = {
    ...fixture.ports,
    history,
    approve: async (plan, _presentation, historyRef) => {
      approvalRefs.push(historyRef);
      return fixture.ports.approve(plan);
    },
  } satisfies Ports;
  return { ...fixture, ports, approvalRefs, checkpoint: () => checkpoint };
}
