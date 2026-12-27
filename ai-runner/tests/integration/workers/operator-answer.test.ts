import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { executionAnswerHandler } from "../../../src/infrastructure/config/execution.js";
import { acquireCustody } from "../../../src/infrastructure/processes/custody.js";
import {
  foregroundAnswerRoute,
  submitOperatorAnswer,
} from "../../../src/infrastructure/processes/operator-answers.js";
import { claimManagedSupervisor } from "../../../src/infrastructure/sqlite/ledger.js";
import {
  openStorage,
  type Storage,
} from "../../../src/infrastructure/sqlite/storage.js";
import { startLocalSupervisor } from "../../../src/infrastructure/processes/local-supervisor.js";
import { cliChildren } from "../../fixtures/cli/children.js";
import { cliWorkspace } from "../../fixtures/cli/workspace.js";
import { markerExists, waitForEvidence } from "../../fixtures/readiness.js";
import { workerCase } from "../../fixtures/workers/child.js";
import { approve } from "../../fixtures/delivery/approved.js";

function operatorCommands(
  fixture: ReturnType<typeof cliWorkspace>,
  signal: AbortSignal,
) {
  return cliChildren(signal, 8_000, {
    cwd: fixture.root,
    env: {
      HOME: dirname(fixture.store),
      PATH: join(fixture.root, "empty-path"),
    },
  });
}

function seedQuestions(ledger: Storage, ref: string, ...ids: string[]) {
  expect(
    ledger.write((tx) => {
      for (const id of ids) {
        tx.insert("execution-question", ["task", ref, id, 1], {
          id,
          generation: 1,
          affectedCards: ["card-1"],
          text: "Which case?",
          askedAt: new Date().toISOString(),
          answer: null,
        });
        tx.insert("question-generation", ["task", ref, id], 1);
      }
    }),
  ).toBe("recorded");
}

function startAnswerSupervisor(
  ledger: Storage,
  ref: string,
  signal: AbortSignal,
) {
  const supervisor = startLocalSupervisor({
    home: ledger.home,
    signal,
    runId: "task",
    planRef: ref,
    groups: {},
    operatorAnswer: executionAnswerHandler(ledger),
    pollMs: 25,
    effectTimeoutMs: 5_000,
    stopGraceMs: 100,
    maxAttempts: 1,
    keepOpen: true,
  });
  if (supervisor.kind !== "started") throw Error(supervisor.reason);
  return supervisor;
}

const clarification = (ref: string, operator: string) =>
  ({
    runId: "task",
    planRef: ref,
    operator,
    questionId: "question",
    generation: 1,
    answerKind: "clarification",
    answer: "Use the approved case",
  }) as const;

it(
  "submits a CLI decision only to the active supervisor and records its exact receipt",
  { timeout: 10_000 },
  async (context) => {
    using scope = workerCase(context);
    // given: an approved task with two durable questions and an active foreground
    const fixture = cliWorkspace();
    try {
      const ref = approve(fixture, "task", fixture.draft());
      using ledger = openStorage(fixture.store);
      seedQuestions(ledger, ref, "question", "another");
      const supervisor = startAnswerSupervisor(ledger, ref, scope.signal);

      const command = (
        questionId: string,
        generation: number,
        refOverride = ref,
      ) => [
        "resolve-question",
        "task",
        questionId,
        "--ref",
        refOverride,
        "--generation",
        String(generation),
        "--kind",
        "clarification",
        "--answer",
        "Use the approved case",
        "--authorize",
      ];
      try {
        await using children = operatorCommands(fixture, scope.signal);
        const cli = (args: string[]) =>
          children.run([
            fileURLToPath(
              new URL(
                "../../../dist/infrastructure/config/main.js",
                import.meta.url,
              ),
            ),
            "--home",
            fixture.store,
            "--json",
            ...args,
          ]);
        const waitForPending = (
          producer: Promise<unknown>,
          questionId: string,
        ) =>
          waitForEvidence(
            "pending decision",
            producer,
            scope.within(2_000),
            () => {
              const pending = ledger.read((tx) =>
                tx.get("operator-answer-pending", ["task"]),
              );
              if (pending === null) return false;
              expect(pending).toMatchObject({
                epoch: supervisor.epoch,
                decision: { questionId, generation: 1 },
              });
              return true;
            },
          );

        // when: the owner submits a wrong generation, a wrong plan and then the exact first question
        const denied = cli(command("question", 2));
        await expect(waitForPending(denied, "question")).rejects.toThrow(
          "Producer finished before pending decision",
        );
        expect((await denied).code).toBe(1);
        expect((await cli(command("question", 1, "other-ref"))).code).toBe(1);
        const submitted = cli(command("question", 1));
        await waitForPending(submitted, "question");

        // then: only the current supervisor can record its answer and immutable receipt
        await supervisor.answerPending();
        const answered = await submitted;
        expect(answered.code, answered.stderr).toBe(0);
        const receipt = JSON.parse(answered.stdout);
        expect(receipt).toMatchObject({
          kind: "answered",
          questionId: "question",
          generation: 1,
        });
        expect(
          ledger.read((tx) =>
            tx.get("execution-answer", ["task", ref, "question", 1]),
          ),
        ).toMatchObject({ eventId: receipt.eventId });

        // when: the supervisor stops with an admitted second decision still queued
        const interrupted = cli(command("another", 1));
        await waitForPending(interrupted, "another");
        await supervisor.stop(supervisor.epoch);

        // then: the queued command gets an explicit failure, and a stopped decision is independently authorized
        expect(await interrupted).toMatchObject({
          code: 1,
          stderr: expect.stringContaining("stopped"),
        });
        expect(
          ledger.read((tx) =>
            tx.get("execution-answer", ["task", ref, "another", 1]),
          ),
        ).toBeNull();
        const stopped = await cli(command("another", 1));
        expect(stopped.code, stopped.stderr).toBe(0);
        expect(JSON.parse(stopped.stdout)).toMatchObject({
          kind: "answered",
          questionId: "another",
        });
      } finally {
        await supervisor.stop(supervisor.epoch);
      }
    } finally {
      fixture.dispose();
    }
  },
);

it(
  "preserves the original decision past two minutes until the foreground reaches a safe point",
  { timeout: 10_000 },
  async (context) => {
    using scope = workerCase(context);
    // given: an approved question and a foreground that has not reached its safe point
    const fixture = cliWorkspace();
    try {
      const ref = approve(fixture, "task", fixture.draft());
      using ledger = openStorage(fixture.store);
      seedQuestions(ledger, ref, "question");
      const supervisor = startAnswerSupervisor(ledger, ref, scope.signal);
      try {
        await using children = operatorCommands(fixture, scope.signal);
        const decision = clarification(ref, fixture.operator);
        const pending = () =>
          ledger.read((tx) =>
            tx.get<{ id: string }>("operator-answer-pending", ["task"]),
          );

        // when: the submitter advances two minutes and polls again during independent work
        const marker = join(fixture.root, "elapsed-answer.json");
        const submitted = children.run([
          fileURLToPath(
            new URL("../../fixtures/cli/elapsed-answer.mjs", import.meta.url),
          ),
          fixture.store,
          JSON.stringify(decision),
          marker,
        ]);
        await waitForEvidence(
          "elapsed answer marker",
          submitted,
          scope.within(2_000),
          () => markerExists(marker),
        );
        const original = JSON.parse(readFileSync(marker, "utf8"));
        expect(original).toMatchObject({ epoch: supervisor.epoch, decision });

        // then: the original request remains pending and a second decision cannot replace it
        expect(pending()).toEqual(original);
        expect(
          await submitOperatorAnswer(ledger, {
            ...decision,
            answer: "Try to replace the first decision",
          }),
        ).toMatchObject({
          kind: "rejected",
          message: expect.stringContaining("decision is pending"),
        });
        expect(pending()).toEqual(original);
        await supervisor.answerPending();
        const result = await submitted;
        expect(result.code, result.stderr).toBe(0);
        const receipt = JSON.parse(result.stdout);
        expect(receipt).toMatchObject({
          kind: "answered",
          eventId: original.id,
          questionId: "question",
          generation: 1,
        });
        expect(pending()).toBeNull();
        expect(
          ledger.read((tx) =>
            tx.get("execution-answer", ["task", ref, "question", 1]),
          ),
        ).toMatchObject({
          eventId: original.id,
          question: {
            id: "question",
            generation: 1,
            answer: { text: decision.answer },
          },
        });
      } finally {
        await supervisor.stop(supervisor.epoch);
      }
    } finally {
      fixture.dispose();
    }
  },
);

it(
  "rejects an admitted decision after kernel custody is lost and never forwards it to a new epoch",
  { timeout: 10_000 },
  async (context) => {
    using scope = workerCase(context);
    const fixture = cliWorkspace();
    try {
      const ref = approve(fixture, "task", fixture.draft());
      using ledger = openStorage(fixture.store);
      seedQuestions(ledger, ref, "question");
      const decision = clarification(ref, fixture.operator);
      let submitted: ReturnType<typeof submitOperatorAnswer> | undefined;
      let previous: ReturnType<typeof claimManagedSupervisor>;
      try {
        {
          using foreground = acquireCustody(
            ledger.home,
            "task",
            "foreground",
            "exclusive",
          );
          previous = claimManagedSupervisor(ledger, "task");
          if (!foreground || !previous) throw Error("Missing test custody");
          foregroundAnswerRoute(ledger, previous, ref);
          submitted = submitOperatorAnswer(ledger, decision);
          expect(
            ledger.read((tx) => tx.get("operator-answer-pending", ["task"])),
          ).toMatchObject({ epoch: previous, decision });
          // Simulate the kernel releasing the lock without the route's close transaction.
        }
        expect(ledger.read((tx) => tx.get("supervisor", ["task"]))).toEqual(
          previous,
        );
        expect(await submitted).toMatchObject({
          kind: "rejected",
          message: expect.stringContaining("stopped"),
        });
      } finally {
        await submitted;
      }
      const successor = startAnswerSupervisor(ledger, ref, scope.signal);
      let retried: ReturnType<typeof submitOperatorAnswer> | undefined;
      try {
        expect(successor.epoch).not.toEqual(previous);
        await successor.answerPending();
        expect(
          ledger.read((tx) =>
            tx.get("execution-answer", ["task", ref, "question", 1]),
          ),
        ).toBeNull();
        retried = submitOperatorAnswer(ledger, decision);
        await successor.answerPending();
        expect(await retried).toMatchObject({
          kind: "answered",
          questionId: "question",
          generation: 1,
        });
      } finally {
        try {
          await successor.stop(successor.epoch);
        } finally {
          await retried;
        }
      }
    } finally {
      fixture.dispose();
    }
  },
);
