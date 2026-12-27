import { verifiedStoppedUsage } from "./usage-thread.js";
import { reportPrices } from "./comparison-prices.js";
import { constants, realpathSync } from "node:fs";
import { open, writeFile } from "node:fs/promises";
import { z } from "zod";
import { serializePrivateReport } from "../../interfaces/reports/private-report.js";
import { reportRoleValue } from "../../interfaces/roles/report.js";
import type { ReportSnapshot } from "../../interfaces/reports/private-report.js";
import {
  reconcileExternalClaims,
  type ExternalDisposition,
} from "../../domain/usage/external-comparison.js";
import {
  importLocalUsage,
  projectTeamUsageWithRows,
} from "../usage-import/local.js";
import {
  reportAttemptEvidence,
  reportCompletion,
} from "./composition-report-attempts.js";
import { projectExternalReport } from "./composition-report-external.js";
import { reportedRunDuration } from "./composition-report-time.js";
import type {
  ImportedUsage,
  OperatorUsageBinding,
} from "../usage-import/local.js";
import { withLocalRun } from "../processes/local-supervisor.js";
import { assertApproval, ownedRun, readOwnedRun } from "./store.js";
import type { AcceptanceTime } from "./store.js";
import { same, sameOwner } from "../../domain/coordination/identity.js";
import type { ModelAssignment } from "../../domain/coordination/identity.js";
import type { RoleCompletionIntent } from "../../domain/coordination/roles.js";
import { humanAttestation } from "../../domain/evidence.js";
import { evaluatePlanAuthorization } from "../../domain/plans/lifecycle.js";
import type {
  OrdinaryVerificationPosition,
  OrdinaryVerificationRecord,
} from "../../domain/coordination/ordinary-delivery.js";
import type {
  SyncHeadReceipt,
  SyncReviewRecord,
  SyncedVerificationRecord,
} from "../../domain/conflicts/sync.js";
import type {
  EffectIntent,
  EffectSlot,
} from "../../domain/coordination/effects.js";
import type { CommitProof } from "../../domain/delivery/links.js";
import type { Subject } from "../../domain/delivery/subject.js";
import type { ReviewEvidence } from "../../domain/operations.js";
import { reviewReceipt } from "../../domain/delivery/review-binding.js";
import type { CheckpointFinding } from "../../interfaces/cli/checkpoint.js";
import {
  authority,
  digest,
  planReviewMatches,
  requireRun,
  runOwner,
  writeRun,
} from "../sqlite/ledger.js";
import type { Approval, Reader } from "../sqlite/ledger.js";
import { Conflict, requireCurrent } from "../sqlite/storage.js";
import type { UsageInventory } from "../sqlite/outbox.js";
import { readCurrentSyncReview } from "../sqlite/sync.js";
import { basename, dirname, isAbsolute, join } from "node:path";
import { CliError, confirmation, required } from "../../interfaces/cli/cli.js";
import type { Request } from "../../interfaces/cli/cli.js";
import type { Run } from "../sqlite/ledger.js";
import type { Storage, Transaction } from "../sqlite/storage.js";
import { isInside } from "./repository.js";
import type { RuntimeStop } from "./composition-role-runtime.js";

function stoppedReview(tx: Reader, run: Run, id: string) {
  const role = tx.get<RoleCompletionIntent>("review-submission-result", [id]);
  const observation = role?.evidence.observation;
  const assignment = observation?.assignment;
  const review = role?.evidence.review;
  const owner = runOwner(run);
  if (
    !role ||
    !observation ||
    !assignment ||
    !review ||
    !("findings" in review) ||
    assignment.role !== "reviewer" ||
    assignment.reviewId !== id ||
    assignment.runId !== owner.runId ||
    assignment.repository !== owner.repository ||
    !run.state.history.some(({ ref }) => ref === assignment.planRef) ||
    observation.exit !== "stopped" ||
    observation.result.kind !== "review" ||
    role.effect !== "observed" ||
    !same(role.expected.reservation.target.assignment, assignment) ||
    !same(tx.get("role-result", [owner.runId, assignment.attemptId]), role) ||
    !same(
      tx.get("role-observation", [observation.observationId]),
      observation,
    ) ||
    tx.get("role-observation-used", [observation.observationId]) !==
      role.transition.id ||
    !same(tx.get("result-event", [role.event.id]), role)
  )
    return null;
  const effect = tx.get<EffectSlot>("effect", [observation.reservationId]);
  if (
    effect?.state !== "observed" ||
    !same(effect.reservation, role.expected.reservation)
  )
    return null;
  const findings = review.findings.flatMap(({ reports }) =>
    reports.map(
      (finding) =>
        ({
          id: finding.id,
          receiptId: id,
          candidate: assignment.input,
          priority: finding.priority,
          location: finding.location,
          impact: finding.impact,
          evidence: [finding.evidence],
          resolution: finding.resolution,
        }) satisfies CheckpointFinding,
    ),
  );
  return { assignment, role, findings };
}

function matchesSyncReview(
  sync: SyncReviewRecord,
  id: string,
  role: RoleCompletionIntent,
  assignment: ModelAssignment,
) {
  return (
    sync.id === id &&
    same(sync.completion, role) &&
    same(sync.approval.assignment, assignment) &&
    same(sync.effect.reservation, role.expected.reservation) &&
    sync.effect.state === "observed"
  );
}

function validateOrdinaryReview(
  tx: Reader,
  id: string,
  assignment: RoleCompletionIntent["evidence"]["observation"]["assignment"],
) {
  const ordinary = reviewReceipt.safeParse(tx.get("code-review", [id]));
  if (
    ordinary.success &&
    ordinary.data.runId === assignment.runId &&
    ordinary.data.review.id === id &&
    ordinary.data.review.planRef === assignment.planRef &&
    ordinary.data.review.attemptId === assignment.attemptId &&
    ordinary.data.review.candidate === assignment.input
  )
    return ordinary.data;
  return null;
}

export function localReviewEvidence(tx: Reader, run: Run, id: string) {
  const verified = stoppedReview(tx, run, id);
  if (!verified) return null;
  const { assignment, role, findings } = verified;
  const sync = tx.get<SyncReviewRecord>("sync-review", [id]);
  if (sync && matchesSyncReview(sync, id, role, assignment))
    return { kind: "sync-review", receipt: sync, findings };
  const ordinary = validateOrdinaryReview(tx, id, assignment);
  if (ordinary) return { kind: "code-review", receipt: ordinary, findings };
  return { kind: "review-observation", receipt: role, findings };
}

export function currentReviewFindings(tx: Reader, run: Run, head: string) {
  if (run.state.history.at(-1)?.status !== "approved") return [];
  const owner = runOwner(run);
  const scope = [owner.runId, owner.planRef];
  const relevant = new Map<string, string>();
  const links = tx.get<readonly CommitProof["link"][]>("links", scope) ?? [];
  for (const link of links) {
    const integrated = tx.get<CommitProof>("integration", [link.id]);
    if (
      link.runId === owner.runId &&
      link.planRef === owner.planRef &&
      tx.get("integrated-card", [...scope, link.cardId]) === link.id &&
      same(integrated?.link, link)
    )
      relevant.set(link.review.id, link.candidate);
  }
  const position = tx.get<OrdinaryVerificationPosition>(
    "verification-position",
    scope,
  );
  if (
    position?.currentId &&
    ["verified", "ready", "accepted"].includes(run.phase)
  ) {
    const ordinary = tx.get<OrdinaryVerificationRecord>(
      "ordinary-verification",
      [position.currentId],
    );
    const sync = tx.get<SyncedVerificationRecord>("synced-verification", [
      position.currentId,
    ]);
    const verification = ordinary?.verification ?? sync?.verification;
    if (
      verification?.id === position.currentId &&
      verification.runId === owner.runId &&
      verification.planRef === owner.planRef &&
      verification.head === head
    ) {
      if (
        ordinary &&
        same(
          tx.get("code-review", [ordinary.review.review.id]),
          ordinary.review,
        )
      )
        relevant.set(ordinary.review.review.id, verification.candidate);
      const review = sync?.evidence.review;
      if (review && same(tx.get("sync-review", [review.id]), review))
        relevant.set(review.id, verification.candidate);
    }
  }
  for (const correction of tx.all<{
    head: string;
    runId: string;
    evidence: ReviewEvidence;
  }>("current-correction", scope)) {
    const { evidence } = correction;
    const original = tx.get<{ evidence: ReviewEvidence }>("blocking-review", [
      evidence.id,
    ]);
    if (
      correction.runId === owner.runId &&
      correction.head === head &&
      evidence.planRef === owner.planRef &&
      same(original?.evidence, evidence)
    )
      relevant.set(evidence.id, evidence.candidate);
  }
  if (run.phase === "paused") {
    const subject = tx.get<Subject>("review-subject", scope);
    const ordinary =
      subject?.reviewId && stoppedReview(tx, run, subject.reviewId);
    if (
      subject?.reviewId &&
      ordinary &&
      ordinary.role.state === "paused" &&
      ordinary.assignment.attemptId === subject.reviewAttemptId &&
      subject.runId === owner.runId &&
      subject.planRef === owner.planRef &&
      subject.head === head
    )
      relevant.set(subject.reviewId, subject.candidate);
    const synced = tx.get<SyncHeadReceipt>("sync-head-current", scope);
    const { reviewSlot } = readCurrentSyncReview(tx, owner, synced);
    const id = reviewSlot?.assignment.reviewId;
    if (id && reviewSlot.binding.taskHead === head) {
      const verified = stoppedReview(tx, run, id);
      if (
        verified?.role.state === "paused" &&
        same(verified.assignment, reviewSlot.assignment)
      )
        relevant.set(id, verified.assignment.input);
    }
  }
  return [...relevant].flatMap(([id, candidate]) => {
    const record = stoppedReview(tx, run, id);
    return record &&
      sameOwner(record.assignment, owner) &&
      record.assignment.input === candidate
      ? record.findings
      : [];
  });
}

const usageLabel = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);

const costCategory = z.enum([
  "planning",
  "plan-review",
  "coordination",
  "setup",
  "manual",
]);

const usageBinding = z.strictObject({
  version: z.literal(1),
  runId: usageLabel,
  planRef: usageLabel,
  source: z.strictObject({
    kind: z.enum(["client-export", "provider-export"]),
    id: usageLabel,
    digest: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  roster: z.partialRecord(
    costCategory,
    z.enum(["absent", "present", "unknown"]),
  ),
  segments: z
    .array(
      z.strictObject({
        category: costCategory,
        sessionId: usageLabel,
        segmentId: usageLabel,
        assignmentId: usageLabel,
        attemptId: usageLabel,
        start: z.iso.datetime(),
        end: z.iso.datetime(),
        pricingSource: usageLabel.nullable(),
      }),
    )
    .min(1)
    .max(1024),
});

type UsageBinding = z.infer<typeof usageBinding>;

type Inventory = OperatorUsageBinding["inventory"];

type ProjectedExecution = Parameters<typeof projectTeamUsageWithRows>[2];

function canonicalCharge(chargeUsd: string | null) {
  if (chargeUsd === null) return null;
  const [whole, fraction = ""] = chargeUsd.split(".");
  const trimmed = fraction.replace(/0+$/, "");
  return trimmed ? `${whole}.${trimmed}` : whole!;
}

function verifiedUnstartedSyncRole(
  tx: Reader,
  assignment: ModelAssignment,
  effectId: string,
  slot: EffectSlot | null,
) {
  if (slot?.state !== "verified-absent") return false;
  const { id, owner, target } = slot.reservation;
  if (
    id !== effectId ||
    target.kind !== "model" ||
    !target.sync ||
    !sameOwner(owner, assignment) ||
    !same(target.assignment, assignment)
  )
    return false;
  const absence = tx.get<NonNullable<EffectIntent["observation"]>>(
    "effect-current-observation",
    [id],
  );
  // An exact terminal observation must agree with the SDK and role evidence.
  return (
    absence?.status === "absent" &&
    absence.reservationId === id &&
    same(absence.owner, owner) &&
    same(absence.target, target) &&
    same(tx.get("effect-observation", [absence.id]), absence) &&
    !tx.get("codex-launch", [id]) &&
    !tx.get("codex-artifacts", [id]) &&
    !tx.get("codex-thread", [owner.runId, id]) &&
    !tx.get("runtime-stop", [id]) &&
    !tx.get("role-result", [owner.runId, assignment.attemptId]) &&
    !tx.get("pending-role-output", [id]) &&
    !tx.get("role-stopped-output", [id])
  );
}

function executionInventory(tx: Reader, run: Run) {
  const runId = run.state.runId;
  const plans = run.state.history.flatMap((plan) =>
    plan.review && plan.approval
      ? [
          {
            runId,
            approvedRef: plan.ref,
            planningRevision: String(plan.revision),
          },
        ]
      : [],
  );
  const assignments = tx
    .all<ModelAssignment>("model-assignment")
    .filter((a) => a.runId === runId && a.repository === run.state.repository);
  const items = assignments.flatMap((assignment) => {
    const plan = plans.find(
      ({ approvedRef }) => approvedRef === assignment.planRef,
    );
    if (!plan) return [];
    const completed = reportCompletion(tx, assignment);
    const effectId = tx.get<string>("effect-key", [
      runId,
      "model",
      assignment.attemptId,
    ]);
    const slot = effectId ? tx.get<EffectSlot>("effect", [effectId]) : null;
    const runtimeStop = effectId
      ? tx.get<RuntimeStop>("runtime-stop", [effectId])
      : null;
    const stop =
      runtimeStop?.observation.exit === "stopped" &&
      slot?.reservation.target.kind === "model" &&
      same(slot.reservation.target.assignment, assignment) &&
      same(runtimeStop.reservation, slot.reservation)
        ? runtimeStop
        : null;
    const inventory = tx.get<UsageInventory>("usage-inventory", [
      assignment.attemptId,
    ]);
    const usage = same(inventory?.assignment, assignment) ? inventory : null;
    const tokenEvidence =
      stop && stop.reservation.id === effectId
        ? verifiedStoppedUsage(tx, stop)
        : null;
    const verifiedUnstarted =
      inventory === null &&
      effectId !== null &&
      verifiedUnstartedSyncRole(tx, assignment, effectId, slot);
    const scope =
      assignment.scope.kind === "card" ? ("card" as const) : ("stage" as const);
    const scopeId =
      assignment.scope.kind === "card"
        ? assignment.scope.cardId
        : assignment.scope.kind === "sync"
          ? assignment.scope.previewId
          : "stage";
    const identity = {
      runId,
      approvedRef: assignment.planRef,
      scope,
      scopeId,
      role: assignment.role,
      assignmentId: assignment.id,
      attemptId: assignment.attemptId,
    };
    const planApproval = run.state.history.find(
      ({ ref }) => ref === assignment.planRef,
    )?.approval;
    const start = Date.parse(
      stop?.observation.startedAt ?? planApproval?.at ?? "1970-01-01T00:00:00Z",
    );
    const end = Math.max(
      start + 1,
      Date.parse(
        stop?.observation.endedAt ?? planApproval?.at ?? "1970-01-01T00:00:00Z",
      ),
    );
    const segments = usage?.segments ?? [
      { id: `segment:${assignment.sessionId}` },
    ];
    return segments.map((segment) => {
      const { id } = segment;
      const segmentIdentity = { ...identity, segmentId: id };
      const observations =
        usage?.phase === "closed" &&
        "state" in segment &&
        segment.state === "observed" &&
        segment.sessionId === assignment.sessionId &&
        same(usage.assignment, assignment)
          ? usage.observations
              .filter(
                (receipt) =>
                  same(receipt.identity, segmentIdentity) &&
                  same(
                    tx.get("usage-observation", [receipt.receiptId]),
                    receipt,
                  ),
              )
              .map((receipt) => {
                const boundReceipt =
                  stop?.usageCapture === undefined ||
                  (id === `segment:${assignment.sessionId}` &&
                    receipt.mode === "cumulative" &&
                    receipt.epoch === assignment.sessionId &&
                    receipt.sequence === 0);
                const verified =
                  tokenEvidence &&
                  segments.length === 1 &&
                  boundReceipt &&
                  receipt.receiptId === segment.evidenceId &&
                  receipt.input === tokenEvidence.inputTokens &&
                  receipt.cachedInput === tokenEvidence.cachedInputTokens &&
                  receipt.output === tokenEvidence.outputTokens &&
                  receipt.reasoning === tokenEvidence.reasoningOutputTokens;
                return verified
                  ? receipt
                  : {
                      ...receipt,
                      input: null,
                      cachedInput: null,
                      output: null,
                      reasoning: null,
                    };
              })
          : [];
      return {
        declaration: {
          ...plan,
          segmentId: id,
          sessionId: assignment.sessionId,
          attemptId: assignment.attemptId,
          start,
          end,
          source: "runner",
          category: "execution" as const,
        },
        identity: segmentIdentity,
        assignment,
        completed,
        stop,
        singleSegment: segments.length === 1,
        verifiedUnstarted,
        observations,
      };
    });
  });
  const declared = items.map(({ declaration }) => declaration);
  const entries = items.flatMap(({ declaration, observations }) =>
    observations.map((o) => ({
      ...declaration,
      chargeUsd: o.chargeUsd,
      runnerReceiptId: o.receiptId,
    })),
  );
  const evidence: ProjectedExecution = {
    assignmentIds: assignments.map(({ id }) => id),
    verifiedUnstartedSegments: items
      .filter(({ verifiedUnstarted }) => verifiedUnstarted)
      .map(({ declaration }) => declaration.segmentId),
    entries,
    execution: (entry) =>
      entries.some((trusted) =>
        same(
          { ...trusted, chargeUsd: canonicalCharge(trusted.chargeUsd) },
          entry,
        ),
      ),
  };
  return { plans, items, declared, evidence };
}

function reportRoster(
  plans: ReturnType<typeof executionInventory>["plans"],
  bindings: readonly UsageBinding[],
  inventory: Inventory,
): UsageBinding["roster"] {
  return Object.fromEntries(
    costCategory.options.map((actor) => {
      let present = false;
      for (const { approvedRef } of plans) {
        const known = new Set(
          bindings
            .filter(({ planRef }) => planRef === approvedRef)
            .map(({ roster }) => roster[actor])
            .filter((status) => status === "present" || status === "absent"),
        );
        const declared = inventory.some(
          (entry) =>
            entry.approvedRef === approvedRef && entry.category === actor,
        );
        if (known.size !== 1 || declared !== known.has("present"))
          return [actor, "unknown"];
        present ||= declared;
      }
      return [actor, present ? "present" : "absent"];
    }),
  );
}

function projectUsage(tx: Reader, run: Run, externalBinding?: UsageBinding) {
  const runId = run.state.runId;
  const { plans, items, declared, evidence } = executionInventory(tx, run);
  const imports = tx.all<ImportedUsage>("delivery-external-usage", [runId]);
  const bindings = tx.all<UsageBinding>("delivery-usage-binding", [runId]);
  let pending: readonly UsageBinding[] = [];
  if (externalBinding && !bindings.some((b) => same(b, externalBinding)))
    pending = [externalBinding];
  const known = [...bindings, ...pending];
  const externalOwners = new Map<
    string,
    {
      assignmentId: string;
      sourceKind: ImportedUsage["sourceKind"];
      sourceDigest: string;
    }
  >();
  const external: Inventory = known.flatMap((binding) => {
    const plan = plans.find(
      ({ approvedRef }) => approvedRef === binding.planRef,
    );
    if (!plan) return [];
    return binding.segments.map((seg) => {
      externalOwners.set(seg.segmentId, {
        assignmentId: seg.assignmentId,
        sourceKind: binding.source.kind,
        sourceDigest: binding.source.digest,
      });
      return {
        ...plan,
        sessionId: seg.sessionId,
        segmentId: seg.segmentId,
        attemptId: seg.attemptId,
        start: Date.parse(seg.start),
        end: Date.parse(seg.end),
        source: binding.source.id,
        category: seg.category,
      };
    });
  });

  const inventory = [...declared, ...external];
  const approvalStart = Date.parse(
    run.state.history.find(({ approval }) => approval)?.approval?.at ??
      "1970-01-01T00:00:00Z",
  );
  const acceptedAt = validateAcceptanceTime(tx, run);
  const window =
    acceptedAt !== null && acceptedAt > approvalStart
      ? { start: approvalStart, end: acceptedAt }
      : null;
  const allIn = {
    start: Math.min(approvalStart, ...inventory.map(({ start }) => start)),
    end: Math.max(
      approvalStart + 1,
      window?.end ?? 0,
      ...inventory.map(({ end }) => end),
    ),
  };
  const binding = {
    runId,
    verifiedPlans: plans,
    actorRoster: reportRoster(plans, known, inventory),
    inventory,
    allIn,
    approvalToAcceptance: window ?? allIn,
  };
  return {
    binding,
    items,
    imports,
    evidence,
    acceptanceWindow: window,
    externalOwners,
  };
}

function decodeUsageBinding(bytes: Uint8Array) {
  return usageBinding.parse(
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
  );
}

async function importBinding(path: string) {
  if (!isAbsolute(path))
    throw new CliError(
      "usage",
      "Supply an absolute private usage binding path.",
      2,
    );
  try {
    const file = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const entry = await file.stat();
      const bytes = Buffer.alloc(1024 * 1024 + 1);
      if (
        !entry.isFile() ||
        entry.size > 1024 * 1024 ||
        entry.uid !== process.getuid?.() ||
        (entry.mode & 0o077) !== 0
      )
        throw Error();
      const { bytesRead } = await file.read(bytes);
      if (bytesRead !== entry.size) throw Error();
      return decodeUsageBinding(bytes.subarray(0, bytesRead));
    } finally {
      await file.close();
    }
  } catch {
    throw new CliError(
      "untrusted-evidence",
      "The private operator usage binding could not be verified.",
    );
  }
}

function validateAcceptedReportingPlan(tx: Reader, run: Run, operator: string) {
  const owner = runOwner(run);
  const scope = [owner.runId, owner.planRef];
  const current = requireRun(tx, owner, run.version);
  const active = current.state.history.at(-1);
  requireCurrent(
    current.phase === "accepted" &&
      same(current, run) &&
      current.state.owner === operator &&
      active?.approval?.operator === operator &&
      active.review &&
      evaluatePlanAuthorization({
        state: current.state,
        operator,
        repository: owner.repository,
        head: active.head,
        planRef: owner.planRef,
        digest,
      }).kind === "eligible",
  );
  const proof = { actor: operator, proofId: active.approval.proofId };
  requireCurrent(
    same(authority(tx, owner.runId, proof.proofId), proof) &&
      planReviewMatches(tx, current.state, active.review.receiptId) &&
      same(tx.get<Approval>("plan-approval", [owner.runId, proof.proofId]), {
        owner,
        authority: proof,
        reviewId: active.review.receiptId,
      }),
  );
  const accepted = humanAttestation.safeParse(tx.get("accepted", scope));
  requireCurrent(accepted.success && accepted.data.kind === "acceptance");
  const attestation = accepted.data;
  const receiptId = attestation.verificationReceiptId;
  const position = tx.get<OrdinaryVerificationPosition>(
    "verification-position",
    scope,
  );
  const receipt =
    tx.get<OrdinaryVerificationRecord>("ordinary-verification", [receiptId]) ??
    tx.get<SyncedVerificationRecord>("synced-verification", [receiptId]);
  requireCurrent(
    attestation.operator === operator &&
      attestation.planRef === owner.planRef &&
      same(tx.get("human-acceptance", [attestation.id]), attestation) &&
      position?.currentId === receiptId &&
      position.readyId === receiptId &&
      receipt?.verification.id === receiptId &&
      receipt.verification.runId === owner.runId &&
      receipt.verification.planRef === owner.planRef &&
      receipt.verification.head === attestation.head &&
      attestation.head === (tx.get("execution-head", scope) ?? run.state.head),
  );
  return { active, attestation };
}

function validateAcceptanceTime(tx: Reader, run: Run) {
  if (run.phase !== "accepted") return null;
  try {
    const owner = runOwner(run);
    const { active, attestation } = validateAcceptedReportingPlan(
      tx,
      run,
      run.state.owner,
    );
    const time = tx.get<AcceptanceTime>("acceptance-time", [attestation.id]);
    requireCurrent(
      time &&
        same(time.owner, owner) &&
        same(time.attestation, attestation) &&
        time.authority.actor === run.state.owner &&
        time.authority.proofId !== active.approval!.proofId &&
        same(
          authority(tx, owner.runId, time.authority.proofId),
          time.authority,
        ) &&
        Number.isSafeInteger(time.version) &&
        time.version >= 0 &&
        time.version < run.version &&
        z.iso.datetime().safeParse(time.at).success,
    );
    return Date.parse(time.at);
  } catch {
    return null;
  }
}

function verifyReportingRun(store: Storage, run: Run, operator: string) {
  if (run.phase !== "accepted") {
    const active = run.state.history.at(-1);
    const replanning =
      run.phase === "planning" &&
      active?.status !== "approved" &&
      run.state.history.some(
        ({ status, approval }) => status === "invalidated" && approval,
      );
    if (!replanning) assertApproval(store, run, operator);
    return;
  }
  try {
    store.read((tx) => validateAcceptedReportingPlan(tx, run, operator));
  } catch {
    throw new CliError(
      "untrusted-evidence",
      "The accepted revision or its plan approval could not be verified for reporting.",
    );
  }
}

function requireBillingApproval(
  tx: Reader,
  run: Run,
  ref: string,
  operator: string,
) {
  const { runId, repository } = run.state;
  const plan = run.state.history.find((entry) => entry.ref === ref);
  requireCurrent(
    plan &&
      (plan.status === "approved" || plan.status === "invalidated") &&
      plan.repository === repository &&
      plan.profile.target.repository === repository &&
      plan.profile.identity.operator === operator &&
      run.state.owner === operator &&
      plan.approval?.operator === operator &&
      plan.review,
  );
  const { receiptId: reviewId } = plan.review;
  const proof = { actor: operator, proofId: plan.approval.proofId };
  requireCurrent(
    same(tx.get("plan-version", [runId, ref]), {
      ...plan,
      status: "draft",
      review: null,
      approval: null,
      invalidation: null,
    }) &&
      planReviewMatches(tx, { ...run.state, history: [plan] }, reviewId) &&
      same(authority(tx, runId, proof.proofId), proof) &&
      same(tx.get<Approval>("plan-approval", [runId, proof.proofId]), {
        owner: { runId, repository, planRef: ref },
        authority: proof,
        reviewId,
      }),
  );
  return { runId, approvedRef: ref, planningRevision: String(plan.revision) };
}

function compatibleRoster(
  existing: readonly UsageBinding[],
  selection: UsageBinding,
) {
  const revision = [...existing, selection];
  const declared = new Set(
    revision.flatMap(({ segments }) =>
      segments.map(({ category }) => category),
    ),
  );
  for (const { roster } of revision) {
    for (const category of costCategory.options) {
      const earlier = roster[category];
      const next = selection.roster[category];
      if (earlier === "absent" && declared.has(category)) return false;
      if (!earlier || !next || earlier === "unknown" || next === "unknown")
        continue;
      if (earlier !== next) return false;
    }
  }
  return true;
}

function appendUsageBatch(
  tx: Transaction,
  selection: UsageBinding,
  entries: readonly ImportedUsage[],
) {
  const { runId, planRef, source } = selection;
  const existing = tx
    .all<UsageBinding>("delivery-usage-binding", [runId])
    .filter((binding) => binding.planRef === planRef);
  requireCurrent(compatibleRoster(existing, selection));

  let added = false;
  for (const entry of entries) {
    const key = [runId, entry.segmentId];
    const previous = tx.get<ImportedUsage>("delivery-external-usage", key);
    if (previous) requireCurrent(same(previous, entry));
    else {
      tx.insert("delivery-external-usage", key, entry);
      added = true;
    }
  }

  const key = [runId, planRef, source.id, source.digest];
  const previous = tx.get<UsageBinding>("delivery-usage-binding", key);
  if (previous) requireCurrent(same(previous, selection));
  else tx.insert("delivery-usage-binding", key, selection);
  return added;
}

export async function importUsage(
  request: Request,
  store: Storage,
  run: Run,
  operator: string,
) {
  confirmation(request);
  const ref = required(request, "ref");
  verifyReportingRun(store, run, operator);
  const selection = await importBinding(required(request, "binding"));
  if (
    selection.runId !== run.state.runId ||
    selection.planRef !== ref ||
    selection.source.id !== required(request, "source") ||
    selection.source.digest !== required(request, "digest")
  )
    throw new CliError(
      "untrusted-evidence",
      "The usage source, run and plan must match the explicit local selection.",
    );
  const loaded = await withLocalRun(
    store.home,
    run.state.runId,
    async (_ports, epoch) => {
      const current = ownedRun(store, run.state.runId, operator);
      if (!sameOwner(runOwner(current), runOwner(run)))
        return { kind: "rejected" as const, reason: "plan-changed" };
      verifyReportingRun(store, current, operator);
      const plan = store.read((tx) => {
        try {
          return requireBillingApproval(tx, current, ref, operator);
        } catch (error) {
          if (!(error instanceof Conflict)) throw error;
          throw new CliError(
            "untrusted-evidence",
            "The selected revision lacks an exact plan approval and independent review.",
          );
        }
      });
      const { binding, evidence } = store.read((tx) =>
        projectUsage(tx, current, selection),
      );
      const authorized: OperatorUsageBinding = {
        ...binding,
        plan,
        source: selection.source,
        segments: selection.segments,
        executionAssignments: evidence.assignmentIds ?? [],
      };
      return importLocalUsage(
        { file: required(request, "file"), operator },
        () => authorized,
        {
          async append(entries) {
            let added = false;
            const result = writeRun(store, epoch, selection.runId, (tx) => {
              const live = requireRun(tx, runOwner(current), current.version);
              requireCurrent(
                same(live, current) &&
                  same(requireBillingApproval(tx, live, ref, operator), plan),
              );
              if (live.phase === "accepted")
                validateAcceptedReportingPlan(tx, live, operator);
              added = appendUsageBatch(tx, selection, entries);
            });
            if (result === "conflict") return result;
            return added ? "recorded" : "duplicate";
          },
        },
      );
    },
  );
  if (loaded.kind !== "completed")
    throw new CliError(
      "conflict",
      "Usage import requires exclusive custody of this run.",
    );
  if (loaded.value.kind !== "imported")
    throw new CliError(
      "untrusted-evidence",
      `The selected usage could not be imported (${loaded.value.reason}).`,
    );
  return loaded.value;
}

export function captureDeliveryReport(tx: Reader, run: Run) {
  const usage = projectUsage(tx, run);
  const duration = reportedRunDuration(tx, run);
  return {
    run,
    usage,
    duration,
    attempts: reportAttemptEvidence(tx, usage.items, duration),
    rates: reportPrices(tx),
  };
}

type ReportFacts = ReturnType<typeof captureDeliveryReport>;

function reportSnapshot(
  { run, usage, duration, attempts, rates }: ReportFacts,
  comparison?: ReadonlyMap<string, ExternalDisposition>,
) {
  const {
    binding,
    items,
    imports,
    evidence,
    acceptanceWindow,
    externalOwners,
  } = usage;
  const projection = binding.verifiedPlans.length
    ? projectTeamUsageWithRows(binding, imports, evidence, comparison)
    : null;
  const team = projection?.summary;
  const summary =
    team?.kind === "reported"
      ? {
          ...team,
          approvalToAcceptanceUsd: acceptanceWindow
            ? team.approvalToAcceptanceUsd
            : null,
        }
      : null;
  const {
    rows: external,
    claims,
    quarantined,
  } = projection
    ? projectExternalReport(projection, externalOwners, duration)
    : { rows: [], claims: [], quarantined: [] };
  const expectedExecution = items.filter(
    ({ verifiedUnstarted }) => !verifiedUnstarted,
  );
  const snapshot: ReportSnapshot = {
    expected: [
      ...expectedExecution.map(({ identity, assignment, stop }) => ({
        attemptStartedAt: stop?.observation.startedAt ?? null,
        identity,
        sessionId: assignment.sessionId,
      })),
      ...external.map(({ expected }) => expected),
    ],
    observations: [
      ...expectedExecution.flatMap(({ observations }) => observations),
      ...external.flatMap(({ observation }) =>
        observation ? [observation] : [],
      ),
    ],
    records: [...attempts.records, ...external.map(({ record }) => record)],
    attempts: attempts.attempts,
    reviews: attempts.reviews,
    checkCorrections: attempts.checkCorrections,
    historical: [],
    quarantined,
    rates,
    team: summary ? [{ runId: run.state.runId, summary }] : [],
  };
  return { snapshot, summary, claims, hasExecution: items.length > 0 };
}

function reportKey(home: string, run: Run) {
  const secret =
    run.state.history.find(({ approval }) => approval)?.approval?.proofId ??
    `${home}:${run.state.runId}:${run.state.owner}`;
  return Buffer.from(digest(secret), "hex");
}

function reportSelection(run: Run, request?: Request) {
  const runId = run.state.runId;
  if (!request) return { kind: "run", runId };
  const scopes = ["session", "role", "card"].filter(
    (key) => request.flags[key] !== undefined,
  );
  if (scopes.length > 1)
    throw new CliError("usage", "Select one report scope per command.", 2);
  switch (scopes[0]) {
    case "session":
      return {
        kind: "session",
        runId,
        sessionId: required(request, "session"),
      };
    case "role":
      return { kind: "role", runId, role: required(request, "role") };
    case "card":
      return { kind: "card", runId, cardId: required(request, "card") };
    default:
      return { kind: "run", runId };
  }
}

export async function deliveryReport(
  home: string,
  facts: ReportFacts,
  request?: Request,
) {
  const { run } = facts;
  const { snapshot, summary, hasExecution } = reportSnapshot(facts);
  const selection = reportSelection(run, request);
  const detail = await reportRoleValue(
    selection,
    {
      async read() {
        return snapshot;
      },
    },
    reportKey(home, run),
  );
  if (detail.kind === "rejected")
    throw new CliError(
      "untrusted-evidence",
      "Could not verify the selected report inventory.",
    );
  if (selection.kind !== "run") return { detail };
  return {
    detail,
    executionSpendUsd:
      summary?.executionUsd ?? (hasExecution ? null : run.spentUsd),
    knownExecutionSpendUsd: summary?.knownExecutionUsd ?? null,
    planningSpendUsd: summary?.planningUsd ?? null,
    teamTotalUsd: summary?.allInUsd ?? null,
  };
}

export async function exportDeliveryReport(
  request: Request,
  store: Storage,
  id: string,
  operator: string,
) {
  const run = ownedRun(store, id, operator);
  confirmation(request);
  const path = required(request, "to");
  let canonical: string;
  try {
    canonical = join(realpathSync(dirname(path)), basename(path));
  } catch {
    throw new CliError(
      "store",
      "The private report destination directory is unavailable.",
    );
  }
  if (
    !isAbsolute(path) ||
    canonical !== path ||
    isInside(path, run.state.repository) ||
    isInside(path, store.home)
  )
    throw new CliError(
      "usage",
      "Supply an absolute destination outside the Git checkout and SQLite home.",
      2,
    );
  const facts = store.inspect((tx) =>
    captureDeliveryReport(tx, readOwnedRun(tx, id, operator)),
  );
  const report = await deliveryReport(store.home, facts, request);

  try {
    await writeFile(path, serializePrivateReport(report.detail), {
      mode: 0o600,
      flag: "wx",
      flush: true,
    });
  } catch {
    throw new CliError(
      "store",
      "Could not create the new private report file.",
    );
  }
  return { kind: "exported", destination: path };
}

export async function compareDeliveryReports(
  home: string,
  facts: readonly ReportFacts[],
) {
  const reports = facts.map((facts) => ({
    facts,
    ...reportSnapshot(facts),
  }));
  const dispositions = reconcileExternalClaims(
    reports.flatMap(({ claims }) => claims),
    facts.flatMap(({ usage }) =>
      usage.items.map(({ declaration, assignment }) => ({
        ...declaration,
        assignmentId: assignment.id,
      })),
    ),
  );
  const sharedRuns = new Set<string>();
  let quarantinedSegments = 0;
  const sources = reports.map(({ facts, snapshot, claims }) => {
    const selected = new Map<string, ExternalDisposition>();
    for (const claim of claims) {
      const disposition = dispositions.get(claim);
      if (!disposition) continue;
      selected.set(claim.segmentId, disposition);
      if (disposition === "duplicate") sharedRuns.add(claim.runId);
      else quarantinedSegments++;
    }
    return selected.size ? reportSnapshot(facts, selected).snapshot : snapshot;
  });
  const scope = facts.map(({ run }) => run.state.runId);
  const secret = facts
    .map(({ run }) => reportKey(home, run).toString("hex"))
    .sort()
    .join(":");
  return reportRoleValue(
    { kind: "inventory", runIds: scope },
    {
      async read() {
        return {
          rates: sources[0]?.rates ?? [],
          expected: sources.flatMap(({ expected }) => expected),
          observations: sources.flatMap(({ observations }) => observations),
          records: sources.flatMap(({ records }) => records),
          attempts: sources.flatMap(({ attempts }) => attempts),
          reviews: sources.flatMap(({ reviews }) => reviews),
          checkCorrections: sources.flatMap(
            ({ checkCorrections }) => checkCorrections ?? [],
          ),
          team: sources.flatMap(({ team }) => team ?? []),
          historical: sources.flatMap(({ historical }) => historical),
          comparisonCoverage: {
            sharedRuns: [...sharedRuns],
            quarantinedSegments,
          },
        };
      },
    },
    Buffer.from(digest(secret), "hex"),
  );
}
