import { expect } from "vitest";
import { recordEffect } from "../../../src/domain/coordination/effects.js";
import { ordinaryCheckKey } from "../../../src/domain/coordination/ordinary-checks.js";
import { recordOrdinaryReview } from "../../../src/domain/coordination/ordinary-delivery.js";
import { transitionPlan } from "../../../src/domain/plans/transition.js";
import {
  recordRoleCompletion,
  type RoleCompletionIntent,
} from "../../../src/domain/coordination/roles.js";
import { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import { bump, currentRun } from "../../../src/infrastructure/sqlite/ledger.js";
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

/** Restore the checked correction checkpoint before taking the real SQLite
 * reservation, observation and completion paths for the next reviewer. */
export async function freshReviewLedger(
  input: RoleAdmission,
  prepared: PreparedRole,
  worker?: RoleCompletionIntent,
  workerOutput?: CorrectionOutput,
) {
  const resources = new DisposableStack();
  try {
    const temp = resources.use(temporaryHome());
    const store = resources.use(openSqliteRunner(temp.home));
    const seed = resources.use(openStorage(temp.home));
    const approval = prepared.approval;
    const packet = prepared.correction;
    if (approval.kind !== "ordinary-review")
      throw Error("expected ordinary review");
    const { intent, expected } = approval;
    const f = fixture(intent.scope.kind);
    const { subject, state, links, version, phase } = expected.run;
    const { owner, origin } = subject;
    const active = state.history.at(-1)!;
    const { assignment: a } = prepared.request;
    const work = worker?.evidence.observation;
    const key = [owner.runId, owner.planRef];
    if (
      (origin && !intent.reservation) ||
      (packet && (!origin || work?.assignment.attemptId !== origin.attemptId))
    )
      throw Error("expected verified review subject");
    expect(
      seed.write((tx) => {
        tx.insert("run", [owner.runId], {
          state,
          version,
          phase,
          sessionsStarted: intent.started,
          spentUsd: intent.spentUsd,
        });
        tx.insert("ordinary-subject", key, expected.run);
        tx.insert("links", key, links);
        tx.insert("schedule", key, intent.schedule);
        tx.insert("contributors", key, intent.contributors);
        tx.insert(
          "authority",
          [owner.runId, intent.authority.proofId],
          intent.authority,
        );
        tx.insert("plan-review", [active.review!.receiptId], {
          id: active.review!.receiptId,
          runId: owner.runId,
          planRef: owner.planRef,
          author: active.plan.author,
          reviewer: active.review!.reviewer,
          passed: true,
        });
        tx.insert("plan-approval", [owner.runId, active.approval!.proofId], {
          owner,
          reviewId: active.review!.receiptId,
          authority: { actor: state.owner, proofId: active.approval!.proofId },
        });
        tx.insert(
          "ordinary-gate",
          ordinaryCheckKey(subject),
          expected.proof.gate,
        );
        for (const record of expected.proof.records)
          tx.insert("ordinary-check", [record.attempt.id], record);
        for (const link of links)
          tx.insert("integration", [link.id], f.port.integration!(link.id));
        if (origin && intent.reservation) {
          tx.insert(
            "worker-reservation",
            [origin.attemptId],
            intent.reservation,
          );
          tx.insert("claim", [origin.claimId], {
            id: origin.claimId,
            generation: origin.generation,
            runId: owner.runId,
            planRef: owner.planRef,
            cardId: origin.cardId,
            attemptId: origin.attemptId,
            head: subject.head,
          });
          tx.insert(
            "model-assignment",
            [origin.attemptId],
            work?.assignment ?? {
              ...owner,
              actor: origin.worker,
              attemptId: origin.attemptId,
            },
          );

          tx.insert("worker-completion", [origin.attemptId], {
            runId: owner.runId,
            planRef: owner.planRef,
            cardId: origin.cardId,
            attemptId: origin.attemptId,
            claimId: origin.claimId,
            generation: origin.generation,
            kind: "role-completion",
            outcome: "completed",
            candidate: subject.tree,
            ref: subject.ref,
            worker: origin.worker,
          });
          tx.insert("worker-exit", [origin.attemptId], {
            owner,
            origin,
            status: "stopped",
            sourceId: subject.sourceId,
            head: subject.head,
            tree: subject.tree,
            ref: subject.ref,
            observedVersion: version,
          });
        }
        if (packet && origin && work && worker && workerOutput) {
          tx.insert(
            "correction-reservation",
            [origin.attemptId],
            packet.reservation,
          );
          tx.insert(
            "correction-start",
            [...key, origin.cardId],
            [origin.attemptId],
          );
          tx.insert("role-result", [owner.runId, origin.attemptId], worker);
          tx.insert("role-observation", [work.observationId], work);
          tx.insert(
            "role-observation-used",
            [work.observationId],
            worker.transition.id,
          );
          tx.insert("role-structured-output", [work.observationId], {
            assignmentId: work.assignment.id,
            reservationId: work.reservationId,
            output: workerOutput,
          });
        }
        tx.insert("review-subject", key, intent.subject);
        tx.insert("worktree", [a.worktree.id], a.worktree);
        tx.insert(
          "step",
          [...key, "reviewer", intent.scope.kind, origin?.cardId ?? null],
          intent.step,
        );
        if (intent.priorAttempt)
          tx.insert(
            "prior-attempt",
            [intent.priorAttempt.attemptId],
            intent.priorAttempt,
          );
      }),
    ).toBe("recorded");
    const fence = store.claimSupervisor(owner.runId, null)!;
    const { ordinary, roles, effects } = store.run(fence);
    const now = () => store.readRun(owner.runId)!.version;
    expect(await ordinary.port.reserveReview({ intent, expected })).toEqual({
      kind: "recorded",
    });
    expect(roles.bindAssignment(a)).toBe("recorded");
    expect(roles.reserveLaunch(input.launch)).toBe("recorded");
    const reservationId = prepared.reservation.id;
    const authority = {
      owner,
      reservationId,
      executor: "executor",
      leaseId: "review-lease",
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
      async observeStart() {
        const effect = effects.facts(reservationId)!;
        const observation = {
          id: "observed-start",
          reservationId,
          owner,
          target: effect.reservation.target,
          status: "observed" as const,
          result: {
            kind: "model-started" as const,
            assignment: a,
            sessionId: a.sessionId,
          },
        };
        expect(effects.observe(observation)).toBe("recorded");
        expect(
          await recordEffect(
            {
              kind: "recover",
              expectedVersion: now(),
              reservation: effect.reservation,
              observation,
            },
            effects.facts(reservationId),
            effects.port,
          ),
        ).toMatchObject({
          kind: "reconciled",
          state: "observed",
          disposition: "recover",
        });
      },
      current(settlement: RoleSettlement): RoleSettlement {
        const effect = effects.facts(reservationId)!;
        if (
          effect.reservation.target.kind !== "model" ||
          (effect.state !== "executing" &&
            effect.state !== "uncertain" &&
            effect.state !== "observed")
        )
          throw Error(`unexpected review effect ${effect.state}`);
        const command = { ...settlement.command, expectedVersion: now() };
        return {
          ...settlement,
          command,
          facts: {
            version: now(),
            role: {
              reservation: {
                ...effect.reservation,
                target: effect.reservation.target,
              },
              state: effect.state,
            },
            previous: roles.result(owner, a.attemptId),
          },
          ordinaryCheck: effect.ordinaryCheck!,
        };
      },
      holdForOwner() {
        expect(
          seed.write((tx) =>
            bump(tx, currentRun(tx, owner.runId)!, { phase: "paused" }),
          ),
        ).toBe("recorded");
      },
      removeCurrentChecks() {
        expect(
          seed.write((tx) => {
            tx.put("ordinary-gate", ordinaryCheckKey(subject), {
              ...expected.proof.gate,
              current: [],
            });
            bump(tx, currentRun(tx, owner.runId)!);
          }),
        ).toBe("recorded");
      },
      async recordUncertainty(
        settlement: RoleSettlement,
        observation: StoppedRole,
      ) {
        expect(roles.observe(observation)).toBe("recorded");
        expect(
          await recordRoleCompletion(
            settlement.command,
            roles.completionFacts(settlement.command)!,
            roles.completionPort(),
          ),
        ).toMatchObject({ kind: "recorded" });
        expect(store.readRun(owner.runId)?.phase).toBe("paused");
        expect(effects.facts(reservationId)?.state).toBe("uncertain");
      },
      observe(observation: StoppedRole, output?: CorrectionOutput) {
        return roles.observe(observation, output);
      },
      recordUsage: roles.recordUsage,
      state() {
        return {
          version: now(),
          phase: store.readRun(owner.runId)?.phase,
          spentUsd: store.readRun(owner.runId)?.spentUsd,
          effect: effects.facts(reservationId)?.state,
          completion: roles.result(owner, a.attemptId),
          rejection: roles.rejectedStructuredOutput(reservationId),
          codeReview: ordinary.port.codeReview(a.reviewId!),
          usage: store.outbox.usage(owner.runId),
        };
      },
      async replan(authority = intent.authority) {
        return transitionPlan(
          {
            action: "replan",
            expectedStateVersion: now(),
            eventId: "owner-replans-after-review",
            authority,
            command: {
              state: store.readRun(owner.runId)!.state,
              digest: f.digest,
              operator: state.owner,
              planRef: owner.planRef,
              at: "2027-01-01T00:01:00Z",
              reason: "Revise the approved plan after the rejected review.",
            },
          },
          store.run(fence).transition,
        );
      },
      recordRejected(observation: StoppedRole, output: CorrectionOutput) {
        expect(roles.observe(observation, output)).toBe("recorded");
        const version = now();
        expect(roles.observe(observation, output)).toBe("recorded");
        expect(
          roles.observe(
            {
              ...observation,
              observationId: "replacement-review-observation",
            },
            output,
          ),
        ).toBe("conflict");
        expect(now()).toBe(version);
        return {
          rejection: roles.rejectedStructuredOutput(reservationId),
          phase: store.readRun(owner.runId)?.phase,
          spentUsd: store.readRun(owner.runId)?.spentUsd,
          usage: store.outbox.usage(owner.runId),
          effect: effects.facts(reservationId)?.state,
          completion: roles.result(owner, a.attemptId),
          audit: store.events(owner.runId),
          codeReview: ordinary.port.codeReview(a.reviewId!),
          recheck: packet
            ? ordinary.port.correctionRecheck(packet.correlationId)
            : null,
        };
      },
      async record(
        settlement: RoleSettlement,
        observation: StoppedRole,
        output?: CorrectionOutput,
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
        if (observation.result.kind !== "review")
          throw Error("expected ordinary review evidence");
        const phaseAfterCompletion = store.readRun(owner.runId)?.phase;
        const general = await recordOrdinaryReview(
          {
            state,
            digest: f.digest,
            planRef: owner.planRef,
            operator: state.owner,
            authority: intent.authority,
            expectedVersion: now(),
            phase: "checked",
            attemptId: a.attemptId,
            eventId: "ordinary-review-closed",
            kind: "review",
            submission: observation.result.submission,
          },
          f.digest,
          roles.reviewFacts(observation.observationId)!,
          ordinary.port,
        );
        const completion = roles.result(owner, a.attemptId);
        if (!packet || !work || !origin)
          return {
            general,
            completion,
            phaseAfterCompletion,
            phase: store.readRun(owner.runId)?.phase,
            recordedReview: ordinary.reviewResult(a.attemptId),
            correctionTrigger: origin
              ? ordinary.port.currentCorrection!(
                  owner.runId,
                  owner.planRef,
                  origin.cardId,
                )
              : null,
            codeReview: ordinary.port.codeReview(a.reviewId!),
            recheck: null,
            correctionOutcome: null,
          };
        expect(ordinary.port.codeReview(a.reviewId!)).toBeNull();
        expect(
          ordinary.recordCorrectionRecheck({
            owner,
            expectedVersion: now(),
            correctionAttemptId: origin.attemptId,
            reviewerAttemptId: a.attemptId,
            workerObservationId: work.observationId,
            reviewerObservationId: observation.observationId,
          }),
        ).toBe("recorded");
        return {
          general,
          completion,
          phase: store.readRun(owner.runId)?.phase,
          codeReview: ordinary.port.codeReview(a.reviewId!),
          recheck: ordinary.port.correctionRecheck(packet.correlationId),
          correctionOutcome: ordinary.correctionOutcome(packet.correlationId),
        };
      },
      [Symbol.dispose]: () => resources.dispose(),
    };
  } catch (error) {
    resources.dispose();
    throw error;
  }
}
