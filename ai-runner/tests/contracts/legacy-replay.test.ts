import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import {
  recordOrdinaryCheck,
  reserveOrdinaryCheck,
} from "../../src/domain/coordination/ordinary-checks.js";
import {
  finishOrdinaryStage,
  recordOrdinaryVerification,
} from "../../src/domain/coordination/ordinary-delivery.js";
import { recoverInterruptedCommit } from "../../src/domain/delivery/recovery.js";
import { receiptAuthorizesPass } from "../../src/domain/evidence.js";
import { resolveTeam } from "../../src/domain/models/selection.js";
import {
  answerQuestion,
  askQuestion,
} from "../../src/domain/plans/lifecycle.js";
import { snapshot } from "../../src/domain/plans/decisions.js";
import { transitionPlan } from "../../src/domain/plans/transition.js";
import { evaluateReview } from "../../src/domain/review/contract.js";
import { fixture as ordinaryFixture } from "../unit/coordination/ordinary-check-fixtures.js";
import {
  codeReviewLookup,
  digest,
  h0,
  reviewed,
  scheduling,
  workflowFixture,
} from "../unit/delivery/fixtures.js";

function fixture<T>(name: string): T {
  return JSON.parse(
    readFileSync(
      new URL(`../../../tests/runner-contract/${name}.json`, import.meta.url),
      "utf8",
    ),
  ) as T;
}

type Checkpoint = {
  arguments: string[];
  exit_code: number;
  stdout: string;
  stderr: string;
  state: { id: string; root: string }[];
  ordered_events: {
    run_id: string;
    event: {
      action: string;
      ref?: string;
      args: string[];
      head?: string;
      tree?: string;
      previous_head?: string;
      receipt?: {
        card: string;
        commit: string;
        tree: string;
        check: string;
        review: { reviewer: string; evidence: string };
      };
    };
  }[];
  candidate_root: string | null;
  candidate_tree: unknown[] | null;
};
type Workflow = { name: string; commands: Checkpoint[] };

const workflows = fixture<Workflow[]>("workflows");
const questions = fixture<Workflow>("questions");
const previews = fixture<{
  scenarios: (Omit<Checkpoint, "state"> & {
    name: string;
    state: null;
    allowed_effects: string[];
  })[];
}>("models");
const snapshots =
  fixture<{ name: string; canonical_utf8: string; reference: string }[]>(
    "snapshots",
  );
const interruption = fixture<{
  name: string;
  inputs: { plan: { goal: string }; context: { id: string } };
  state_before: { plan_revision: number };
  state_after: { plan_revision: number };
  events_before: unknown[];
  events_after: unknown[];
}>("interruption");

function matchesCheckpointRun(
  entry: Checkpoint,
  appended: Checkpoint["ordered_events"],
) {
  const selectedRun = entry.arguments[2];
  const expectedRoot =
    entry.state.find(({ id }) => id === selectedRun)?.root ?? null;
  return (
    entry.candidate_root === expectedRoot &&
    (entry.candidate_tree === null) === (expectedRoot === null) &&
    appended.every(({ run_id }) => run_id === selectedRun)
  );
}

it("detects swapped event and missing candidate ownership even when both runs are visible", () => {
  // given: a captured effect whose checkpoint shows two runs
  const checkpoints = workflows.flatMap(({ commands }) =>
    commands.map((entry, index) => ({
      entry,
      appended: entry.ordered_events.slice(
        commands[index - 1]?.ordered_events.length ?? 0,
      ),
    })),
  );
  const sample = checkpoints.find(
    ({ entry, appended }) =>
      entry.state.length === 2 &&
      entry.candidate_root !== null &&
      appended.length === 1,
  );
  if (!sample) throw Error("expected a two-run checkpoint");
  const { entry, appended } = sample;
  const other = entry.state.find(({ id }) => id !== entry.arguments[2])!;
  // when: an existing but different run is substituted, or the selected candidate is omitted
  expect(matchesCheckpointRun(entry, appended)).toBe(true);
  expect(
    matchesCheckpointRun(entry, [{ ...appended[0]!, run_id: other.id }]),
  ).toBe(false);
  expect(
    matchesCheckpointRun({ ...entry, candidate_root: other.root }, appended),
  ).toBe(false);
  expect(
    matchesCheckpointRun({ ...entry, candidate_tree: null }, appended),
  ).toBe(false);
  expect(
    matchesCheckpointRun(
      { ...entry, candidate_root: null, candidate_tree: null },
      appended,
    ),
  ).toBe(false);
});

it("replays the manifest inventory and every captured workflow and question checkpoint against its recorded run", () => {
  // given: the recorded E transcripts, whose effects are evidence about the pinned runner
  const manifest = fixture<{
    fixtures: { file: string; scenarios: string[] }[];
  }>("manifest");
  expect(
    Object.fromEntries(
      manifest.fixtures.map(({ file, scenarios }) => [file, scenarios]),
    ),
  ).toEqual({
    "models.json": previews.scenarios.map(({ name }) => name),
    "workflows.json": workflows.map(({ name }) => name),
    "questions.json": [questions.name],
    "snapshots.json": snapshots.map(({ name }) => name),
    "interruption.json": [interruption.name],
  });

  // when: replaying a checkpoint, select the candidate by the command's run, and compare the durable events by prefix
  let checkpoints = 0;
  for (const { name, commands } of [...workflows, questions]) {
    let events: Checkpoint["ordered_events"] = [];
    for (const entry of commands) {
      const [, action] = entry.arguments;
      const label = entry.arguments.at(-1);
      const note = `${name}, command ${entry.arguments.join(" ")}`;
      // Three E probes deliberately edit the stored verification or handoff event outside the CLI.
      const last = events.at(-1);
      const modified =
        label === "wrong plan" ||
        label === "legacy verification" ||
        label === "legacy handoff";
      if (modified) {
        expect(entry.exit_code, note).toBe(1);
        expect(entry.ordered_events, note).toHaveLength(events.length);
        expect(entry.ordered_events.slice(0, -1), note).toEqual(
          events.slice(0, -1),
        );
        const { ref, ...remaining } = last!.event;
        expect(ref, note).toBeDefined();
        expect(entry.ordered_events.at(-1), note).toEqual({
          run_id: last!.run_id,
          event:
            label === "wrong plan"
              ? { ...remaining, ref: "another-plan" }
              : remaining,
        });
      } else {
        expect(entry.ordered_events.slice(0, events.length), note).toEqual(
          events,
        );
      }
      expect(
        entry.ordered_events.every((item) =>
          entry.state.some(({ id }) => id === item.run_id),
        ),
        note,
      ).toBe(true);
      const appended = entry.ordered_events.slice(events.length);
      expect(matchesCheckpointRun(entry, appended), note).toBe(true);
      if (
        action === "resume" ||
        action === "list" ||
        action === "status" ||
        action === "plan"
      ) {
        const added = appended;
        if (
          name ===
            "test_restart_preserves_unregistered_worktree_while_independent_card_completes" &&
          action === "resume" &&
          events.length === 4
        ) {
          expect(added, note).toEqual([
            {
              run_id: "pipeline-one",
              event: {
                action: "claim",
                args: [
                  "alice",
                  "A",
                  "<FIXTURE>/work trees/worker-pipeline-one-alice/primary",
                ],
                head: "<OBJECT_1>",
                utc: "<UTC>",
              },
            },
          ]);
        } else expect(added, note).toEqual([]);
      }
      events = entry.ordered_events;
      checkpoints++;
    }
  }
  // then: cover every captured command position without executing the legacy CLI
  expect(checkpoints).toBe(204);
});

it.each(previews.scenarios)(
  "preserves the $name preview or rejected dispatch vector",
  (vector) => {
    // given: a captured model preview or an unknown command
    const [, action, skill, , provider] = vector.arguments;
    expect(vector.ordered_events).toEqual([]);
    expect(vector.allowed_effects).toEqual([]);
    if (action !== "models") {
      // then: the captured message and status are E CLI evidence; F's dispatch is an adapter check
      expect(vector.exit_code).toBe(2);
      expect(vector.stderr).toContain(`Unknown command '${action}'`);
      return;
    }
    // when: resolving the same provider and skill through the current domain
    const config = JSON.parse(
      readFileSync(
        new URL("../../../config/models.json", import.meta.url),
        "utf8",
      ),
    );
    const result = resolveTeam({ config, skill, provider });
    if (result.kind !== "resolved")
      throw Error("expected resolved model preview");
    // then: the selection matches the E fields represented by F
    const expected = JSON.parse(vector.stdout) as {
      roles: Record<string, unknown>[];
    };
    expect(vector.exit_code).toBe(0);
    expect(
      result.configured.map((item) => ({
        role: item.role,
        tier: item.tier,
        model: item.model,
        effort: item.effort,
        tier_source: item.tierSource,
        effort_source: item.effortSource,
        model_state: item.modelState,
        portable_effort: item.portableEffort,
      })),
    ).toEqual(expected.roles.map(({ model_source: _source, ...role }) => role));
  },
);

it.each(snapshots)(
  "preserves $name bytes and refuses unsupported v1 number spellings",
  (vector) => {
    // given: the original reference and canonical byte input, including floats
    expect(digest(vector.canonical_utf8)).toBe(vector.reference);
    const hash = vi.fn(digest);
    // when: the exact E input reaches the F legacy snapshot decision
    expect(
      snapshot({ version: 1, json: vector.canonical_utf8, digest: hash }),
    ).toEqual({ kind: "rejected", reason: "invalid-snapshot" });
    expect(hash).not.toHaveBeenCalled();
    // then: the corresponding safe integers preserve Unicode and lexical key ordering
    const supported = vector.canonical_utf8
      .replace("-0.0", "0")
      .replace("1e-07", "7")
      .replace("1.25", "125");
    expect(
      snapshot({ version: 1, json: supported, digest: hash }),
    ).toMatchObject({
      kind: "snapshotted",
      canonical: supported,
      reference: digest(supported),
    });
  },
);

it("replays the question vector's reused ID as two different generations", () => {
  // given: E asked the same question twice after a fake notification retry and one answer
  const actions = (action: string) =>
    questions.commands.filter(({ arguments: args }) => args[1] === action);
  const [first, second] = actions("report-question");
  const [retry] = actions("retry-question");
  const [resolution] = actions("resolve-question");
  if (!first || !second || !retry || !resolution)
    throw Error("missing question observations");
  const capture = (x: Checkpoint) =>
    JSON.parse(x.stdout) as {
      consequence: string;
      recommendation: string;
      generation: string;
      notification: string;
    };
  expect(capture(first).generation).toBe(capture(retry).generation);
  expect(capture(first).generation).not.toBe(capture(second).generation);
  expect(capture(retry).notification).toBe("delivered");
  const f = workflowFixture();
  const state = { ...f.input.state, revision: 0, history: [], questions: [] };
  const questionId = first.arguments[3];
  const common = { operator: f.input.operator, digest, questionId };
  const ask = (vector: Checkpoint, current: unknown, at: string) => {
    const { consequence, recommendation } = capture(vector);
    return askQuestion({
      ...common,
      state: current,
      at,
      consequence,
      recommendation,
    });
  };

  // when: F records generation 1, an owner clarification, and generation 2 using the same ID
  const opening = ask(first, state, "2026-01-01T00:01:00Z");
  if (opening.kind !== "asked") throw Error("expected first generation");
  expect(ask(first, opening.state, "2026-01-01T00:01:00Z").kind).toBe(
    "rejected",
  );
  const answer = {
    ...common,
    answer: resolution.arguments[4],
    answerKind: "clarification",
    generation: 1,
  };
  const closed = answerQuestion({
    ...answer,
    state: opening.state,
    at: "2026-01-01T00:02:00Z",
  });
  if (closed.kind !== "answered") throw Error("expected clarification");
  const again = ask(second, closed.state, "2026-01-01T00:03:00Z");
  if (again.kind !== "asked") throw Error("expected second generation");
  // then: reusing the captured answer does not close the newly opened question
  expect(
    answerQuestion({
      ...answer,
      state: again.state,
      at: "2026-01-01T00:04:00Z",
    }).kind,
  ).toBe("rejected");
  expect(
    again.state.questions.map(({ generation, answer }) => [
      generation,
      answer?.text ?? null,
    ]),
  ).toEqual([
    [1, resolution.arguments[4]],
    [2, null],
  ]);
});

it("replays the interrupted snapshot event insert against an atomic planning port", async () => {
  // given: the historical plan input and an in-memory transaction that fails before publication
  const { approved, profile, input } = workflowFixture();
  const state = {
    ...approved.state,
    runId: interruption.inputs.context.id,
    revision: interruption.state_before.plan_revision,
    history: [],
    questions: [],
  };
  let committed: { state: typeof approved.state; events: unknown[] } = {
    state,
    events: interruption.events_before,
  };
  let fail = true;
  const port = {
    async apply(
      intent: import("../../src/domain/plans/transition.js").PlanTransitionIntent,
    ) {
      if (committed.state.revision !== intent.expectedStateVersion)
        return { kind: "conflict" as const };
      if (fail) throw Error("event insert interrupted");
      committed = {
        state: intent.state,
        events: [...committed.events, intent.event],
      };
      return { kind: "recorded" as const };
    },
  };
  const command = {
    action: "save",
    expectedStateVersion: 0,
    eventId: "save-plan",
    authority: input.authority,
    command: {
      state,
      digest,
      operator: input.operator,
      at: "2026-01-01T00:01:00Z",
      profile,
      plan: {
        ...approved.state.history[0]!.plan,
        goal: interruption.inputs.plan.goal,
      },
    },
  };
  // when: the trusted port fails to append an event
  await expect(transitionPlan(command, port)).rejects.toThrow(
    "event insert interrupted",
  );
  expect(committed.state.revision).toBe(interruption.state_after.plan_revision);
  expect(committed.events).toEqual(interruption.events_after);
  // then: retry publishes the state and exactly one event together
  fail = false;
  expect(await transitionPlan(command, port)).toEqual({
    kind: "recorded",
    eventId: "save-plan",
  });
  expect(committed.state.revision).toBe(1);
  expect(committed.events).toHaveLength(interruption.events_before.length + 1);
});

const comparedActions = [
  "check",
  "review",
  "record",
  "verify",
  "ready",
  "accept",
] as const;

function capturedEffects() {
  return workflows.flatMap(({ commands }) =>
    commands.flatMap((entry, index) => {
      const [, action, runId, ...args] = entry.arguments;
      const kind = comparedActions.find((item) => item === action);
      if (!kind || entry.exit_code !== 0) return [];
      const appended = entry.ordered_events.slice(
        commands[index - 1]?.ordered_events.length ?? 0,
      );
      expect(appended).toHaveLength(1);
      const { event, run_id } = appended[0]!;
      expect(run_id).toBe(runId);
      expect(event.action).toBe(action);
      // Single-card legacy check/review calls omit the card argument that the event retains.
      const normalized =
        (action === "check" && args.length === 2) ||
        (action === "review" && args.length === 3);
      expect(normalized ? event.args.slice(1) : event.args).toEqual(args);
      const priorEvents = commands[index - 1]?.ordered_events ?? [];
      return [
        {
          kind,
          event,
          prior: priorEvents.filter((item) => item.run_id === runId),
        },
      ];
    }),
  );
}

it("retains the captured textual evidence and its subject in the legacy events", () => {
  const counts = {
    check: 0,
    review: 0,
    record: 0,
    verify: 0,
    ready: 0,
    accept: 0,
  };
  for (const { kind, event, prior } of capturedEffects()) {
    counts[kind]++;
    if (kind === "check" || kind === "review") {
      expect(event.args[0]).toBeTruthy();
      expect(event.args[1]).toBe(event.tree);
    } else if (kind === "record") {
      const check = prior
        .filter(({ event: row }) => row.action === "check")
        .at(-1);
      const review = prior
        .filter(({ event: row }) => row.action === "review")
        .at(-1);
      expect(event.previous_head).toBe(check?.event.head);
      expect(event.receipt).toMatchObject({
        card: check?.event.args[0],
        commit: event.head,
        tree: event.tree,
        check: check?.event.args.at(-1),
        review: {
          reviewer: review?.event.args.at(-2),
          evidence: review?.event.args.at(-1),
        },
      });
    } else {
      expect(event.args[0]).toBe(event.head);
    }
    if (kind !== "record") expect(event.args.at(-1)).toBeTruthy();
  }
  expect(counts).toEqual({
    check: 10,
    review: 9,
    record: 9,
    verify: 5,
    ready: 4,
    accept: 2,
  });
});

it("refuses captured E evidence presented as current F effect authority", async () => {
  // given: successful E commands with free text, and a valid current plan with separate verification facts
  const legacy = capturedEffects();
  const f = ordinaryFixture("stage");
  const {
    a,
    owner: { planRef },
    subject: { head, tree, ref },
  } = f;
  const state = f.run().state;
  const links = f.run().links;
  const profile = state.history[0]!.profile;
  const recipe = profile.checks.find((row) => row.scope === "stage")!;
  const request = f.request("claimed-stage-attempt");
  const reserved = await reserveOrdinaryCheck(request, f.digest, f.port);
  expect(reserved.kind).toBe("reserved");
  const completion = await f.observe(request.attemptId, true, false);
  const observation = f.execution().receipt;
  const review = {
    ...a.review,
    id: "stage-review",
    attemptId: "stage-review-attempt",
    scope: "stage",
    reviewedRef: ref,
    candidate: tree,
  };
  const common = {
    state,
    digest,
    operator: f.operator,
    authority: f.authority,
    planRef,
    expectedVersion: f.run().version,
    eventId: "untrusted-evidence",
  };
  const apply = vi.fn(async () => ({ kind: "recorded" as const }));
  const stagePort = {
    ...f.port,
    schedule: () => scheduling("reviewed"),
    activeEffects: () => [],
    currentSubject: () => reviewed(review, null, head, [observation]),
    codeReview: codeReviewLookup(review, null, head, [observation]),
    ordinaryReview: () => null,
    ordinaryVerification: () => null,
    verificationPosition: () => ({ currentId: null, readyId: null }),
    acceptance: () => null,
    recordVerification: apply,
    finish: apply,
  };
  // Legacy labels are supplied as purported observation or receipt IDs. Current
  // subjects are separately constructed because the capture has opaque object IDs
  // and no trusted F execution, review or verification rows.
  for (const { kind, event, prior } of legacy) {
    const label = event.args.at(-1);
    switch (kind) {
      case "check":
        expect(
          await recordOrdinaryCheck(
            { ...completion, observationId: label! },
            f.port,
          ),
        ).toMatchObject({
          kind: "rejected",
          reason: "ordinary-check-observation-unverified",
        });
        expect(
          receiptAuthorizesPass(
            { ...observation, observedDigest: null },
            recipe,
            {
              runId: "run",
              planRef,
              candidate: tree,
              attemptId: observation.attemptId,
              checkerDigest: profile.checker.digest,
              imageId: profile.checker.imageId,
            },
          ),
        ).toBe(false);
        expect(await recordOrdinaryCheck(completion, f.port)).toMatchObject({
          kind: "rejected",
          reason: "ordinary-check-start-unverified",
        });
        break;
      case "review": {
        const reviewer = event.args.at(-2)!;
        expect(
          evaluateReview(
            {
              reviewId: label,
              reviewer,
              ref: "task",
              tree: event.tree,
              findings: [],
            },
            {
              reviewAssignment: () => ({
                worker: "worker",
                reviewer,
                ref: "task",
                tree: event.tree!,
                scope: "card",
              }),
              reviewSubmissionBound: () => false,
              reviewRecorded: () => false,
              correctionSubmissionBound: () => false,
              correctionAssignment: () => null,
              correctionRecorded: () => false,
              requirementChanged: () => false,
            },
          ).kind,
        ).toBe("rejected");
        break;
      }
      case "record": {
        const captured = event.receipt!;
        const cardId = captured.card;
        const commit = digest(captured.commit).slice(7, 47);
        const candidate = digest(captured.tree).slice(7, 47);
        const parent = digest(event.previous_head!).slice(7, 47);
        expect(
          (
            await recoverInterruptedCommit(
              {
                ...common,
                links: [],
                intent: {
                  version: 1,
                  runId: "run",
                  planRef,
                  cardId,
                  parent,
                  commit,
                  tree: candidate,
                  checkReceipts: [
                    { recipeId: `check-${cardId}`, receiptId: captured.check },
                  ],
                  reviewReceiptId: captured.review.evidence,
                },
                observed: {
                  commit,
                  parents: [parent],
                  tree: candidate,
                  clean: true,
                },
              },
              { pendingCommit: () => null, apply },
            )
          ).kind,
        ).toBe("paused");
        break;
      }
      case "verify":
        expect(
          await recordOrdinaryVerification(
            {
              ...common,
              phase: "reviewed",
              observedHead: head,
              observedTree: tree,
              observedRef: ref,
              clean: true,
              candidate: tree,
              links,
              workerEffects: [],
              checkBindings: [
                { recipeId: recipe.recipeId, receiptId: observation.id },
              ],
              attempts: { [recipe.recipeId]: observation.attemptId },
              checkReceipts: [observation],
              review,
              verificationId: label,
            },
            f.digest,
            stagePort,
          ),
        ).toMatchObject({
          kind: "rejected",
          reason: "ordinary-stage-evidence-unverified",
        });
        break;
      case "ready":
      case "accept": {
        const verificationId = prior
          .filter(
            ({ event: row }) =>
              row.action === "verify" && row.head === event.head,
          )
          .at(-1)
          ?.event.args.at(-1);
        expect(verificationId).toBeTruthy();
        expect(
          (
            await finishOrdinaryStage(
              {
                ...common,
                phase: kind === "ready" ? "verified" : "ready",
                action: kind,
                observedHead: head,
                observedTree: tree,
                observedRef: ref,
                clean: true,
                verification: {
                  id: verificationId,
                  runId: "run",
                  planRef,
                  head,
                  candidate: tree,
                },
                acceptance:
                  kind === "ready"
                    ? null
                    : {
                        version: 1,
                        kind: "acceptance",
                        id: label,
                        operator: f.operator,
                        planRef,
                        head,
                        verificationReceiptId: verificationId,
                      },
              },
              f.digest,
              stagePort,
            )
          ).kind,
        ).toBe("rejected");
        break;
      }
    }
  }
  // then: none of the captured success statements can write a trusted F receipt
  expect(apply).not.toHaveBeenCalled();
  expect(f.records.size).toBe(0);
  expect(f.events).toEqual(["reserved-claimed-stage-attempt"]);
  expect(state.history[0]!.head).toBe(h0);
});
