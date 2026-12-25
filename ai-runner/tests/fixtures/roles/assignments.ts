import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ModelAssignment,
  Owner,
} from "../../../src/domain/coordination/identity.js";
import { decideRoleLaunch } from "../../../src/domain/coordination/roles.js";
import {
  reserveAuthorized,
  type DeliveryReservationIntent,
} from "../../../src/domain/delivery/authorization.js";
import type {
  RoleAdmission,
  RoleThread,
} from "../../../src/interfaces/roles/index.js";
import {
  fixture as planFixture,
  integrationLookup,
  workflowFixture,
  readyStep,
  scheduling,
} from "../../unit/delivery/fixtures.js";
import { finding } from "../../unit/review/fixtures.js";

const roots: string[] = [];
export async function cleanRoles() {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
}

export const findings = {
  "must-fix": finding({
    id: "incorrect-refund",
    duplicateKey: "refund arithmetic",
  }),
  "should-fix": finding({
    id: "missing-deduction-test",
    duplicateKey: "deduction regression",
    priority: "should-fix",
  }),
  "nice-to-have": finding({
    id: "example",
    duplicateKey: "example",
    priority: "nice-to-have",
    severity: "minor",
  }),
};

export function priorThread(
  owner: Owner,
  attemptId: string,
  role: RoleThread["role"] = "implementer",
): RoleThread {
  return {
    ...owner,
    attemptId,
    assignmentId: `assignment-${attemptId}`,
    sessionId: `session-${attemptId}`,
    threadId: `thread-${attemptId}`,
    reservationId: `launch-${attemptId}`,
    role,
  };
}

export async function admission(
  approval: RoleAdmission["facts"]["approval"],
  assignment: ModelAssignment,
  version: number,
  observedHead: string,
  extras: Partial<Pick<RoleAdmission, "change" | "correction">> & {
    priorThreads?: readonly RoleThread[];
    ordinaryCheck?: RoleAdmission["facts"]["ordinaryCheck"];
  } = {},
): Promise<RoleAdmission> {
  if (approval.kind === "conflict" || approval.kind === "sync-review")
    throw Error("ordinary fixture");
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "runner-role-mapping-")),
  );
  roots.push(root);
  const projection = {
    directory: join(root, "projection"),
    access: assignment.worktree.access,
    object: assignment.input,
  };
  await mkdir(projection.directory, { mode: 0o700 });
  const launch = {
    assignment,
    expectedVersion: version,
    reservationId: `launch-${assignment.attemptId}`,
    observedHead,
    environment: {
      assignmentId: assignment.id,
      worktree: assignment.worktree,
      settings: assignment.requested,
      input: assignment.input,
      mode: "isolated" as const,
      gitWrite: false,
      stateWrite: false,
      restricted: true,
    },
  };
  const facts = {
    approval,
    assignment,
    registered: assignment.worktree,
    stateVersion: version,
    effectSlot: null,
    approvalProofId: approval.intent.approvalProofId,
    planReviewId: approval.intent.planReviewId,
    ...(extras.ordinaryCheck ? { ordinaryCheck: extras.ordinaryCheck } : {}),
  };
  const authorized = decideRoleLaunch(launch, facts);
  if (authorized.kind !== "eligible") throw Error(authorized.reason);
  return {
    launch,
    facts,
    reservation: authorized.reservation,
    projection,
    rules: "Use the evidence for the reserved card or stage.",
    maxPromptBytes: 32_768,
    ...(assignment.scope.kind === "card"
      ? {
          cardContext: {
            owner: {
              runId: assignment.runId,
              planRef: assignment.planRef,
              repository: assignment.repository,
            },
            version,
            reports: [],
            answers: [],
          },
        }
      : {}),
    priorThreads: extras.priorThreads ?? [],
    ...(extras.change ? { change: extras.change } : {}),
    ...(extras.correction ? { correction: extras.correction } : {}),
  };
}

export function assign(
  approval: Extract<
    RoleAdmission["facts"]["approval"],
    { kind: "delivery" | "correction" | "ordinary-review" }
  >,
): ModelAssignment {
  const { intent } = approval;
  const active = intent.state.history.at(-1)!;
  const review = approval.kind === "ordinary-review" ? approval.intent : null;
  const role =
    approval.kind === "delivery"
      ? "implementer"
      : approval.kind === "correction"
        ? "correction"
        : "reviewer";
  const cardId =
    approval.kind === "ordinary-review"
      ? approval.intent.subject.cardId
      : approval.intent.cardId;
  const owner = {
    repository: intent.state.repository,
    runId: intent.state.runId,
    planRef: active.ref,
  };
  return {
    ...owner,
    id: review?.assignmentId ?? `assignment-${intent.attemptId}`,
    actor: review?.reviewer ?? "worker",
    role,
    attemptId: intent.attemptId,
    sessionId: `session-${intent.attemptId}`,
    generation: intent.step.generation,
    profileId: active.profile.id,
    requested:
      active.profile.roles[role === "reviewer" ? "reviewer" : "implementer"],
    scope: cardId ? { kind: "card", cardId } : { kind: "stage" },
    files: review
      ? []
      : active.profile.cards.find(({ id }) => id === cardId)!.allowedFiles,
    worktree: {
      ...owner,
      id: `view-${intent.attemptId}`,
      claimId: `claim-${intent.attemptId}`,
      path: `/fixture/roles/${intent.attemptId}`,
      ref: `refs/heads/roles/${intent.attemptId}`,
      head: intent.observedHead,
      attemptId: intent.attemptId,
      generation: intent.step.generation,
      access: review ? "read" : "write",
    },
    input: review?.candidate ?? intent.observedHead,
    reviewId: review ? `review-${intent.attemptId}` : null,
    ...(review
      ? {
          reviewSubject: {
            worker: review.worker,
            ref: review.candidateRef,
            head: review.observedHead,
            claimId: review.reservation?.claimId ?? null,
            generation: review.reservation?.generation ?? null,
            workerAttemptId: review.workerAttemptId,
          },
        }
      : {}),
    toolPolicy: "restricted-v1",
  };
}

export async function authorAdmission(dependent = false) {
  const prior = workflowFixture();
  const f = dependent ? prior.input : planFixture();
  const intents: DeliveryReservationIntent[] = [];
  const reserved = await reserveAuthorized(f, {
    ...integrationLookup(prior.a, prior.c),
    step: readyStep(),
    schedule: () => scheduling(),
    activeEffects: () => [],
    async apply(intent) {
      intents.push(intent);
      return { kind: "recorded" };
    },
  });
  if (reserved.kind !== "reserved")
    throw Error("fixture implementation reservation");
  const intent = intents[0]!;
  const approval = { kind: "delivery" as const, intent };
  return admission(
    approval,
    assign(approval),
    intent.expectedVersion + 1,
    intent.observedHead,
  );
}
