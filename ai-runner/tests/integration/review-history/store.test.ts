import { spawnSync } from "node:child_process";
import {
  chmodSync,
  linkSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import type {
  HistoryEvent,
  HistoryIdentity,
} from "../../../src/domain/review/history/checkpoints.js";
import { createSnapshot } from "../../../src/domain/review/history/snapshots.js";
import { sha256 } from "../../../src/infrastructure/review-history/diff.js";
import {
  createReviewHistory,
  inspectReviewHistory,
} from "../../../src/infrastructure/review-history/store.js";
import {
  codeBaselineInput,
  observedSnapshot,
  seedReviewedPlan,
  timelineFixture,
} from "../../fixtures/review-history/timeline.js";
import {
  historyFixture,
  runId,
  snapshotInput,
  source,
  utc,
} from "../../fixtures/review-history/workspace.js";

const filename = "review-history.json";
const event = { key: "baseline", utc, phase: "plan", round: 0 } as const;
const intent: HistoryEvent = {
  ...event,
  key: "edit-start",
  phase: "code",
  round: 1,
  kind: "edit-intent",
  editId: "edit-1",
  candidateRef: `sha256:${"a".repeat(64)}`,
  paths: ["src/Counter.java"],
};
const stop: HistoryEvent = {
  ...event,
  key: "stopped",
  kind: "stopped",
  reason: "The run ended before the next observation.",
  possiblePaths: [],
};

function prepared(fixture: ReturnType<typeof historyFixture>) {
  const observed = fixture.workspace.historyObservation();
  if (observed.kind !== "observed") throw Error("Missing fixture pin");
  const identity: HistoryIdentity = { runId, pin: observed.pin };
  const initialSnapshot = createSnapshot(
    snapshotInput(observed.pin, observed.files),
    sha256,
  );
  if (initialSnapshot.kind !== "snapshot")
    throw Error("Missing fixture baseline");
  const snapshot = initialSnapshot.snapshot;
  const saved: HistoryEvent = {
    ...event,
    kind: "snapshot",
    candidateRef: snapshot.ref,
  };
  return { identity, saved, snapshot };
}

function opened(report: string, identity: HistoryIdentity) {
  const created = createReviewHistory(report, identity);
  expect(created.kind).toBe("created");
  if (created.kind !== "created") throw Error("History test setup failed");
  return created;
}

test("atomically retains exact rejected and revised plans under one run identity", (context) => {
  // Given a pinned clean checkout and its private report directory
  const fixture = historyFixture(context);
  const timeline = timelineFixture(fixture);
  const baseline = observedSnapshot(timeline.base);
  timeline.draft(baseline, 0);
  const first = observedSnapshot({
    ...timeline.base,
    baselineRef: baseline.ref,
    plan: { tasks: ["second", "first"] },
  });
  timeline.draft(first, 1);
  const rejected = timeline.reviewed({
    candidate: first,
    round: 1,
    earlier: [],
    check: null,
    findings: [
      {
        priority: "must-fix",
        location: "plan.json",
        issue: "Task order is backwards",
        fix: "Reverse task order",
      },
    ],
  });

  // When the new draft is saved against the exact rejected version
  const revised = observedSnapshot({
    ...timeline.base,
    baselineRef: baseline.ref,
    parentRef: first.ref,
    plan: { tasks: ["first", "second"] },
  });
  timeline.draft(revised, 2);
  const current = timeline.read();
  if (current.kind !== "verified") throw Error(current.reason);

  // Then inspection recovers both drafts and preserves owner-only permissions
  const recovered = inspectReviewHistory(
    fixture.report,
    timeline.identity,
    current.checkpoint.cursor,
  );
  expect(recovered).toMatchObject({
    kind: "verified",
    checkpoint: {
      snapshots: [baseline, first, revised],
      pending: [],
      records: expect.arrayContaining([
        expect.objectContaining({
          event: expect.objectContaining({ review: rejected }),
        }),
      ]),
    },
  });
  expect(first.ref).not.toBe(revised.ref);
  expect(statSync(fixture.report).mode & 0o777).toBe(0o700);
  expect(statSync(join(fixture.report, filename)).mode & 0o777).toBe(0o600);
  expect(createReviewHistory(fixture.report, timeline.identity)).toEqual({
    kind: "refused",
    reason: "history-already-exists",
  });
});

test("deduplicates the exact phase write and rejects conflicting or stale repetitions", (context) => {
  // Given one committed baseline checkpoint
  const fixture = historyFixture(context);
  const { identity, saved, snapshot } = prepared(fixture);
  const { initial, store } = opened(fixture.report, identity);
  const before = store.append(initial, saved, snapshot);
  if (before.kind !== "saved") throw Error("Missing baseline checkpoint");
  const replay = store.append(initial, saved, snapshot);
  const changed = store.append(
    before.checkpoint.cursor,
    { ...saved, utc: "2026-03-01T10:00:01.000Z" },
    snapshot,
  );
  const stale = store.append(initial, stop);

  // Then the same key and payload is idempotent and every refusal leaves the cursor unchanged
  expect(replay).toEqual({ kind: "duplicate", checkpoint: before.checkpoint });
  expect(changed).toEqual({ kind: "refused", reason: "conflicting-event" });
  expect(stale).toEqual({ kind: "refused", reason: "stale-cursor" });
  expect(store.read(before.checkpoint.cursor)).toEqual({
    kind: "verified",
    checkpoint: before.checkpoint,
  });
});

test("refuses a restored older checkpoint and foreign run or checkout", (context) => {
  // Given two verified checkpoints in one run and a separate private report root
  const fixture = historyFixture(context);
  const other = historyFixture(context);
  const { identity } = prepared(fixture);
  const { initial, store } = opened(fixture.report, identity);
  const file = join(fixture.report, filename);
  const older = readFileSync(file);
  const next = store.append(initial, stop);
  if (next.kind !== "saved") throw Error("Missing latest checkpoint");
  opened(other.report, prepared(other).identity);

  // When reading with a foreign identity or restoring the previously valid bytes
  expect(
    inspectReviewHistory(fixture.report, { ...identity, runId: "foreign-run" }),
  ).toEqual({ kind: "refused", reason: "history-identity-mismatch" });
  expect(
    inspectReviewHistory(fixture.report, {
      ...identity,
      pin: { ...identity.pin, branch: "refs/heads/foreign" },
    }),
  ).toEqual({ kind: "refused", reason: "history-identity-mismatch" });
  expect(
    inspectReviewHistory(other.report, { ...identity, runId: "foreign-run" }),
  ).toEqual({ kind: "refused", reason: "history-identity-mismatch" });
  writeFileSync(file, older);

  // Then the latest witnessed cursor exposes the rollback and cannot be advanced
  expect(store.read(next.checkpoint.cursor)).toEqual({
    kind: "refused",
    reason: "stale-cursor",
  });
  expect(store.append(next.checkpoint.cursor, intent)).toEqual({
    kind: "refused",
    reason: "stale-cursor",
  });
});

test.for(["malformed", "gap", "missing", "wrong-mode", "hard-link", "symlink"])(
  "fails closed on %s storage",
  (damage, context) => {
    // Given a valid phase boundary and its verified cursor
    const fixture = historyFixture(context);
    const { identity } = prepared(fixture);
    const { initial, store } = opened(fixture.report, identity);
    const committed = store.append(initial, stop);
    if (committed.kind !== "saved")
      throw Error("Missing damaged checkpoint fixture");
    const file = join(fixture.report, filename);
    const contents = readFileSync(file, "utf8");

    // When another actor damages or aliases the stored record
    if (damage === "malformed") writeFileSync(file, "{");
    if (damage === "gap") {
      const damaged = JSON.parse(contents);
      expect(damaged.cursor).toEqual(committed.checkpoint.cursor);
      expect(damaged.records[0].sequence).toBe(1);
      damaged.records[0].sequence = 2;
      writeFileSync(file, JSON.stringify(damaged));
      expect(store.read(committed.checkpoint.cursor)).toEqual({
        kind: "refused",
        reason: "history-corrupt",
      });
    }
    if (damage === "wrong-mode") chmodSync(file, 0o644);
    if (damage === "hard-link")
      linkSync(file, join(fixture.root, "linked.json"));
    if (damage === "missing" || damage === "symlink") unlinkSync(file);
    if (damage === "symlink") {
      const foreign = join(fixture.root, "foreign.json");
      writeFileSync(foreign, contents, { mode: 0o600 });
      symlinkSync(foreign, file);
    }

    // Then neither a read nor an append accepts the damaged evidence
    expect(store.read(committed.checkpoint.cursor).kind).toBe("refused");
    expect(store.append(committed.checkpoint.cursor, intent).kind).toBe(
      "refused",
    );
  },
);

test("contains writer collisions and failed phase writes without changing the last checkpoint", (context) => {
  // Given a valid private history and a writer holding the lock
  const fixture = historyFixture(context);
  const { identity } = prepared(fixture);
  const { initial, store } = opened(fixture.report, identity);
  const lock = join(fixture.report, ".review-history.lock");
  const staging = join(fixture.report, ".review-history-next");
  writeFileSync(lock, "other writer", { mode: 0o600 });

  // When another writer collides and a later exclusive staging open fails
  expect(store.append(initial, stop)).toEqual({
    kind: "refused",
    reason: "history-writer-busy",
  });
  expect(readFileSync(lock, "utf8")).toBe("other writer");
  unlinkSync(lock);
  mkdirSync(staging, { mode: 0o700 });
  expect(store.append(initial, stop)).toEqual({
    kind: "refused",
    reason: "history-write-unverified",
  });

  // Then the preserved checkpoint has no fabricated phase completion
  expect(store.read(initial)).toMatchObject({
    kind: "verified",
    checkpoint: { cursor: initial, records: [] },
  });
  expect(statSync(staging).isDirectory()).toBe(true);
});

test("refuses unsafe evidence, unsupported fields, paths and report directories", (context) => {
  // Given an owner-only report and a real Git baseline
  const fixture = historyFixture(context);
  const { identity, snapshot, saved } = prepared(fixture);
  const { initial, store } = opened(fixture.report, identity);
  const unsafe = `ghp_${"a".repeat(36)}`;
  const alternate = join(fixture.root, "public-report");
  mkdirSync(alternate, { mode: 0o755 });

  // When inputs include a credential, raw transcript, unsafe path or unsupported snapshot bytes
  expect(store.append(initial, { ...stop, reason: unsafe })).toEqual({
    kind: "refused",
    reason: "unsafe-evidence",
  });
  expect(
    store.append(initial, Object.assign({}, stop, { transcript: "raw text" }))
      .kind,
  ).toBe("refused");
  expect(
    store.append(initial, { ...intent, paths: ["../escape.java"] }).kind,
  ).toBe("refused");
  expect(
    store.append(initial, saved, {
      ...snapshot,
      files: [{ ...snapshot.files[0]!, content: "unsupported\0value" }],
    }).kind,
  ).toBe("refused");
  expect(createReviewHistory(alternate, identity).kind).toBe("refused");

  // Then nothing unsafe was captured even temporarily in the checkpoint
  expect(store.read(initial)).toMatchObject({
    kind: "verified",
    checkpoint: { records: [], snapshots: [] },
  });
  expect(readFileSync(join(fixture.report, filename), "utf8")).not.toContain(
    unsafe,
  );
});

test.for(["before-phase", "after-phase", "uncertain-edit"])(
  "inspects the last checkpoint after process interruption at %s",
  (interruption, context) => {
    // Given a disposable Git checkout and a real process writing the private store
    const fixture = historyFixture(context);
    const { identity } = prepared(fixture);
    const child = fileURLToPath(
      new URL("../../fixtures/review-history/interrupt.mjs", import.meta.url),
    );
    const resolveTypescript = fileURLToPath(
      new URL("../sqlite/resolve-typescript.mjs", import.meta.url),
    );

    const seed =
      interruption === "uncertain-edit"
        ? (() => {
            const report = join(fixture.root, "seed");
            mkdirSync(report, { mode: 0o700 });
            const timeline = timelineFixture({ ...fixture, report });
            const plan = seedReviewedPlan(timeline);
            const code = observedSnapshot(codeBaselineInput(timeline, plan));
            timeline.draft(code, 0);
            const saved = timeline.read();
            if (saved.kind !== "verified") throw Error(saved.reason);
            return {
              checkpoint: saved.checkpoint,
              intent: { ...intent, candidateRef: code.ref },
            };
          })()
        : null;

    // When it dies abruptly before or after a checkpoint or during an unconfirmed edit
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        resolveTypescript,
        child,
        fixture.repo,
        fixture.report,
        JSON.stringify(identity),
        interruption,
        JSON.stringify(seed),
      ],
      { encoding: "utf8", timeout: 5_000 },
    );
    expect(result.signal, result.stderr).toBe("SIGKILL");
    const cursor = JSON.parse(result.stdout);
    const recovered = inspectReviewHistory(fixture.report, identity, cursor);

    // Then the last verified record is display evidence and any possible edit remains pending
    expect(recovered.kind).toBe("verified");
    if (recovered.kind !== "verified") return;
    expect(recovered.checkpoint.records).toHaveLength(
      interruption === "before-phase"
        ? 0
        : (seed?.checkpoint.records.length ?? 0) + 1,
    );
    expect(recovered.checkpoint.pending).toEqual(seed ? [seed.intent] : []);
    expect(createReviewHistory(fixture.report, identity).kind).toBe("refused");
    expect(readFileSync(join(fixture.repo, fixture.production), "utf8")).toBe(
      interruption === "uncertain-edit"
        ? source.replace("return 1", "return 2")
        : source,
    );
    expect(fixture.git("diff", "--cached")).toBe("");
  },
);
