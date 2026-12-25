import { createHash, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EffectReservation } from "../../domain/coordination/effects.js";
import {
  same,
  holdsCustody,
  type Worktree,
} from "../../domain/coordination/identity.js";
import {
  applyFiles,
  changed,
  identity,
  readRegular,
  requireFiles,
  requireGit,
  scan,
  type File,
} from "../git/files.js";
import { indexMatches, stage } from "../git/objects.js";
import type { GitSession, Link } from "../git/repository.js";
import type { LocalGitOptions } from "../git/types.js";

export function linkedIdentity(link: Link) {
  return [
    identity(link.workTree),
    identity(join(link.workTree, ".git")),
    identity(link.gitDir),
  ];
}

export function exactMaterialization(
  git: GitSession,
  integration: Worktree,
  options: LocalGitOptions,
  head: string,
  physical: ReturnType<typeof linkedIdentity>,
) {
  git.verifyOwnedPath(integration.path);
  const link = git.linked(integration.path, integration.ref);
  const use = options.authority.use(integration);
  requireGit(
    link.head === head &&
      same(linkedIdentity(link), physical) &&
      (use === "idle" || use === "exited") &&
      holdsCustody(
        options.authority.custody(integration),
        integration,
        options.gitCommonDirectory,
        "linked",
      ),
    "Task checkout identity changed during target sync",
  );
  return link;
}

/** Repair only an exact old/new materialization of the still-unmoved task
 * parent. Any other contents, index or custody require reconciliation. */
export function restoreCheckout(
  git: GitSession,
  link: Link,
  before: ReadonlyMap<string, File>,
  after: ReadonlyMap<string, File>,
  previousTree: string,
  candidateTree: string,
) {
  const files = scan(link.workTree, true).files;
  const checkoutIsPrevious = changed(before, files).length === 0;
  requireFiles(link.workTree, checkoutIsPrevious ? before : after, true);
  const indexIsPrevious = indexMatches(git, link, previousTree);
  requireGit(
    indexIsPrevious || indexMatches(git, link, candidateTree),
    "Task index contains unfamiliar changes",
  );

  if (!checkoutIsPrevious) applyFiles(link.workTree, after, before);
  if (!indexIsPrevious) stage(git, link, previousTree);
  requireFiles(link.workTree, before, true);
}

type CheckoutPreparation = Readonly<{
  version: 2;
  reservation: EffectReservation;
  integration: Worktree;
  identity: ReturnType<typeof linkedIdentity>;
  writerId: string;
}>;

function preparationPath(root: string, reservation: EffectReservation) {
  const { repository, runId, planRef } = reservation.owner;
  const identity = createHash("sha256")
    .update(JSON.stringify([repository, runId, planRef, reservation.id]))
    .digest("hex");
  return join(root, `sync-checkout-${identity}.json`);
}

export function recordCheckoutPreparation(
  root: string,
  reservation: EffectReservation,
  integration: Worktree,
  link: Link,
) {
  const preparation: CheckoutPreparation = {
    version: 2,
    reservation,
    integration,
    identity: linkedIdentity(link),
    writerId: randomUUID(),
  };
  writeFileSync(
    preparationPath(root, reservation),
    JSON.stringify(preparation),
    {
      flag: "wx",
      mode: 0o600,
      flush: true,
    },
  );
  return preparation;
}

export function readCheckoutPreparation(
  root: string,
  reservation: EffectReservation,
  integration: Worktree,
) {
  const record = JSON.parse(
    readRegular(preparationPath(root, reservation)).bytes.toString("utf8"),
  ) as CheckoutPreparation;
  requireGit(
    record.version === 2 &&
      same(record.reservation, reservation) &&
      same(record.integration, integration) &&
      typeof record.writerId === "string" &&
      /^[0-9a-f-]{36}$/u.test(record.writerId),
    "Task checkout preparation belongs to different durable intent",
  );
  return record;
}

export function refWriterMessage(preparation: CheckoutPreparation) {
  return `ai-runner target sync writer ${preparation.writerId}`;
}

export function requireRefWriter(
  common: string,
  ref: string,
  from: string,
  to: string,
  preparation: CheckoutPreparation,
) {
  // The files backend keeps existing reflogs even when automatic creation is
  // disabled. A later Git update must supersede this writer's last entry.
  const { bytes } = readRegular(join(common, "logs", ref));
  const start = bytes.lastIndexOf(10, bytes.length - 2) + 1;
  const end = bytes.length - 1;
  const latest = bytes.subarray(start, end).toString("utf8");
  requireGit(
    bytes[end] === 10 &&
      latest.startsWith(`${from} ${to} `) &&
      latest.slice(latest.indexOf("\t") + 1) === refWriterMessage(preparation),
    "Task ref transition is missing the exact writer's Git evidence",
  );
}
