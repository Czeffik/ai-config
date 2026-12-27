import { join } from "node:path";
import { expect, it } from "vitest";
import { joinCleanup } from "../../fixtures/cli/children.js";
import {
  acceptDemo,
  demoScenarios,
  runDemo,
} from "../../fixtures/delivery/offline-demo.js";
import { inspectDemo } from "../../fixtures/delivery/offline-demo-evidence.js";
import { retainDemo } from "../../fixtures/delivery/offline-demo-handoff.js";

const image = process.env.AI_RUNNER_CHECKS_IMAGE;
const selected = process.env.AI_RUNNER_DEMO_SCENARIO;
const deadlineMs = 150_000;

if (selected !== undefined) {
  it(
    "retains the selected offline delivery exercise",
    async (context) => {
      using cleanup = joinCleanup(context);
      if (selected !== "correction" && selected !== "blocked") {
        throw new Error("Select the correction or blocked offline demo.");
      }
      if (!image)
        throw new Error("The offline demo requires a local checker image.");
      const scenario = demoScenarios[selected];
      const { root, head } = await runDemo(
        scenario,
        image,
        context.signal,
        cleanup.deadline,
        (run) => {
          const inspection = inspectDemo(run);
          const root = retainDemo(run, inspection);
          return { root, head: run.head };
        },
        true,
      );
      context.signal.throwIfAborted();
      console.log(
        [
          "Synthetic plan review, SDK turns, review verdicts and costs. No model requests.",
          `Offline Docker probe confirmed 10000 cents (12500 cents before the change).`,
          `Stage phase ${scenario.phase} · task commit ${head} · scripted USD ${scenario.charge}`,
          `Inspect the result in ${join(root, "README.md")}`,
          `AI_RUNNER_DEMO_RESULT=${root}`,
        ].join("\n"),
      );
    },
    deadlineMs,
  );
} else {
  it.skipIf(!image)(
    "accepts only the exact verified correction receipt in a disposable workspace",
    async (context) => {
      using cleanup = joinCleanup(context);
      // given: the scripted worker's first candidate fails the real offline checker
      await runDemo(
        demoScenarios.correction,
        image!,
        context.signal,
        cleanup.deadline,
        (run) => {
          const { readyReceipt } = inspectDemo(run).status;

          // when: the owner supplies an invalid receipt through the compiled CLI
          const rejected = acceptDemo(run, "fabricated-receipt");
          expect(rejected.code, rejected.stderr).toBe(1);
          expect(rejected.stderr.trim()).toBe(
            "ai-runner [untrusted-evidence] Supply the current ready verification receipt.",
          );
          expect(run.fixture.cli(["status", "task"]).data).toMatchObject({
            phase: "ready",
            readyReceipt,
          });

          // then: only the verified receipt accepts the exact task HEAD
          const accepted = acceptDemo(run, readyReceipt);
          expect(accepted.code, accepted.stderr).toBe(0);
          expect(run.fixture.cli(["status", "task"]).data).toMatchObject({
            phase: "accepted",
            head: run.head,
            sessionsStarted: 4,
          });
          expect(run.fixture.turns()).toHaveLength(4);
          expect(run.fixture.git("rev-parse", "refs/heads/main")).toBe(
            run.fixture.mainTip,
          );
        },
      );
    },
    deadlineMs,
  );

  it.skipIf(!image)(
    "rejects owner acceptance when a stage finding pauses disposable delivery",
    async (context) => {
      using cleanup = joinCleanup(context);
      // given: a verified card commit and a scripted blocking stage finding
      await runDemo(
        demoScenarios.blocked,
        image!,
        context.signal,
        cleanup.deadline,
        (run) => {
          const { status } = inspectDemo(run);

          // when: the owner tries the real accept action using the stage finding's receipt
          const rejected = acceptDemo(run, status.findings[0].receiptId);

          // then: the stage finding remains visible and the task stays paused
          expect(rejected.code, rejected.stderr).toBe(1);
          expect(rejected.stderr.trim()).toBe(
            "ai-runner [conflict] This run is not awaiting human acceptance.",
          );
          expect(run.fixture.cli(["status", "task"]).data).toEqual(status);
          expect(run.fixture.turns()).toHaveLength(3);
        },
      );
    },
    deadlineMs,
  );
}
