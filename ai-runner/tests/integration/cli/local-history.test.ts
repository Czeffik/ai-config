import { runCli } from "../../../src/interfaces/cli/cli.js";
import { runLocalWorkflow } from "../../../src/infrastructure/config/local-history.js";
import { WorkspaceError } from "../../../src/infrastructure/config/local-workspace.js";
import { historyText } from "../../../src/interfaces/cli/local-history.js";
import { reviewDiff } from "../../../src/infrastructure/review-history/diff.js";
import {
  codeBaselineInput,
  observedSnapshot,
  seedReviewedPlan,
  timelineFixture,
} from "../../fixtures/review-history/timeline.js";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { captureLocalHistory } from "../../../src/infrastructure/config/local-history.js";
import { privateReports } from "../../../src/infrastructure/review-history/store.js";
import { createSnapshot } from "../../../src/domain/review/history/snapshots.js";
import {
  historyFixture,
  javaImage,
  snapshotInput,
  utc,
} from "../../fixtures/review-history/workspace.js";

test("projects a durable role intent without inventing a completion or exposing baseline files", (context) => {
  // given: an isolated report and a real disposable repository
  const fixture = historyFixture(context);
  const output = privateReports(fixture.report);
  const { history, read } = captureLocalHistory(
    fixture.report,
    fixture.workspace,
    javaImage,
    {
      requested: () => null,
      usageKnown: () => null,
    },
    output,
  );
  const observed = history.observe();
  if (observed.kind !== "observed") throw Error(observed.reason);
  const source = snapshotInput(observed.pin, observed.files);
  const base = {
    ...source,
    scope: { ...source.scope, runId: history.identity.runId },
  };
  const draft = createSnapshot(base, history.sha256);
  if (draft.kind !== "snapshot") throw Error(draft.reason);
  const phase = "plan";
  const path = join(fixture.report, "review-history.txt");

  // when: a baseline snapshot is durable and a role attempt starts
  const first = history.store.append(
    history.initial,
    {
      kind: "snapshot",
      key: "baseline",
      utc,
      phase,
      round: 0,
      candidateRef: draft.snapshot.ref,
    },
    draft.snapshot,
  );
  if (first.kind === "refused") throw Error(first.reason);
  const started = history.store.append(first.checkpoint.cursor, {
    kind: "attempt-started",
    key: "start",
    utc,
    phase,
    round: 0,
    candidateRef: draft.snapshot.ref,
    attemptId: "analysis",
    role: "analyst",
    taskId: "repository",
    requested: null,
  });
  if (started.kind === "refused") throw Error(started.reason);

  // then: inspection links the current cursor and never reports a pending attempt as complete
  const report = readFileSync(path, "utf8");
  expect(report).toContain(started.checkpoint.cursor.digest);
  expect(report).toContain("attempt-started");
  expect(report).toContain("analyst");
  expect(report).toContain("Pending");
  expect(report).not.toContain("attempt-completed");
  expect(report).not.toContain("class Counter");
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(read()).toMatchObject({
    kind: "verified",
    checkpoint: { cursor: started.checkpoint.cursor },
  });
});

test("rejects unsafe output and never follows a linked report destination", (context) => {
  // given: a private output sink and an unrelated file at a linked destination
  const { root, report } = historyFixture(context);
  const target = join(root, "unchanged");
  writeFileSync(target, "before");
  symlinkSync(target, join(report, "changes.patch"));
  const write = privateReports(report);

  // when: publication sees an unsafe payload or an aliased output path
  expect(() => write("summary.txt", "password=synthetic-example")).toThrow();
  expect(() => write("changes.patch", "+ safe delta\n")).toThrow();

  // then: the unsafe output is absent and the unrelated bytes are unchanged
  expect(existsSync(join(report, "summary.txt"))).toBe(false);
  expect(readFileSync(target, "utf8")).toBe("before");
});

test("shows both reviewed references in the real approval question and accepts an empty decline", () => {
  // given: an isolated process at the existing interactive boundary
  const historyRef = "sha256:" + "a".repeat(64);
  const planRef = "plan:" + "b".repeat(64);

  // when: the operator presses Enter without submitting the displayed challenge
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import {approveLocal} from "./dist/interfaces/cli/local.js";
    const presentation = {
      planRef: process.argv[1],
      baselineRef: "baseline",
      releaseOnly: [],
      demonstration: null,
      optionalComments: [],
    };
    const declined = !(await approveLocal({goal:"Review the counter"}, presentation, "probe", process.argv[2]));
    process.stdout.write(JSON.stringify({declined}));
  `,
      planRef,
      historyRef,
    ],
    {
      input: "\n",
      encoding: "utf8",
      timeout: 3000,
      env: { PATH: "/usr/bin:/bin" },
    },
  );

  // then: no editing authority follows from displaying the plan or its reference
  expect(child.status).toBe(0);
  expect(child.stderr).toContain(planRef);
  expect(child.stderr).toContain(historyRef);
  expect(child.stderr).toContain("Review the counter");
  expect(child.stdout).toBe('{"declined":true}');
});

const jdk = process.env.AI_RUNNER_LOCAL_JDK;
test.skipIf(!jdk)(
  "binds the real declined question to the saved independent plan review",
  { timeout: 9500 },
  (context) => {
    // given: a clean Java test main in a disposable repository
    const fixture = historyFixture(context, "flat", {
      testSource:
        "class CounterTest { public static void main(String[] args) { assert new Counter().value() == 1; } }",
    });

    // when: the built workflow checks the baseline and receives a blank line at the prompt
    const child = spawnSync(
      process.execPath,
      [
        "tests/fixtures/cli/decline-local-plan.mjs",
        fixture.repo,
        fixture.report,
        jdk!,
      ],
      {
        input: "\n",
        encoding: "utf8",
        timeout: 8000,
        env: {
          PATH: "/usr/bin:/bin",
          HOME: process.env.HOME,
          TMPDIR: process.env.TMPDIR,
        },
      },
    );

    // then: the exact reviewed candidate appears on screen and in the recorded decline
    expect(child.status, child.stderr).toBe(0);
    const observed = JSON.parse(child.stdout);
    expect(observed).toMatchObject({
      kind: "stopped",
      approved: false,
      roles: ["analyst", "planner", "planReviewer"],
    });
    const checkpoint = JSON.parse(
      readFileSync(join(fixture.report, "review-history.json"), "utf8"),
    );
    const events = checkpoint.records.map(
      (record: { event: { kind: string } }) => record.event,
    );
    const reviewed = events.find(
      (event: { kind: string }) => event.kind === "policy-review",
    );
    const ref = reviewed.candidateRef;
    expect(reviewed).toMatchObject({
      attemptId: "planReviewer.plan-1",
      evaluation: { subject: { candidateRef: observed.policyPlanRef } },
    });
    expect(ref).toMatch(/^sha256:[a-f0-9]{64}$/u);
    expect(observed.reviewedPlanRef).toBe(ref);
    expect(observed.policyPlanRef).toMatch(/^plan:[a-f0-9]{64}$/u);
    expect(child.stderr).toContain(ref);
    expect(child.stderr).toContain(observed.policyPlanRef);
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: "approval-observed",
        decision: "declined",
        planRef: ref,
      }),
    );
    const text = readFileSync(
      join(fixture.report, "review-history.txt"),
      "utf8",
    );
    expect(text).toContain("declined");
    expect(text).toContain("Policy subject");
    expect(text).toContain(observed.policyPlanRef);
    expect(text).toContain("Plan after");
    expect(text).not.toContain("\u001b");
    expect(fixture.git("status", "--porcelain")).toBe("");
  },
);

test("shows the intended path before publication and only the observed hunk afterwards", (context) => {
  // given: an earlier plan review and a prepared candidate in a disposable repository
  const fixture = historyFixture(context);
  const timeline = timelineFixture(fixture);
  const plan = seedReviewedPlan(timeline);
  const code = codeBaselineInput(timeline, plan);
  const baseline = observedSnapshot(code);
  timeline.draft(baseline, 0);
  const path = fixture.production;
  const edit = {
    phase: "code" as const,
    round: 1,
    editId: "first",
    paths: [path],
  };
  const pending = timeline.save({
    ...edit,
    kind: "edit-intent",
    candidateRef: baseline.ref,
  });

  // when: the workspace observes different content after this edit
  fixture.workspace.apply([
    { path, content: "class Counter { int value() { return 7; } }\n" },
  ]);
  const after = fixture.workspace.historyObservation();
  if (after.kind !== "observed") throw Error(after.reason);
  const candidate = observedSnapshot({
    ...code,
    baselineRef: baseline.ref,
    files: after.files,
  });
  const completed = timeline.save(
    {
      ...edit,
      kind: "edit-observed",
      candidateRef: candidate.ref,
      summary: "Updated the counter.",
    },
    candidate,
  );

  // then: only completion contains a real before and after delta, separate from the plan
  const waiting = historyText(pending, reviewDiff);
  expect(waiting).toContain(path);
  expect(waiting).not.toContain("  Hunk ");
  const text = historyText(completed, reviewDiff);
  expect(text).toContain("  Hunk ");
  expect(text).toContain("return 1;");
  expect(text).toContain("return 7;");
  expect(text).not.toContain("class Checks");
  expect(text).toContain(candidate.ref);
  expect(text).toContain("Updated the counter.");
});

test("refuses a failed inspection write while preserving the newest durable checkpoint", (context) => {
  // given: an output alias that must remain untouched
  const fixture = historyFixture(context);
  const output = privateReports(fixture.report);
  const { history, read } = captureLocalHistory(
    fixture.report,
    fixture.workspace,
    javaImage,
    { requested: () => null, usageKnown: () => null },
    output,
  );
  const observed = history.observe();
  if (observed.kind !== "observed") throw Error(observed.reason);
  const base = snapshotInput(observed.pin, observed.files);
  const candidate = observedSnapshot({
    ...base,
    scope: { ...base.scope, runId: history.identity.runId },
  });
  symlinkSync(
    join(fixture.root, "unrelated"),
    join(fixture.report, ".report-next"),
  );

  // when: the JSON commit succeeds but projecting its companion view fails
  const result = history.store.append(
    history.initial,
    {
      phase: "plan",
      round: 0,
      kind: "snapshot",
      key: "baseline",
      utc,
      candidateRef: candidate.ref,
    },
    candidate,
  );

  // then: the operation stops, leaving the durable record available for inspection
  expect(result).toEqual({
    kind: "refused",
    reason: "history-write-unverified",
  });
  expect(read()).toMatchObject({
    kind: "verified",
    checkpoint: { cursor: { sequence: 1 } },
  });
  expect(existsSync(join(fixture.root, "unrelated"))).toBe(false);
  expect(
    readFileSync(join(fixture.report, "review-history.txt"), "utf8"),
  ).toContain(history.initial.digest);
});

test("identifies a no-edit response on the same candidate without treating it as a fix", (context) => {
  // given: an explicit answer about the unchanged prepared source
  const fixture = historyFixture(context);
  const timeline = timelineFixture(fixture);
  const plan = seedReviewedPlan(timeline);
  const candidate = observedSnapshot(codeBaselineInput(timeline, plan));
  timeline.draft(candidate, 0);
  const attempt = timeline.attempt(
    "code",
    1,
    candidate.ref,
    "no-edit",
    "corrector",
  );
  const checkpoint = timeline.save({
    phase: "code",
    round: 1,
    kind: "author-response",
    author: {
      attempt,
      candidateRef: candidate.ref,
      summary: "No source changes proposed.",
      responses: [],
    },
  });

  // when: the operator inspects this checkpoint
  const report = historyText(checkpoint, reviewDiff);

  // then: absence of a delta is explicit and the view has no fabricated verdict
  expect(report).toContain("No observed change");
  expect(report).toContain("No source changes proposed.");
  expect(report).not.toContain("resolved");
});

test.for([
  {
    scenario: "a failed check",
    failure: null,
    diagnostic:
      "Baseline Java checks failed before model launch.\nBaseline assertion failed.",
  },
  {
    scenario: "a trusted workspace error",
    failure: new WorkspaceError(
      "The approved local Java image is unavailable or declares volumes.",
    ),
    diagnostic:
      "The approved local Java image is unavailable or declares volumes.",
  },
  {
    scenario: "an unknown exception",
    failure: new Error("Untrusted workspace exception details."),
    diagnostic: "A local operation failed.",
  },
  {
    scenario: "a workspace error containing a credential",
    failure: new WorkspaceError("password=synthetic-example"),
    diagnostic: "A local operation failed.",
  },
])(
  "reports $scenario on preflight stderr before any role",
  async ({ failure, diagnostic }, context) => {
    // given: a baseline check that cannot pass
    const fixture = historyFixture(context);
    const workspace = {
      ...fixture.workspace,
      check: () => {
        if (failure) throw failure;
        return { passed: false, output: "Baseline assertion failed." };
      },
    };
    const journal = captureLocalHistory(
      fixture.report,
      workspace,
      javaImage,
      { requested: () => null, usageKnown: () => null },
      privateReports(fixture.report),
    );
    const task = "Private task text";
    const effects: string[] = [];
    let stdout = "";
    let stderr = "";

    // when: the assembled workflow checks the baseline for the JSON CLI
    const exit = await runCli(
      ["--json", "local", "--repo", fixture.repo, "--task", task],
      async () => {
        const outcome = await runLocalWorkflow(task, journal, {
          ...workspace,
          ask: async () => {
            effects.push("role");
            throw Error("Unexpected role");
          },
          approve: async () => {
            effects.push("approval");
            throw Error("Unexpected question");
          },
        });
        return { data: { outcome, task } };
      },
      {
        output: (value) => {
          stdout += value;
        },
        error: (value) => {
          stderr += value;
        },
      },
    );

    // then: only the operator receives the allowed diagnostic
    expect(exit).toBe(1);
    expect(effects).toEqual([]);
    expect(stdout).toBe("");
    expect(stderr).toBe(`ai-runner [preflight] ${diagnostic}\n`);

    // and: the saved check has a result only when the adapter returned one
    const result = journal.read();
    if (result.kind !== "verified") throw Error(result.reason);
    const events = result.checkpoint.records.map(({ event }) => event);
    expect(events).toContainEqual(
      expect.objectContaining({ kind: "check-started" }),
    );
    expect(events.filter(({ kind }) => kind === "check-completed")).toEqual(
      failure
        ? []
        : [
            expect.objectContaining({
              passed: false,
              output: "Baseline assertion failed.",
            }),
          ],
    );
    expect(events.some(({ kind }) => kind === "attempt-started")).toBe(false);
    if (failure) {
      expect(events).toContainEqual(
        expect.objectContaining({
          kind: "stopped",
          reason: "A local operation failed.",
        }),
      );
      expect(JSON.stringify(result.checkpoint)).not.toContain(failure.message);
    }
  },
);
