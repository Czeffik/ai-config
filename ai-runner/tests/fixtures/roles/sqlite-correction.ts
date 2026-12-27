import { expect } from "vitest";
import { recordEffect } from "../../../src/domain/coordination/effects.js";
import {
  ordinaryCheckKey,
  reserveOrdinaryCheck,
  type OrdinaryCheckSubject,
} from "../../../src/domain/coordination/ordinary-checks.js";
import {
  recordRoleCompletion,
  type RoleCompletionIntent,
} from "../../../src/domain/coordination/roles.js";
import {
  checkBinding,
  newCheckGate,
} from "../../../src/domain/conflicts/checks.js";
import { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import type {
  PreparedRole,
  RoleAdmission,
  RoleSettlement,
} from "../../../src/interfaces/roles/index.js";
import { fixture } from "../../unit/coordination/ordinary-check-fixtures.js";
import { temporaryHome } from "../../integration/sqlite/fixtures.js";
import { recordBlockerQuestion } from "./sqlite-blocker.js";

type StoppedRole = RoleCompletionIntent["evidence"]["observation"];
type CorrectionOutput = Parameters<
  ReturnType<ReturnType<typeof openSqliteRunner>["run"]>["roles"]["observe"]
>[1];

/** Restore a reserved correction with its independently recorded trigger. */
export async function correctionLedger(
  input: RoleAdmission,
  prepared: PreparedRole,
) {
  const resources = new DisposableStack();
  try {
    const temp = resources.use(temporaryHome());
    const store = resources.use(openSqliteRunner(temp.home));
    const seed = resources.use(openStorage(temp.home));
    const { approval, correction } = prepared;
    if (
      approval.kind !== "correction" ||
      !correction ||
      !approval.intent.review
    )
      throw Error("expected a review-triggered correction");
    const { intent } = approval;
    const previous = input.correction?.previousChecks[0];
    if (!previous) throw Error("expected the original check");
    const { state, links, schedule } = intent;
    const { subject } = previous.attempt;
    const { owner } = subject;
    const { runId, planRef } = owner;
    const { assignment: a, reservationId } = prepared.request;
    const w = a.worktree;
    const active = state.history.at(-1)!;
    const key = [runId, planRef];
    const step = [...key, "correction", "card", intent.cardId];
    const view = {
      subject,
      links,
      target: null,
      workerEffects: schedule.workerEffects,
      blockedCards: schedule.blockedCards,
      corrections: schedule.corrections,
    };
    const f = fixture("card");
    const gate = {
      ...newCheckGate(subject),
      current: [checkBinding(previous)],
    };
    expect(
      seed.write((tx) => {
        tx.insert("run", [runId], {
          state,
          version: input.launch.expectedVersion,
          phase: "fixing",
          sessionsStarted: intent.started + 1,
          spentUsd: intent.spentUsd,
        });
        tx.insert("ordinary-subject", key, view);
        tx.insert("links", key, links);
        tx.insert("schedule", key, schedule);
        if (subject.origin)
          tx.insert("contributors", key, [
            {
              runId,
              planRef,
              cardId: intent.cardId,
              attemptId: subject.origin.attemptId,
              actor: subject.origin.worker,
              role: "implementer",
            },
          ]);
        tx.insert("claim", [w.claimId], {
          id: w.claimId,
          generation: w.generation,
          runId,
          planRef,
          cardId: intent.cardId,
          attemptId: a.attemptId,
          head: w.head,
        });

        tx.insert(
          "authority",
          [runId, intent.authority.proofId],
          intent.authority,
        );
        tx.insert("plan-review", [active.review!.receiptId], {
          id: active.review!.receiptId,
          runId,
          planRef,
          author: active.plan.author,
          reviewer: active.review!.reviewer,
          passed: true,
        });
        tx.insert("plan-approval", [runId, active.approval!.proofId], {
          owner,
          reviewId: active.review!.receiptId,
          authority: { actor: state.owner, proofId: active.approval!.proofId },
        });
        tx.insert("blocking-review", [correction.reservation.sourceReceiptId], {
          evidence: intent.review,
          proof: { gate },
        });
        tx.insert("ordinary-gate", ordinaryCheckKey(subject), gate);
        tx.insert("ordinary-check", [previous.attempt.id], previous);
        for (const link of links)
          tx.insert("integration", [link.id], f.port.integration!(link.id));
        tx.insert(
          "correction-reservation",
          [a.attemptId],
          correction.reservation,
        );
        tx.insert("correction-start", [...key, intent.cardId], [a.attemptId]);
        tx.insert(
          "correction-base-tree",
          [a.attemptId],
          correction.reservation.originalTree,
        );
        tx.insert("role-approval", [a.attemptId], approval);
        tx.insert("role-step", [a.attemptId], step);
        tx.insert("step", step, { ...intent.step, status: "reserved" });
        tx.insert("worktree", [w.id], w);
        tx.insert("worker-reservation", [a.attemptId], {
          runId,
          planRef,
          cardId: intent.cardId,
          attemptId: a.attemptId,
          claimId: w.claimId,
          generation: w.generation,
          role: "implementer",
          scope: "card",
          step: "correction",
          path: w.path,
          head: w.head,
          status: "registered",
        });
      }),
    ).toBe("recorded");
    const fence = store.claimSupervisor(runId, null)!;
    const { ordinary, roles, effects } = store.run(fence);
    const now = () => store.readRun(runId)!.version;
    expect(roles.bindAssignment(a)).toBe("recorded");
    expect(roles.reserveLaunch(input.launch)).toBe("recorded");
    const authority = {
      owner,
      reservationId,
      executor: "executor",
      leaseId: "correction-lease",
      until: 10,
    };
    expect(effects.authorize(authority)).toBe("recorded");
    expect(
      await recordEffect(
        {
          kind: "start",
          expectedVersion: now(),
          reservation: prepared.reservation,
          authority,
          observation: null,
          now: 1,
        },
        effects.facts(reservationId),
        effects.port,
      ),
    ).toMatchObject({ kind: "started" });

    return {
      recordQuestion(settlement: RoleSettlement, observation: StoppedRole) {
        return recordBlockerQuestion(
          store,
          store.run(fence),
          { state, links, authority: intent.authority },
          f.digest,
          settlement,
          observation,
        );
      },
      current(settlement: RoleSettlement): RoleSettlement {
        const command = { ...settlement.command, expectedVersion: now() };
        expect(roles.reviewFacts(command.observationId)).toBeNull();
        expect(roles.completionFacts(command)).toBeNull();
        return {
          ...settlement,
          command,
          facts: {
            version: now(),
            role: { reservation: prepared.reservation, state: "executing" },
            previous: null,
          },
        };
      },
      recordRejected(observation: StoppedRole, output: CorrectionOutput) {
        expect(roles.observe(observation, output)).toBe("recorded");
        return {
          phase: store.readRun(runId)?.phase,
          rejection: roles.rejectedStructuredOutput(reservationId),
        };
      },
      async record(
        settlement: RoleSettlement,
        observation: StoppedRole,
        output: CorrectionOutput,
      ) {
        expect(roles.observe(observation, output)).toBe("recorded");
        const command = { ...settlement.command, expectedVersion: now() };
        expect(
          await recordRoleCompletion(
            command,
            roles.completionFacts(command)!,
            roles.completionPort(),
          ),
        ).toMatchObject({ kind: "recorded" });
        const phase = store.readRun(runId)?.phase;
        if (observation.result.kind !== "candidate")
          throw Error("expected stopped correction tree");
        const corrected: OrdinaryCheckSubject = {
          ...subject,
          phase: "ordinary-card",
          tree: observation.result.tree,
          ref: w.ref.replace(/^refs\/heads\//, ""),
          generation: now(),
          sourceId: "observed-correction",
          origin: {
            cardId: intent.cardId,
            attemptId: a.attemptId,
            generation: w.generation,
            path: w.path,
            worker: a.actor,
            claimId: w.claimId,
          },
        };
        expect(
          ordinary.observeSubject({ ...view, subject: corrected }, now(), {
            owner,
            origin: corrected.origin,
            sourceId: corrected.sourceId,
            status: "stopped",
            tree: corrected.tree,
            head: corrected.head,
            ref: corrected.ref,
            observedVersion: now(),
          }),
        ).toBe(phase === "paused" ? "conflict" : "recorded");
        const check = await reserveOrdinaryCheck(
          {
            ...f.request("next-check"),
            owner,
            subject: corrected,
            expectedVersion: now(),
          },
          f.digest,
          ordinary.port,
        );
        return {
          completion: roles.result(owner, a.attemptId),
          phase,
          check,
          outcome: ordinary.correctionOutcome(correction.correlationId),
        };
      },
      [Symbol.dispose]: () => resources.dispose(),
    };
  } catch (error) {
    resources.dispose();
    throw error;
  }
}
