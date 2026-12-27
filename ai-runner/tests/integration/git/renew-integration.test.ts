import { expect, it } from "vitest";
import {
  git,
  integration,
} from "../../../src/infrastructure/config/composition-git.js";
import { facts } from "../../../src/infrastructure/config/execution.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { joinCleanup } from "../../fixtures/cli/children.js";
import { gitProbeTimeout } from "./fixtures.js";
import { forkFixture } from "../../fixtures/workers/child.js";
import { withTask } from "./renewal.js";
import type { RenewalResponse } from "./renewal-process.js";
import { cliWorkspace } from "../../fixtures/cli/workspace.js";
import { approve } from "../../fixtures/delivery/approved.js";

it.for([false, true])(
  "observes renewal outside the writer and rechecks the run even when it changes during Git (%s)",
  { timeout: 10_000 },
  async (changeRun, context) => {
    using cleanup = joinCleanup(context);
    // given: two independently approved revisions share a registered task checkout
    const fixture = cliWorkspace();
    try {
      const first = approve(fixture, "task", fixture.draft());
      using store = openStorage(fixture.store);
      const prior = await withTask(store, fixture.operator, first, (c) => {
        const f = facts(c);
        return integration(c, f, git(c, f.owner));
      });
      const decision = (args: string[], input?: string) =>
        fixture.cli([...args, "--authorize"], input);
      expect(
        decision([
          "replan",
          "task",
          "--ref",
          first,
          "--reason",
          "Update the requirement",
        ]).code,
      ).toBe(0);
      const successor = JSON.parse(fixture.draft());
      successor.plan.goal = "Confirm the updated requirement";
      const save = decision(
        ["save-plan", "task", "--ref", first],
        JSON.stringify(successor),
      );
      expect(save.code, save.stderr).toBe(0);
      const ref = save.data.planRef as string;
      await withTask(store, fixture.operator, ref, async (c) => {
        expect(
          c.ports.recordPlanReview({
            id: "successor-review",
            runId: "task",
            planRef: ref,
            author: fixture.operator,
            reviewer: "fixture-successor-reviewer",
            passed: true,
          }),
        ).toBe("recorded");
      });
      expect(
        decision([
          "plan-review",
          "task",
          "--ref",
          ref,
          "--receipt",
          "successor-review",
        ]).code,
      ).toBe(0);
      expect(decision(["approve", "task", "--ref", ref]).code).toBe(0);

      // when: a real Git observation allows an unrelated database write
      await using probe = forkFixture<RenewalResponse>(
        new URL("./renewal-entry.mjs", import.meta.url),
        [
          fixture.store,
          fixture.operator,
          ref,
          changeRun ? "race" : "unchanged",
        ],
        {
          env: {
            HOME: fixture.root,
            TMPDIR: fixture.root,
            PATH: "/usr/bin:/bin",
          },
          execArgv: [],
          timeout: gitProbeTimeout(cleanup.deadline),
        },
      );
      const { outcomes, renewed } = await probe.receive();
      expect(await probe.closed).toEqual([0, null]);

      // then: unrelated writes finish, and a racing renewal preserves the prior checkout
      expect(outcomes).toEqual(["recorded"]);
      expect(store.read((tx) => tx.get("fixture-other-run", ["other"]))).toBe(
        "unblocked",
      );
      expect(renewed).toEqual(changeRun ? null : { ...prior, planRef: ref });
      expect(store.read((tx) => tx.get("worktree", [prior.id]))).toEqual({
        ...prior,
        planRef: changeRun ? first : ref,
      });
      expect(
        store.read((tx) =>
          tx.get("task-checkout-renewal", ["task", first, prior.id]),
        ) === null,
      ).toBe(changeRun);
      expect(fixture.git("rev-parse", prior.ref)).toBe(fixture.head);
    } finally {
      fixture.dispose();
    }
  },
);
