import { expect, it } from "vitest";
import { driveTask } from "../../src/domain/project-flow.js";
import { taskHarness } from "../fixtures/project-flow.js";
import { edit, plannedTask, review } from "../fixtures/project-task.js";

const refused = {
  kind: "notStarted",
  reason: "Local checker unavailable.",
} as const;

function launchHarness(phase: "setup" | "checking") {
  const task = plannedTask({ phase: "approved", approval: "operator" });
  const environment = task.project.environment!;
  const h = taskHarness([edit, review]);
  const ports = {
    ...h.ports,
    digest: (value: string) => (value.startsWith("[") ? value : "ref"),
  };
  return {
    ...h,
    ports,
    task: {
      ...task,
      project: {
        ...task.project,
        setup: phase === "setup" ? [["prepare"], ["initialize"]] : [],
        checks: [["test"], ["build"]],
        environment: {
          ...environment,
          suites: [
            environment.suites[0]!,
            { ...environment.suites[0]!, id: "build" },
          ],
        },
      },
    },
  };
}

type LaunchHarness = ReturnType<typeof launchHarness>;

async function stopAtSecondGate(h: LaunchHarness) {
  const result = await driveTask(h.task, {
    ...h.ports,
    check: (t, gate, resource) =>
      gate.index === 1
        ? Promise.resolve(refused)
        : h.ports.check(t, gate, resource),
  });
  if (result.kind !== "changed") throw Error("Gate refusal did not settle.");
  return result.task;
}

it.each(["setup", "checking"] as const)(
  "settles repeated %s launch refusals and resumes only the next gate",
  async (phase) => {
    // given: two approved gates for this phase
    const h = launchHarness(phase);
    // when: the first gate passes and the second refuses launch
    const first = await stopAtSecondGate(h);
    // then: settlement preserves the same candidate and completed work
    const reservation = h.states.at(-2)!;
    const { resource, gate } = reservation.history.at(-1)!.evidence as {
      resource: string;
      gate: object;
    };
    expect(gate).toMatchObject({
      index: 1,
      attempt: phase === "setup" ? 0 : 1,
    });
    expect(first).toEqual({
      ...reservation,
      phase,
      pending: null,
      stop: refused.reason,
      history: [
        ...reservation.history,
        {
          at: expect.any(Number),
          event: "notStarted",
          evidence: {
            reason: refused.reason,
            resource,
            pending: phase,
            gate,
          },
        },
      ],
    });
    expect(first.checks).toHaveLength(phase === "setup" ? 0 : 1);
    expect(first.setupDone).toBe(phase === "setup" ? 1 : 0);
    expect(first.correction).toBe(0);
    expect(h.effects).toEqual(
      phase === "setup" ? ["branch", "check"] : ["branch", "edit", "check"],
    );

    // when: the operator resumes while the checker is still unavailable
    const again = await driveTask(first, {
      ...h.ports,
      check: async () => refused,
    });
    // then: a fresh reservation settles without advancing the gate
    expect(again).toMatchObject({
      kind: "changed",
      task: {
        phase,
        stop: refused.reason,
        checks: first.checks,
        setupDone: first.setupDone,
      },
    });
    if (again.kind !== "changed") throw Error("Second refusal did not settle.");
    expect(again.task.history.at(-1)!.evidence).not.toMatchObject({
      resource,
    });

    const gates: unknown[] = [];
    // when: the operator resumes after restoring the checker
    const out = await driveTask(again.task, {
      ...h.ports,
      check: (t, gate, resource) => {
        gates.push({
          phase: t.phase,
          index: gate.index,
          tree: gate.tree,
          attempt: gate.attempt,
        });
        return h.ports.check(t, gate, resource);
      },
    });
    // then: the resumed gate sees the same candidate and the task finishes
    expect(out).toMatchObject({
      kind: "changed",
      task: { phase: "ready", correction: 0 },
    });
    expect(gates[0]).toEqual({
      phase,
      index: 1,
      tree: first.tree,
      attempt: first.attempt,
    });
    expect(gates).toHaveLength(phase === "setup" ? 3 : 1);
    expect(h.roles).toEqual(["implementer", "finalReviewer"]);
    expect(h.effects.filter((effect) => effect === "edit")).toHaveLength(1);
  },
);

const corruptions: Record<
  string,
  {
    arrangement?: "orphan" | "duplicate" | "repeated" | "gap";
    intentPatch?: object;
    refusalPatch?: object;
    gatePatch?: object;
  }
> = {
  "orphan refusal": { arrangement: "orphan" },
  "duplicate refusal": { arrangement: "duplicate" },
  "repeated pair": { arrangement: "repeated" },
  "non-adjacent refusal": { arrangement: "gap" },
  "unknown resource": { refusalPatch: { resource: "different" } },
  "wrong pending": { refusalPatch: { pending: "implementer" } },
  "wrong ref": { intentPatch: { ref: "different" } },
  "wrong head": { intentPatch: { head: "different" } },
  "wrong tree": { intentPatch: { tree: "different" } },
  "wrong step": { intentPatch: { step: 7 } },
  "wrong attempt": { intentPatch: { attempt: 7 } },
  "wrong gate index": { gatePatch: { index: 0 } },
  "wrong gate attempt": { gatePatch: { attempt: 7 } },
  "wrong approved command": { gatePatch: { argv: ["other"] } },
  "different gate": { refusalPatch: { gate: {} } },
  "missing reason": { refusalPatch: { reason: null } },
  "contradictory exit": { refusalPatch: { exit: 0 } },
};

it.each(
  (["setup", "checking"] as const).flatMap((phase) =>
    Object.entries(corruptions).map(([problem, changes]) => ({
      phase,
      problem,
      changes,
    })),
  ),
)("blocks $phase retry with $problem", async ({ phase, changes }) => {
  // given: a settled refusal whose journal has been altered
  const h = launchHarness(phase);
  const saved = await stopAtSecondGate(h);
  const history = [...saved.history];
  const refusal = history.pop()!;
  const reservation = history.pop()!;
  const { intentPatch, refusalPatch, arrangement, gatePatch } = changes;
  const evidence = reservation.evidence as { gate: object };
  const gate = { ...evidence.gate, ...gatePatch };
  const intent = {
    ...reservation,
    evidence: { ...evidence, ...intentPatch, gate },
  };
  const row = {
    ...refusal,
    evidence: { ...(refusal.evidence as object), gate, ...refusalPatch },
  };
  if (arrangement !== "orphan") history.push(intent);
  if (arrangement === "gap")
    history.push({ at: row.at, event: "stopped", evidence: null });
  history.push(row);
  if (arrangement === "duplicate") history.push(row);
  if (arrangement === "repeated") history.push(intent, row);
  h.effects.length = 0;
  h.roles.length = 0;

  // when: the operator tries to resume from that checkpoint
  const out = await driveTask({ ...saved, history }, h.ports);
  // then: the invalid settlement blocks every subsequent effect
  expect(out).toMatchObject({
    kind: "changed",
    task: {
      phase: "blocked",
      stop: expect.stringMatching(/evidence.*(?:setup|check) 2/i),
    },
  });
  expect(h.effects).toEqual([]);
  expect(h.roles).toEqual([]);
});

it.each(["inspection", "save", "exception", "contradictory result"] as const)(
  "keeps the original reservation pending after %s failure instead of retrying",
  async (failure) => {
    // given: a reservation whose launch result or settlement cannot be confirmed
    const h = launchHarness("checking");
    let received = false;
    const ports: typeof h.ports = {
      ...h.ports,
      check: async (...args) => {
        if (failure === "exception") throw Error(refused.reason);
        if (failure === "contradictory result") {
          const observed = await h.ports.check(...args);
          return JSON.parse(JSON.stringify({ ...observed, ...refused }));
        }
        received = true;
        return refused;
      },
      inspect: (t) => {
        const candidate = h.ports.inspect(t);
        return failure === "inspection" && received
          ? { ...candidate, tree: "drift" }
          : candidate;
      },
      save: (task) => {
        if (failure === "save" && task.history.at(-1)?.event === "notStarted")
          throw Error("checkpoint write failed");
        h.ports.save(task);
      },
    };
    // when: the runner reaches the failing operation
    await expect(driveTask(h.task, ports)).rejects.toThrow(
      {
        inspection: "Candidate changed",
        save: "checkpoint write failed",
        exception: refused.reason,
        "contradictory result": "Invalid gate launch refusal",
      }[failure],
    );
    // then: only the pending reservation is durable
    const saved = h.states.at(-1)!;
    expect(saved.pending).toBe("checking");
    expect(saved.history.at(-1)?.event).toBe("reserved");
    // when: the operator resumes the pending checkpoint
    const replay = await driveTask(saved, h.ports);
    // then: the runner rejects replay before a check effect
    expect(replay.kind).toBe("rejected");
    expect(h.effects).toEqual(
      failure === "contradictory result"
        ? ["branch", "edit", "check"]
        : ["branch", "edit"],
    );
  },
);
