import { beforeAll, expect, it } from "vitest";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { buildCli } from "../../fixtures/cli/workspace.js";
import { approve } from "../../fixtures/delivery/approved.js";
import { refundWorkspace } from "../../fixtures/delivery/refund.js";

const image = process.env.AI_RUNNER_CHECKS_IMAGE;
beforeAll(buildCli, 25_000);

it.skipIf(!image).each(["automatic", "manual"])(
  "routes an owner decision during C to the %s foreground and applies it once after C exits",
  { timeout: 90_000 },
  async (mode) => {
    // given: A asks a question and the scripted independent worker C stays in flight
    const fixture = refundWorkspace({
      image: image!,
      docker:
        process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ??
        "/usr/local/bin/docker",
      socket:
        process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock",
      holdIndependentCard: true,
    });
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const flags = ["--ref", ref, "--live", "--authorize"];
      if (mode === "manual") {
        const first = fixture.invoke(["assign", "task", "A", ...flags]);
        expect(first.code, first.stderr).toBe(0);
        expect(first.stderr).toContain("Question deduction (generation 1)");
      }
      const live = fixture.invokeAsync(
        mode === "manual"
          ? ["assign", "task", "C", ...flags]
          : ["execute", "task", ...flags],
      );
      try {
        await expect
          .poll(
            () => fixture.turns().map(({ card }: { card: string }) => card),
            { timeout: 15_000 },
          )
          .toEqual(["A", "C"]);

        // when: the owner sends a stale generation, then submits the exact clarification
        const answer = (generation: string, text: string) => [
          "resolve-question",
          "task",
          "deduction",
          "--generation",
          generation,
          "--kind",
          "clarification",
          "--answer",
          text,
          "--ref",
          ref,
          "--authorize",
        ];
        expect(fixture.cli(answer("2", "Stale generation")).code).toBe(1);
        const decision = fixture.invokeAsync(
          answer("1", "Use the 2500 cent deduction"),
        );
        using ledger = openStorage(fixture.store, "read-only");

        // then: the owner has routed the exact decision, with no ledger answer before C exits
        await expect
          .poll(
            () =>
              ledger.read((tx) => tx.get("operator-answer-pending", ["task"])),
            { timeout: 3_000 },
          )
          .toMatchObject({
            decision: {
              runId: "task",
              planRef: ref,
              questionId: "deduction",
              generation: 1,
            },
          });
        expect(
          ledger.read((tx) =>
            tx.get("execution-answer", ["task", ref, "deduction", 1]),
          ),
        ).toBeNull();
        expect(
          fixture.cli(answer("1", "Use a conflicting deduction")).code,
        ).toBe(1);
        fixture.releaseIndependentCard();

        // and: the same foreground records one receipt while respecting the selected execution mode
        expect(await decision).toEqual({ code: 0, stderr: "" });
        const completed = await live;
        expect(completed.code, completed.stderr).toBe(0);
        const status = fixture.cli(["status", "task"]).data;
        expect(status).toMatchObject({
          sessionsStarted: mode === "automatic" ? 8 : 2,
          questions: [],
        });
        if (mode === "automatic") {
          expect(completed.stderr).toContain(
            "Question deduction (generation 1)",
          );
          expect(status.phase).toBe("ready");
        }
        const events = ledger.read((tx) =>
          tx.all<{ kind: string; id: string }>("event", ["task"]),
        );
        expect(
          events.filter(({ kind }) => kind === "execution-question-answered"),
        ).toHaveLength(1);
      } finally {
        fixture.releaseIndependentCard();
        await live;
      }
    } finally {
      fixture.dispose();
    }
  },
);
