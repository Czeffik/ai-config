import type { ObsoleteConflictResolution } from "../sqlite/conflict-evidence.js";
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { same, sameOwner } from "../../domain/coordination/identity.js";
import type { EffectSlot } from "../../domain/coordination/effects.js";
import type { RoleCompletionIntent } from "../../domain/coordination/roles.js";
import type { ConflictOwnerHold } from "../../domain/conflicts/owner-hold.js";
import type { RoleAdmission } from "../../interfaces/roles/index.js";
import type { CodexArtifacts, CodexObservation } from "../codex/adapter.js";
import { ownsArtifactHome } from "../codex/artifacts.js";
import { requireGit } from "../git/files.js";
import {
  privateView,
  privateViewParent,
  removeSealedView,
  sealPrivateView,
  verifiedPrivateView,
  type PrivateViewSeal,
} from "../git/private-view.js";
import {
  requireApproval,
  requireRun,
  requireSupervisor,
  type Approval,
  type Reader,
} from "../sqlite/ledger.js";
import { currentDeliveryPlan } from "../sqlite/outbox.js";
import {
  roleArtifactKey as key,
  type RoleArtifacts,
  type VerifiedUnstartedView,
} from "../sqlite/role-artifacts.js";
import { Conflict, requireCurrent } from "../sqlite/storage.js";
import {
  blocked,
  privateDirectory,
  recorded,
  write,
  type Context,
} from "./execution.js";

type Reservation = RoleAdmission["reservation"];
type RoleStop = Readonly<{
  reservation: Reservation;
  observation: CodexObservation;
}>;
type ViewKind = "projection" | "candidate" | "conflict-view";

function readRoleArtifacts(c: Context, reservation: Reservation) {
  return c.store.read((tx) =>
    tx.get<RoleArtifacts>("role-artifacts", key(reservation)),
  );
}

function update(
  c: Context,
  before: RoleArtifacts,
  next: Partial<RoleArtifacts>,
) {
  recorded(
    write(c, (tx) => {
      const { reservation } = before;
      requireRun(tx, reservation.owner);
      tx.expect("role-artifacts", key(reservation), before);
      tx.put("role-artifacts", key(reservation), { ...before, ...next });
    }),
    "private role artifact disposition",
  );
  return { ...before, ...next };
}

export function allocateRoleView(
  c: Context,
  reservation: Reservation,
  kind: ViewKind,
) {
  const a = reservation.target.assignment;
  const parent = privateViewParent(
    privateDirectory(join(c.store.home, `runtime-${a.runId}`)),
  );
  const directory = join(parent.directory, `${kind}-${randomUUID()}`);
  const intent: RoleArtifacts = {
    reservation,
    directory,
    view: null,
    seal: null,
    home: null,
    refusal: false,
    disposition: null,
    viewRemoval: "waiting",
    homeRemoval: "waiting",
    issues: {},
  };
  recorded(
    write(c, (tx) => {
      requireRun(tx, a);
      tx.expect("model-assignment", [a.attemptId], a);
      tx.insert("role-artifacts", key(reservation), intent);
    }),
    "private role view allocation",
  );
  requireGit(
    same(privateViewParent(parent.directory), parent),
    "Private role view parent changed",
  );
  mkdirSync(directory, { mode: 0o700 });
  const view = privateView(directory, parent);
  update(c, intent, { view });
  return view;
}

export function sealRoleView(
  c: Context,
  reservation: Reservation,
  verify?: () => void,
) {
  const artifacts = readRoleArtifacts(c, reservation);
  if (!artifacts?.view) blocked("role-view-identity-unverified");
  const seal = sealPrivateView(artifacts.view);
  if (artifacts.seal) {
    const metadata = (snapshot: PrivateViewSeal) =>
      snapshot.entries.filter(({ path }) => !path.startsWith("view/"));
    requireGit(
      same(metadata(seal), metadata(artifacts.seal)),
      "Worker projection custody changed",
    );
  }
  verify?.();
  update(c, artifacts, { seal });
}

async function homeSeal(
  artifact: CodexArtifacts,
): Promise<PrivateViewSeal | null> {
  try {
    if (!artifact.identity || !(await ownsArtifactHome(artifact))) return null;
    const parent = privateViewParent(artifact.parent.directory);
    const view = privateView(artifact.directory, parent);
    const exact = (a: { device: string; inode: string }, b: typeof a) =>
      a.device === b.device && a.inode === b.inode;
    return exact(parent.identity, artifact.parent.identity) &&
      exact(view.identity, artifact.identity)
      ? sealPrivateView(view)
      : null;
  } catch {
    return null;
  }
}

export async function sealRoleHome(
  c: Context,
  reservation: Reservation,
  observation: CodexObservation,
) {
  const { artifacts: artifact } = observation;
  const row = readRoleArtifacts(c, reservation);
  if (row && artifact)
    update(c, row, { home: { artifact, seal: await homeSeal(artifact) } });
}

/** An allocated view can fail before materialization. Seal only an exact
 * empty view in that case, since unsealed contents have no ownership proof. */
export function verifyUnstartedRoleView(
  c: Context,
  reservation: Reservation,
): VerifiedUnstartedView | null {
  const row = readRoleArtifacts(c, reservation);
  if (!row) return { kind: "none" };
  const { view } = row;
  if (
    !view ||
    !same(row.reservation, reservation) ||
    !matchesViewDirectory(c, row) ||
    row.home ||
    row.viewRemoval !== "waiting"
  )
    return null;
  if (row.seal) {
    const seal = viewSeal(c, row);
    return seal && verifiedPrivateView(seal, false)
      ? { kind: "sealed", row, seal }
      : null;
  }
  try {
    if (
      !same(privateView(view.directory, view.parent), view) ||
      readdirSync(view.directory).length
    )
      return null;
    const seal = sealPrivateView(view);
    return seal.entries.length ? null : { kind: "sealed", row, seal };
  } catch {
    return null;
  }
}

export async function refuseRoleView(
  c: Context,
  reservation: Reservation,
  sdk?: CodexObservation,
) {
  const row = readRoleArtifacts(c, reservation);
  if (!row) return;
  if (
    sdk &&
    (sdk.exit !== "not-started" ||
      sdk.kind !== "not-started" ||
      [
        "reservation-used",
        "reservation-unverified",
        "custody-unverified",
      ].includes(sdk.reason))
  )
    return;
  if (sdk) await sealRoleHome(c, reservation, sdk);
  const current = readRoleArtifacts(c, reservation)!;
  recorded(
    write(c, (tx) => {
      requireRun(tx, reservation.owner);
      tx.expect("role-artifacts", key(reservation), current);
      const slot = tx.get<EffectSlot>("effect", [reservation.id]);
      requireCurrent(
        (!slot || same(slot.reservation, reservation)) &&
          (!slot ||
            ["reserved", "executing", "verified-absent"].includes(
              slot.state,
            )) &&
          !tx.get("runtime-stop", [reservation.id]) &&
          !tx.get("codex-thread", [reservation.owner.runId, reservation.id]) &&
          (!current.home?.artifact.identity ||
            same(
              tx.get("codex-artifacts", [reservation.id]),
              current.home.artifact,
            )),
      );
      tx.put("role-artifacts", key(reservation), { ...current, refusal: true });
    }),
    "private role launch refusal",
  );
  await retireRoleArtifacts(c, reservation);
}

function disposed(tx: Reader, row: RoleArtifacts) {
  const { reservation } = row;
  const { assignment: a } = reservation.target;
  if (
    !sameOwner(a, reservation.owner) ||
    !same(tx.get("model-assignment", [a.attemptId]), a)
  )
    return false;
  const id = reservation.id;
  const slot = tx.get<EffectSlot>("effect", [id]);
  if (row.refusal)
    return (
      (!slot ||
        (same(slot.reservation, reservation) &&
          ["reserved", "executing", "verified-absent"].includes(slot.state))) &&
      !tx.get("runtime-stop", [id]) &&
      !tx.get("codex-thread", [a.runId, id])
    );
  const stop = tx.get<RoleStop>("runtime-stop", [id]);
  const result = tx.get<RoleCompletionIntent>("role-result", [
    a.runId,
    a.attemptId,
  ]);
  const artifact = row.home?.artifact;
  if (
    slot?.state !== "observed" ||
    !same(slot.reservation, reservation) ||
    !same(stop?.reservation, reservation) ||
    stop?.observation.exit !== "stopped" ||
    !artifact?.identity ||
    artifact.runId !== a.runId ||
    artifact.planRef !== a.planRef ||
    artifact.reservationId !== id ||
    artifact.assignmentId !== a.id ||
    artifact.attemptId !== a.attemptId ||
    artifact.sessionId !== a.sessionId ||
    !same(stop.observation.artifacts, artifact) ||
    !same(tx.get("codex-artifacts", [id]), artifact) ||
    result?.effect !== "observed" ||
    !same(result.expected.reservation, reservation) ||
    !same(result.evidence.observation.assignment, a) ||
    result.evidence.observation.reservationId !== id ||
    result.evidence.observation.exit !== "stopped"
  )
    return false;
  const observationId = result.evidence.observation.observationId;
  if (row.disposition !== null && row.disposition !== observationId)
    return false;
  if (row.disposition === observationId || a.role !== "conflict-resolution")
    return observationId;
  const scope = [a.runId, a.planRef];
  const hold = tx.get<ConflictOwnerHold>("conflict-owner-hold", scope);
  const candidate = tx.get<{
    resolution: { reservationId: string; observationId: string } | null;
  }>("sync-candidate", scope);
  const obsolete = tx.get<ObsoleteConflictResolution>(
    "obsolete-conflict-resolution",
    [...scope, reservation.target.sync?.previewId ?? ""],
  );
  const confirmed = [candidate?.resolution, hold?.stop, obsolete].some(
    (evidence) =>
      evidence?.reservationId === id &&
      evidence.observationId === observationId,
  );
  return confirmed ? observationId : false;
}

function retirementDisposition(c: Context, tx: Reader, row: RoleArtifacts) {
  const { owner } = row.reservation;
  try {
    requireSupervisor(tx, owner.runId, c.epoch);
    const current = currentDeliveryPlan(tx, owner.runId, c.ref);
    requireCurrent(
      current &&
        current.run.state.repository === owner.repository &&
        current.run.state.owner === c.operator,
    );
    const { run, plan } = current;
    if (owner.planRef !== c.ref) {
      // Only a settled outcome under a prior approval can cross a plan boundary.
      // Keep every workflow receipt under the reservation's original owner.
      const prior = run.state.history.find(
        (entry) => entry.ref === owner.planRef,
      );
      requireCurrent(
        !row.refusal &&
          prior?.status === "invalidated" &&
          prior.repository === owner.repository &&
          prior.approval?.operator === c.operator &&
          prior.review &&
          plan.approval &&
          plan.review,
      );
      tx.expect("plan-approval", [owner.runId, prior.approval.proofId], {
        owner,
        authority: { actor: c.operator, proofId: prior.approval.proofId },
        reviewId: prior.review.receiptId,
      } satisfies Approval);
      requireApproval(
        tx,
        run,
        run.state,
        { actor: c.operator, proofId: plan.approval.proofId },
        plan.review.receiptId,
        plan.approval.proofId,
      );
    }
    return disposed(tx, row);
  } catch (error) {
    if (error instanceof Conflict) return false;
    throw error;
  }
}

function compareRetirement(c: Context, tx: Reader, row: RoleArtifacts) {
  requireCurrent(retirementDisposition(c, tx, row));
  tx.expect("role-artifacts", key(row.reservation), row);
}

function updateRetirement(
  c: Context,
  row: RoleArtifacts,
  changes: Partial<RoleArtifacts>,
) {
  const next = { ...row, ...changes };
  recorded(
    write(c, (tx) => {
      compareRetirement(c, tx, row);
      tx.put("role-artifacts", key(row.reservation), next);
    }),
    "private role artifact retirement progress",
  );
  return next;
}

function matchesViewDirectory(c: Context, row: RoleArtifacts) {
  return (
    !!row.view &&
    row.directory === row.view.directory &&
    row.view.parent.directory === join(c.store.home, `runtime-${c.epoch.runId}`)
  );
}

function viewSeal(c: Context, row: RoleArtifacts) {
  if (!row.seal || !matchesViewDirectory(c, row)) return null;
  const { entries: _entries, ...sealed } = row.seal;
  return same(sealed, row.view) ? row.seal : null;
}

function matchingHomeSeal(home: RoleArtifacts["home"]) {
  const { artifact, seal } = home ?? {};
  return artifact?.identity &&
    seal &&
    seal.directory === artifact.directory &&
    seal.identity.device === artifact.identity.device &&
    seal.identity.inode === artifact.identity.inode &&
    seal.parent.directory === artifact.parent.directory &&
    seal.parent.identity.device === artifact.parent.identity.device &&
    seal.parent.identity.inode === artifact.parent.identity.inode
    ? seal
    : null;
}

async function observedExit(c: Context, row: RoleArtifacts) {
  const artifact = row.home?.artifact;
  if (!artifact?.identity) {
    if (!row.refusal) return false;
    if (artifact) {
      const parent = privateViewParent(artifact.parent.directory);
      if (
        parent.identity.device !== artifact.parent.identity.device ||
        parent.identity.inode !== artifact.parent.identity.inode ||
        lstatSync(artifact.directory, { throwIfNoEntry: false })
      )
        return false;
    }
    return !c.store.read((tx) =>
      tx.get("codex-artifacts", [row.reservation.id]),
    );
  }
  if (
    row.homeRemoval === "removing" &&
    !lstatSync(artifact.directory, { throwIfNoEntry: false })
  ) {
    const seal = matchingHomeSeal(row.home);
    return !!seal && verifiedPrivateView(seal, true);
  }
  const stopped = await c.runtime.observeArtifactExit(artifact);
  return (
    same(stopped?.artifacts, artifact) &&
    (stopped?.exit === "stopped" || stopped?.exit === "not-started")
  );
}

type Resource = "viewRemoval" | "homeRemoval";

function retain(
  c: Context,
  row: RoleArtifacts,
  field: Resource,
  issue: string,
) {
  return row.issues[field] === issue
    ? row
    : updateRetirement(c, row, { issues: { ...row.issues, [field]: issue } });
}

function retire(
  c: Context,
  row: RoleArtifacts,
  field: Resource,
  seal: PrivateViewSeal | null,
) {
  if (row[field] === "removed") return row;
  const interrupted = row[field] === "removing";
  if (!seal || !verifiedPrivateView(seal, interrupted))
    return retain(
      c,
      row,
      field,
      field === "viewRemoval"
        ? "role-view-cleanup-unverified"
        : "role-home-cleanup-unverified",
    );
  const prepared = updateRetirement(c, row, { [field]: "removing" });
  if (!removeSealedView(seal, interrupted))
    return retain(c, prepared, field, "role-artifact-removal-interrupted");
  return updateRetirement(c, prepared, { [field]: "removed" });
}

function finish(c: Context, row: RoleArtifacts) {
  const { reservation, view, home } = row;
  recorded(
    write(c, (tx) => {
      compareRetirement(c, tx, row);
      tx.insert("role-artifacts-retired", key(reservation), {
        reservationId: reservation.id,
        attemptId: reservation.target.assignment.attemptId,
        view: view?.identity ?? null,
        home: home?.artifact.identity ?? null,
      });
      tx.delete("role-artifacts", key(reservation));
    }),
    "private role artifact retirement",
  );
}

export async function retireRoleArtifacts(
  c: Context,
  reservation: Reservation,
) {
  const eligible = c.store.read((tx) => {
    const row = tx.get<RoleArtifacts>("role-artifacts", key(reservation));
    if (!row || !same(row.reservation, reservation)) return null;
    const disposition = retirementDisposition(c, tx, row);
    return disposition ? { row, disposition } : null;
  });
  if (!eligible) return;
  const retained = eligible.row;
  const row =
    typeof eligible.disposition === "string" &&
    retained.disposition !== eligible.disposition
      ? updateRetirement(c, retained, { disposition: eligible.disposition })
      : retained;
  if (
    row.homeRemoval !== "removed" &&
    !(await observedExit(c, row).catch(() => false))
  ) {
    retain(c, row, "homeRemoval", "role-artifact-termination-unverified");
    return;
  }
  const viewRemoved = retire(c, row, "viewRemoval", viewSeal(c, row));
  const current = row.home?.artifact.identity
    ? retire(c, viewRemoved, "homeRemoval", matchingHomeSeal(row.home))
    : updateRetirement(c, viewRemoved, { homeRemoval: "removed" });
  if (current.viewRemoval === "removed" && current.homeRemoval === "removed")
    finish(c, current);
}

export async function restoreRoleArtifacts(c: Context) {
  const scope = [c.epoch.runId];
  const rows = c.store.read((tx) =>
    tx.all<RoleArtifacts>("role-artifacts", scope),
  );
  for (const { reservation } of rows) await retireRoleArtifacts(c, reservation);
}

export function roleArtifactHolds(tx: Reader, scope: readonly string[]) {
  return tx.all<RoleArtifacts>("role-artifacts", [...scope]).map((row) => {
    const a = row.reservation.target.assignment;
    const reasons = [
      row.viewRemoval === "removed" ? null : row.issues.viewRemoval,
      row.homeRemoval === "removed" ? null : row.issues.homeRemoval,
    ].filter((reason): reason is string => !!reason);
    return {
      attemptId: a.attemptId,
      role: a.role,
      planRef: a.planRef,
      reasons: reasons.length
        ? reasons
        : [
            row.view
              ? "role-artifact-disposition-pending"
              : "role-view-ownership-unverified",
          ],
    };
  });
}
