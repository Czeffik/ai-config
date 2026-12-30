import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { resolveTeam } from "../../src/domain/models/selection.js";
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
const snapshots = fixture<{ name: string }[]>("snapshots");
const interruption = fixture<{ name: string }>("interruption");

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
