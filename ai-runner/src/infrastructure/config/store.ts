import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  holdsCustody,
  same,
  sameOwner,
  worktreeCustodyKeys,
  type Owner,
  type Worktree,
  type WorktreeCustodian,
} from "../../domain/coordination/identity.js";
import { CliError } from "../../interfaces/cli/cli.js";
import type { HumanAttestation } from "../../domain/evidence.js";
import { withLocalRun } from "../processes/local-supervisor.js";
import { sqliteRunner, type Supervisor } from "../sqlite/index.js";
import {
  currentRun,
  managedRun,
  writeRun,
  requireApproval,
  requireRun,
  type Authority,
  type PlanReview,
  type Reader,
  type Run,
} from "../sqlite/ledger.js";
import {
  openStorage,
  requireCurrent,
  type Storage,
  type StorageMode,
} from "../sqlite/storage.js";

export function localOperator() {
  const uid = process.getuid?.();
  if (uid === undefined || uid !== process.geteuid?.())
    throw new CliError(
      "unauthorized",
      "Run the CLI as the authenticated local account, without privilege switching.",
    );
  return `uid:${uid}`;
}

export function storeHome(path: string, start: boolean) {
  const exists = lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  const home =
    exists || start ? join(realpathSync(dirname(path)), basename(path)) : path;
  return { home, exists };
}

export function openCliStore(home: string, mode: StorageMode) {
  try {
    return openStorage(home, mode);
  } catch {
    throw new CliError(
      "store",
      "Cannot open the private v2 store. Check its ownership, permissions, filesystem and schema version.",
    );
  }
}

export function ownedRun(store: Storage, id: string, operator: string) {
  return store.read((tx) => readOwnedRun(tx, id, operator));
}

export function readOwnedRun(tx: Reader, id: string, operator: string) {
  const run = currentRun(tx, id);
  if (!run)
    throw new CliError(
      "not-found",
      "No run with that exact ID exists in this store.",
    );
  if (run.state.owner !== operator)
    throw new CliError(
      "unauthorized",
      "The recorded owner does not match the authenticated local account.",
    );
  return run;
}

export function storedReview(
  store: Storage,
  id: string,
  run: Run,
  planRef: string,
): PlanReview {
  const review = store.read((tx) => tx.get<PlanReview>("plan-review", [id]));
  if (
    run.state.history.at(-1)?.profile.version !== 1 ||
    !review ||
    !review.passed ||
    review.runId !== run.state.runId ||
    review.planRef !== planRef ||
    review.author !== run.state.history.at(-1)?.plan.author ||
    review.reviewer === review.author
  )
    throw new CliError(
      "untrusted-evidence",
      "No passing independent plan-review receipt matches this exact run and plan reference.",
    );
  return review;
}

export function assertApproval(store: Storage, run: Run, operator: string) {
  const active = run.state.history.at(-1);
  if (!active?.approval || !active.review || active.status !== "approved")
    throw new CliError(
      "conflict",
      "Review and approve the current plan before preparing execution.",
    );
  try {
    store.read((tx) => {
      const current = currentRun(tx, run.state.runId);
      requireCurrent(current?.version === run.version);
      requireApproval(
        tx,
        current,
        run.state,
        { actor: operator, proofId: active.approval!.proofId },
        active.review!.receiptId,
        active.approval!.proofId,
      );
    });
  } catch {
    throw new CliError(
      "untrusted-evidence",
      "The recorded approval or independent review is missing or has changed.",
    );
  }
  return active;
}

type Manual = Readonly<{ supervisor: Supervisor; pid: number }>;
export type ManualPorts = ReturnType<ReturnType<typeof sqliteRunner>["run"]>;

export function activeSupervisor(store: Storage, id: string) {
  return store.read((tx) => tx.get<Supervisor>("supervisor", [id])) !== null;
}

export function supervisorInspection(store: Storage, id: string) {
  return store.read((tx) => ({
    supervisor: tx.get<Supervisor>("supervisor", [id]),
    manual: tx.get<Manual>("cli-supervisor", [id]),
  }));
}

type SupervisorInspection = ReturnType<typeof supervisorInspection>;
export function stoppedManual({ supervisor, manual }: SupervisorInspection) {
  if (
    !supervisor ||
    !manual ||
    !same(supervisor, manual.supervisor) ||
    !Number.isSafeInteger(manual.pid) ||
    manual.pid <= 0
  )
    return false;
  try {
    process.kill(manual.pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

export async function withManualWriter<T>(
  store: Storage,
  run: Run,
  operation: (ports: ManualPorts) => Promise<T>,
  recovery?: Readonly<{
    witness: SupervisorInspection;
    guard: (tx: Reader) => void;
  }>,
) {
  const id = run.state.runId;
  if (store.read((tx) => managedRun(tx, id)) && !recovery?.witness.manual) {
    const managed = await withLocalRun(store.home, id, async (ports, epoch) => {
      const current = writeRun(store, epoch, id, (tx) => {
        tx.expect("run", [id], run);
        recovery?.guard(tx);
      });
      if (current !== "recorded")
        throw new CliError(
          "conflict",
          "The current run changed before acquiring writer custody.",
        );
      return operation(ports);
    });
    if (managed.kind !== "completed")
      throw new CliError(
        "conflict",
        "An active supervisor or retained worker owns this run.",
      );
    return managed.value;
  }
  const supervisor = { runId: id, token: randomUUID() };
  const manual = { supervisor, pid: process.pid };
  const acquired = store.write((tx) => {
    tx.expect("run", [id], run);
    const witness = recovery?.witness;
    tx.expect("supervisor", [id], witness?.supervisor ?? null);
    tx.expect("cli-supervisor", [id], witness?.manual ?? null);
    if (witness?.supervisor || witness?.manual)
      requireCurrent(stoppedManual(witness));
    recovery?.guard(tx);
    tx.put("supervisor", [id], supervisor);
    tx.put("cli-supervisor", [id], manual);
  });
  if (acquired !== "recorded")
    throw new CliError(
      "conflict",
      "The state changed or a supervisor owns this run. Inspect status and resume through the recorded owner.",
    );
  try {
    return await operation(sqliteRunner(store).run(supervisor));
  } finally {
    store.write((tx) => {
      tx.expect("supervisor", [id], supervisor);
      tx.expect("cli-supervisor", [id], manual);
      tx.delete("cli-supervisor", [id]);
      tx.delete("supervisor", [id]);
    });
  }
}

export const newAuthority = (operator: string) => ({
  actor: operator,
  proofId: `local:${randomUUID()}`,
});

type Acceptance = Extract<HumanAttestation, { kind: "acceptance" }>;
export type AcceptanceTime = Readonly<{
  owner: Owner;
  attestation: Acceptance;
  authority: Authority;
  version: number;
  at: string;
}>;

/** Bind the authenticated human decision's time before its exact attestation is applied. */
export function recordAcceptanceTime(
  store: Storage,
  supervisor: Supervisor,
  owner: Owner,
  version: number,
  attestation: Acceptance,
  authority: Authority,
) {
  return writeRun(store, supervisor, owner.runId, (tx) => {
    const run = requireRun(tx, owner, version);
    requireCurrent(
      run.phase === "ready" &&
        attestation.planRef === owner.planRef &&
        attestation.operator === run.state.owner &&
        authority.actor === run.state.owner,
    );
    tx.expect("human-acceptance", [attestation.id], attestation);
    tx.expect("authority", [owner.runId, authority.proofId], authority);
    tx.insert("acceptance-time", [attestation.id], {
      owner,
      attestation,
      authority,
      version,
      at: new Date().toISOString(),
    } satisfies AcceptanceTime);
  });
}

export function integrationRegistration(
  tx: Reader,
  repository: string,
  ref: string,
) {
  const common = join(repository, ".git");
  const refCustody = tx.get<WorktreeCustodian>("worktree-custody", [
    "worktree-ref",
    common,
    ref,
  ]);
  const worktree = refCustody?.worktree;
  const matches = (entry?: Worktree) =>
    !!entry &&
    ((entry.repository === repository && entry.ref === ref) ||
      (worktree !== undefined && entry.path === worktree.path));
  const registered = tx.all<Worktree>("worktree").filter(matches);
  const custody = tx
    .all<WorktreeCustodian>("worktree-custody")
    .filter((entry) => matches(entry.worktree));
  if (!refCustody && registered.length === 0 && custody.length === 0)
    return { kind: "unused" as const };
  if (
    !worktree ||
    worktree.repository !== repository ||
    worktree.ref !== ref ||
    worktree.access !== "write" ||
    !Number.isSafeInteger(worktree.generation) ||
    worktree.generation < 1 ||
    registered.length !== 1 ||
    custody.length !== 2 ||
    !same(tx.get<Worktree>("worktree", [worktree.id]), worktree)
  )
    return { kind: "conflict" as const };
  const [pathKey] = worktreeCustodyKeys(worktree, common);
  return holdsCustody(
    {
      path: tx.get<WorktreeCustodian>("worktree-custody", pathKey),
      ref: refCustody,
    },
    worktree,
    common,
    "linked",
  )
    ? { kind: "linked" as const, worktree }
    : { kind: "conflict" as const };
}

export function integrationCheckout(tx: Reader, owner: Owner, ref: string) {
  const registration = integrationRegistration(tx, owner.repository, ref);
  return registration.kind === "linked" &&
    sameOwner(registration.worktree, owner)
    ? registration.worktree
    : null;
}
