import type {
  EffectReservation,
  EffectTarget,
} from "../../domain/coordination/effects.js";
import { same } from "../../domain/coordination/identity.js";
import type { CodexArtifacts } from "../codex/adapter.js";
import type { PrivateView, PrivateViewSeal } from "../git/private-view.js";
import { requireCurrent, type Transaction } from "./storage.js";

type ModelEffect = Extract<EffectTarget, { kind: "model" }>;
type Removal = "waiting" | "removing" | "removed";

export type RoleArtifacts = Readonly<{
  reservation: EffectReservation<ModelEffect>;
  directory: string;
  view: PrivateView | null;
  seal: PrivateViewSeal | null;
  home: Readonly<{
    artifact: CodexArtifacts;
    seal: PrivateViewSeal | null;
  }> | null;
  refusal: boolean;
  disposition: string | null;
  viewRemoval: Removal;
  homeRemoval: Removal;
  issues: Readonly<{ viewRemoval?: string; homeRemoval?: string }>;
}>;

export type VerifiedUnstartedView = Readonly<
  | { kind: "none" }
  | { kind: "sealed"; row: RoleArtifacts; seal: PrivateViewSeal }
>;

export function roleArtifactKey(reservation: EffectReservation) {
  const { runId, planRef } = reservation.owner;
  return [runId, planRef, reservation.id];
}

export function recordUnstartedRoleRefusal(
  tx: Transaction,
  reservation: EffectReservation,
  verified: VerifiedUnstartedView,
) {
  const key = roleArtifactKey(reservation);
  if (verified.kind === "none") {
    tx.expect("role-artifacts", key, null);
    return;
  }
  const { row, seal } = verified;
  const { entries, ...view } = seal;
  requireCurrent(
    same(row.reservation, reservation) &&
      same(row.view, view) &&
      row.directory === view.directory &&
      row.home === null &&
      row.viewRemoval === "waiting" &&
      (row.seal ? same(row.seal, seal) : entries.length === 0),
  );
  tx.expect("role-artifacts", key, row);
  tx.put("role-artifacts", key, { ...row, seal, refusal: true });
}
