import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { beforeAll, expect, it, vi } from "vitest";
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
import { buildCli, cliWorkspace } from "../../fixtures/cli/workspace.js";
import { approve } from "../../fixtures/delivery/approved.js";

beforeAll(buildCli, 25_000);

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

function startAnswerSupervisor(ledger: Storage, ref: string) {
  const supervisor = startLocalSupervisor({
    home: ledger.home,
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
  { timeout: 15_000 },
  async () => {
    // given: an approved task with two durable questions and an active foreground
    const fixture = cliWorkspace();
    try {
      const ref = approve(fixture, "task", fixture.draft());
      using ledger = openStorage(fixture.store);
      seedQuestions(ledger, ref, "question", "another");
      const supervisor = startAnswerSupervisor(ledger, ref);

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
      const cli = (args: string[]) =>
        promisify(execFile)(
          process.execPath,
          [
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
          ],
          {
            cwd: fixture.root,
            env: {
              HOME: dirname(fixture.store),
              PATH: join(fixture.root, "empty-path"),
            },
            timeout: 8_000,
          },
        ).then(
          ({ stdout }) => ({ code: 0, stdout, stderr: "" }),
          ({ code, stderr }: { code: number; stderr: string }) => ({
            code,
            stderr,
            stdout: "",
          }),
        );
      try {
        // when: the owner submits a wrong generation, a wrong plan and then the exact first question
        expect((await cli(command("question", 2))).code).toBe(1);
        expect((await cli(command("question", 1, "other-ref"))).code).toBe(1);
        const submitted = cli(command("question", 1));
        await expect
          .poll(
            () =>
              ledger.read((tx) => tx.get("operator-answer-pending", ["task"])),
            { timeout: 2_000 },
          )
          .toMatchObject({
            epoch: supervisor.epoch,
            decision: { questionId: "question", generation: 1 },
          });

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
        await expect
          .poll(
            () =>
              ledger.read((tx) => tx.get("operator-answer-pending", ["task"])),
            { timeout: 2_000 },
          )
          .toMatchObject({ decision: { questionId: "another" } });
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
  { timeout: 15_000 },
  async () => {
    const fixture = cliWorkspace();
    try {
      const ref = approve(fixture, "task", fixture.draft());
      using ledger = openStorage(fixture.store);
      seedQuestions(ledger, ref, "question");
      const supervisor = startAnswerSupervisor(ledger, ref);
      const decision = clarification(ref, fixture.operator);
      const submitted = submitOperatorAnswer(ledger, decision);
      const pending = () =>
        ledger.read((tx) =>
          tx.get<{ id: string }>("operator-answer-pending", ["task"]),
        );
      const original = pending();
      const elapsed = Date.now() + 121_000;
      using _clock = vi.spyOn(Date, "now").mockReturnValue(elapsed);
      try {
        expect(original).toMatchObject({ epoch: supervisor.epoch, decision });
        // The foreground does not service questions during independent work.
        await new Promise((resolve) => setTimeout(resolve, 75));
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
        const receipt = await submitted;
        expect(receipt).toMatchObject({
          kind: "answered",
          eventId: original!.id,
          questionId: "question",
          generation: 1,
        });
        expect(pending()).toBeNull();
        expect(
          ledger.read((tx) =>
            tx.get("execution-answer", ["task", ref, "question", 1]),
          ),
        ).toMatchObject({
          eventId: original!.id,
          question: {
            id: "question",
            generation: 1,
            answer: { text: decision.answer },
          },
        });
      } finally {
        await supervisor.stop(supervisor.epoch);
        await submitted;
      }
    } finally {
      fixture.dispose();
    }
  },
);

it(
  "rejects an admitted decision after kernel custody is lost and never forwards it to a new epoch",
  { timeout: 15_000 },
  async () => {
    const fixture = cliWorkspace();
    try {
      const ref = approve(fixture, "task", fixture.draft());
      using ledger = openStorage(fixture.store);
      seedQuestions(ledger, ref, "question");
      const decision = clarification(ref, fixture.operator);
      let submitted: ReturnType<typeof submitOperatorAnswer>;
      let previous: ReturnType<typeof claimManagedSupervisor>;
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
      const successor = startAnswerSupervisor(ledger, ref);
      try {
        expect(successor.epoch).not.toEqual(previous);
        await successor.answerPending();
        expect(
          ledger.read((tx) =>
            tx.get("execution-answer", ["task", ref, "question", 1]),
          ),
        ).toBeNull();
        const retried = submitOperatorAnswer(ledger, decision);
        await successor.answerPending();
        expect(await retried).toMatchObject({
          kind: "answered",
          questionId: "question",
          generation: 1,
        });
      } finally {
        await successor.stop(successor.epoch);
      }
    } finally {
      fixture.dispose();
    }
  },
);
