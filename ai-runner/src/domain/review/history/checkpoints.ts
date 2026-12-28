import type {
  Response,
  ReviewRound as PolicyReviewRound,
} from "../../local-review-policy.js";
import type { AuthorObservation } from "./observations.js";
import type { ReviewRound } from "./rounds.js";
import type { CheckoutPin, Snapshot } from "./snapshots.js";

export type HistoryRole =
  | "analyst"
  | "planner"
  | "planReviewer"
  | "implementer"
  | "codeReviewer"
  | "corrector";
export type HistoryIdentity = Readonly<{ runId: string; pin: CheckoutPin }>;
export type HistoryCursor = Readonly<{ sequence: number; digest: string }>;
export type HistorySettings = Readonly<{
  model: string | null;
  effort: string | null;
}>;
export type HistoryEvent = Readonly<{
  key: string;
  utc: string;
  phase: "plan" | "code";
  round: number;
}> &
  Readonly<
    | { kind: "snapshot"; candidateRef: string }
    | {
        kind: "attempt-started";
        attemptId: string;
        role: HistoryRole;
        taskId: string;
        candidateRef: string | null;
        requested: HistorySettings | null;
      }
    | {
        kind: "attempt-completed";
        attemptId: string;
        status: "completed" | "failed" | "not-started";
        observed: HistorySettings | null;
        usageKnown: boolean | null;
      }
    | {
        kind: "check-started";
        checkId: string;
        candidateRef: string;
        recipe: string;
      }
    | {
        kind: "check-completed";
        checkId: string;
        candidateRef: string;
        passed: boolean;
        output: string;
      }
    | {
        kind: "edit-intent";
        editId: string;
        candidateRef: string;
        paths: readonly string[];
      }
    | {
        kind: "edit-observed";
        editId: string;
        candidateRef: string;
        paths: readonly string[];
        summary?: string;
      }
    | { kind: "author-response"; author: AuthorObservation }
    | {
        kind: "workspace-refused";
        reason: string;
        status: readonly WorkspaceHistoryStatus[];
      }
    | { kind: "review-recorded"; review: ReviewRound }
    | {
        kind: "policy-responses";
        candidateRef: string;
        attemptId: string;
        responses: readonly Response[];
        summary?: string;
        withheldPaths?: readonly string[];
      }
    | {
        kind: "policy-review";
        candidateRef: string;
        attemptId: string;
        evaluation: PolicyReviewRound;
      }
    | { kind: "approval-intent"; planRef: string }
    | {
        kind: "approval-observed";
        planRef: string;
        decision: "approved" | "declined";
      }
    | { kind: "stopped"; reason: string; possiblePaths: readonly string[] }
  >;

export type HistoryRecord = Readonly<{ sequence: number; event: HistoryEvent }>;
export type HistoryCheckpoint = Readonly<{
  identity: HistoryIdentity;
  cursor: HistoryCursor;
  records: readonly HistoryRecord[];
  snapshots: readonly Snapshot[];
  pending: readonly HistoryEvent[];
}>;

type Refusal = Readonly<{
  kind: "refused";
  reason:
    | "history-missing"
    | "history-path-unverified"
    | "history-corrupt"
    | "history-identity-mismatch"
    | "history-already-exists"
    | "history-writer-busy"
    | "history-write-unverified"
    | "history-bound-exceeded"
    | "stale-cursor"
    | "conflicting-event"
    | "invalid-event"
    | "invalid-snapshot"
    | "unsafe-evidence";
}>;
export type HistoryRead =
  Readonly<{ kind: "verified"; checkpoint: HistoryCheckpoint }> | Refusal;
export type HistoryWrite =
  | Readonly<{ kind: "saved" | "duplicate"; checkpoint: HistoryCheckpoint }>
  | Refusal;
export type HistoryPort = Readonly<{
  read(expected: HistoryCursor): HistoryRead;
  append(
    expected: HistoryCursor,
    event: HistoryEvent,
    snapshot?: Snapshot,
  ): HistoryWrite;
}>;

export type WorkspaceHistoryStatus = Readonly<{
  code: string;
  path: string | null;
  expected: boolean;
}>;
export type WorkspaceHistoryObservation = Readonly<
  | {
      kind: "observed";
      pin: CheckoutPin;
      files: Snapshot["files"];
      status: readonly WorkspaceHistoryStatus[];
    }
  | {
      kind: "refused";
      reason:
        | "checkout-changed"
        | "checkout-pin-mismatch"
        | "checkout-unverified"
        | "unsafe-evidence";
      status: readonly WorkspaceHistoryStatus[];
    }
>;

export function lastHistoryEvent<K extends HistoryEvent["kind"]>(
  checkpoint: HistoryCheckpoint,
  kind: K,
  phase: HistoryEvent["phase"],
) {
  for (let index = checkpoint.records.length - 1; index >= 0; index--) {
    const record = checkpoint.records[index]!;
    if (record.event.kind === kind && record.event.phase === phase)
      return {
        sequence: record.sequence,
        event: record.event as Extract<HistoryEvent, { kind: K }>,
      };
  }
  return undefined;
}

export function latestHistorySnapshot(
  checkpoint: HistoryCheckpoint,
  phase: HistoryEvent["phase"],
) {
  for (let index = checkpoint.records.length - 1; index >= 0; index--) {
    const event = checkpoint.records[index]!.event;
    if (
      event.phase === phase &&
      (event.kind === "snapshot" || event.kind === "edit-observed")
    )
      return checkpoint.snapshots.find(({ ref }) => ref === event.candidateRef);
  }
  return undefined;
}
