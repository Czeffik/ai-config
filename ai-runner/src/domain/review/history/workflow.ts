import type { DiffPort } from "./hunks.js";
import {
  byteLength,
  containsHistoryCredential,
  historyLimits,
  safeText,
} from "./bounds.js";
import type {
  HistoryCheckpoint,
  HistoryCursor,
  HistoryEvent,
  HistoryIdentity,
  HistoryPort,
  HistoryRole,
  HistorySettings,
  WorkspaceHistoryObservation,
} from "./checkpoints.js";
import {
  createSnapshot,
  type Sha256,
  type Snapshot,
  type SnapshotInput,
} from "./snapshots.js";

export { verifyPolicyEvidence } from "./policy-evidence.js";
export {
  verifyFinalEvidence,
  verifyPreparedEvidence,
} from "./final-evidence.js";

type Check = Readonly<{ passed: boolean; output: string }>;
export type LocalHistoryPorts = Readonly<{
  identity: HistoryIdentity;
  initial: HistoryCursor;
  store: HistoryPort;
  observe(): WorkspaceHistoryObservation;
  utc(): string;
  sha256: Sha256;
  diff: DiffPort;
  image: string;
  requested(role: HistoryRole): HistorySettings | null;
  usageKnown(attemptId?: string): boolean | null;
  baselineCheck(): Check;
}>;

type EventInput = {
  [Kind in HistoryEvent["kind"]]: Omit<
    Extract<HistoryEvent, { kind: Kind }>,
    "key" | "utc" | "phase" | "round"
  >;
}[HistoryEvent["kind"]];

type Step = Pick<HistoryEvent, "phase" | "round">;

class HistoryRefusal extends Error {}

export function stopHistory(reason: string): never {
  throw new HistoryRefusal(reason);
}

export function localHistoryReason(error: unknown) {
  return error instanceof HistoryRefusal
    ? error.message
    : "A local operation failed.";
}

export function requireSafeEvidence(value: unknown) {
  if (containsHistoryCredential(value)) stopHistory("unsafe-evidence");
}

export function snapshotFiles(snapshot: Snapshot) {
  return Object.fromEntries(
    snapshot.files.map(({ path, content }) => [path, content]),
  );
}

export function samePin(left: Snapshot["pin"], right: Snapshot["pin"]) {
  return (
    left.head === right.head &&
    left.branch === right.branch &&
    left.index === right.index
  );
}

export function openLocalHistory(ports: LocalHistoryPorts) {
  if (!ports) stopHistory("history-missing");
  let cursor = ports.initial;
  let step: Step = { phase: "plan", round: 0 };
  let uncertainPaths: readonly string[] = [];

  function read(): HistoryCheckpoint {
    const result = ports.store.read(cursor);
    if (result.kind === "refused") stopHistory(result.reason);
    if (
      result.checkpoint.identity.runId !== ports.identity.runId ||
      !samePin(result.checkpoint.identity.pin, ports.identity.pin)
    )
      stopHistory("history-identity-mismatch");
    return result.checkpoint;
  }

  function record(event: EventInput, snapshot?: Snapshot, utc = ports.utc()) {
    const key = `local-${cursor.sequence + 1}`;
    const result = ports.store.append(
      cursor,
      { ...event, ...step, key, utc },
      snapshot,
    );
    if (result.kind === "refused") stopHistory(result.reason);
    cursor = result.checkpoint.cursor;
  }

  function capture(
    input: Omit<SnapshotInput, "pin" | "files">,
    expected?: Snapshot,
    message?: string,
  ) {
    read();
    const current = ports.observe();
    const reason =
      current.kind === "refused"
        ? current.reason
        : !samePin(current.pin, ports.identity.pin) ||
            current.status.some(({ expected }) => !expected)
          ? "checkout-pin-mismatch"
          : null;
    if (reason !== null) {
      record({ kind: "workspace-refused", reason, status: current.status });
      stopHistory(reason);
    }
    if (current.kind !== "observed") stopHistory(current.reason);
    const result = createSnapshot(
      { ...input, pin: current.pin, files: current.files },
      ports.sha256,
    );
    if (result.kind === "refused") stopHistory(result.reason);
    if (expected && result.snapshot.ref !== expected.ref) {
      record({
        kind: "workspace-refused",
        reason: "checkout-changed",
        status: current.status,
      });
      stopHistory(message ?? "checkout-changed");
    }
    return result.snapshot;
  }

  function current(snapshot: Snapshot, message?: string) {
    return capture(snapshot, snapshot, message);
  }

  async function attempt<const R extends HistoryRole, T>(
    role: R,
    taskId: string,
    candidate: Snapshot,
    ask: (startedAt: string) => Promise<T>,
    binding?: {
      id: string;
      observed: () =>
        { usageKnown: boolean | null; status: string } | undefined;
    },
  ) {
    current(candidate);
    const id = binding?.id ?? `attempt-${cursor.sequence + 1}`;
    const requested = ports.requested(role);
    const utc = ports.utc();
    record(
      {
        kind: "attempt-started",
        attemptId: id,
        role,
        taskId,
        candidateRef: candidate.ref,
        requested,
      },
      undefined,
      utc,
    );
    let response: T;
    try {
      response = await ask(utc);
      requireSafeEvidence(response);
    } catch (error) {
      record({
        kind: "attempt-completed",
        attemptId: id,
        status:
          binding?.observed()?.status === "not-started"
            ? "not-started"
            : "failed",
        observed: null,
        usageKnown: binding
          ? (binding.observed()?.usageKnown ?? null)
          : ports.usageKnown(id),
      });
      current(candidate);
      throw error;
    }
    const usageKnown = binding
      ? (binding.observed()?.usageKnown ?? null)
      : ports.usageKnown(id);
    record({
      kind: "attempt-completed",
      attemptId: id,
      status: "completed",
      observed: null,
      usageKnown,
    });
    current(
      candidate,
      role === "codeReviewer"
        ? "The repository changed during review."
        : undefined,
    );
    return {
      response,
      attempt: {
        id,
        role,
        requested,
        observed: null,
        status: "completed" as const,
        usageKnown,
        utc,
      },
    };
  }

  function check(candidate: Snapshot, invoke: () => Check) {
    current(candidate);
    const checkId = `check-${cursor.sequence + 1}`;
    const candidateRef = candidate.ref;
    record({
      kind: "check-started",
      checkId,
      candidateRef,
      recipe: candidate.recipe,
    });
    const { passed, output } = invoke();
    requireSafeEvidence(output);
    if (
      typeof passed !== "boolean" ||
      typeof output !== "string" ||
      !safeText(output) ||
      byteLength(output) > historyLimits.output
    )
      stopHistory("invalid-check-evidence");
    current(candidate, "The repository changed during testing.");
    record({ kind: "check-completed", checkId, candidateRef, passed, output });
    return Object.freeze({ candidateRef, passed, output });
  }

  function apply(
    candidate: Snapshot,
    input: Omit<SnapshotInput, "pin" | "files">,
    edits: readonly Readonly<{ path: string; content: string }>[],
    invoke: () => void,
    summary: string,
  ) {
    requireSafeEvidence(summary);
    if (!safeText(summary) || byteLength(summary) > historyLimits.output)
      stopHistory("invalid-edit-summary");
    current(
      candidate,
      "The repository changed while edits were being prepared.",
    );
    const editId = `edit-${cursor.sequence + 1}`;
    const paths = edits.map(({ path }) => path).sort();
    const edited = new Map(edits.map(({ path, content }) => [path, content]));
    const before = new Map(candidate.files.map((file) => [file.path, file]));
    record({ kind: "edit-intent", editId, candidateRef: candidate.ref, paths });
    uncertainPaths = paths;
    invoke();
    const snapshot = capture(input);
    const after = new Map(snapshot.files.map((file) => [file.path, file]));
    for (const path of new Set([...before.keys(), ...after.keys(), ...paths])) {
      const original = before.get(path);
      const changed = after.get(path);
      if (
        edited.has(path)
          ? !changed ||
            changed.content !== edited.get(path) ||
            (original
              ? original.mode !== changed.mode ||
                original.tracked !== changed.tracked
              : changed.tracked)
          : !original ||
            !changed ||
            original.content !== changed.content ||
            original.mode !== changed.mode ||
            original.tracked !== changed.tracked
      )
        stopHistory("edit-observation-mismatch");
    }
    record(
      {
        kind: "edit-observed",
        editId,
        candidateRef: snapshot.ref,
        paths,
        summary,
      },
      snapshot,
    );
    uncertainPaths = [];
    return snapshot;
  }

  function stopped(reason: string) {
    // Preserve the last confirmed cursor on stale or otherwise failed storage.
    try {
      record({ kind: "stopped", reason, possiblePaths: uncertainPaths });
    } catch {
      // The confirmed checkpoint still includes an unresolved intent when one was recorded.
    }
  }

  return {
    read,
    at: (next: Step) => {
      step = next;
    },
    capture,
    create: (input: SnapshotInput) => {
      const result = createSnapshot(input, ports.sha256);
      if (result.kind === "refused") stopHistory(result.reason);
      return result.snapshot;
    },
    current,
    record,
    save: (snapshot: Snapshot) =>
      record({ kind: "snapshot", candidateRef: snapshot.ref }, snapshot),
    attempt,
    check,
    apply,
    stopped,
  };
}

export function planningBaseline(
  history: ReturnType<typeof openLocalHistory>,
  ports: LocalHistoryPorts,
  requirement: string,
  recipe: string,
) {
  const baseline = history.capture({
    scope: {
      runId: ports.identity.runId,
      milestone: "local-planning",
      artifact: "plan",
      requirement,
      criteria: [],
    },
    baselineRef: null,
    parentRef: null,
    approvedPlanRef: null,
    plan: null,
    recipe: `${recipe} Image ${ports.image}`,
  });
  return baseline;
}

export function codeBaseline(
  history: ReturnType<typeof openLocalHistory>,
  baseline: Snapshot,
  draft: Snapshot,
  milestone: string,
) {
  history.at({ phase: "code", round: 0 });
  const code = history.create({
    ...baseline,
    scope: { ...draft.scope, artifact: "code", milestone },
    approvedPlanRef: draft.ref,
  });
  history.save(code);
  return code;
}
