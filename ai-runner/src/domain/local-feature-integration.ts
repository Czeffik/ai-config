import { freeze } from "./contract-values.js";
import { same } from "./coordination/identity.js";
import {
  inspectLocalFeaturePrefix,
  type LocalFeatureProgress,
} from "./local-feature-progress.js";
import { isLocalFeatureCommitId } from "./local-feature.js";
import type { Check } from "./local-types.js";

export type IntegrationPair = Readonly<{
  taskId: string;
  ownerUid: number;
  version: number;
  repository: string;
  mainRef: string;
  main: string;
  featureRef: string;
  feature: string;
  tree: string;
  digest: string;
}>;

export type IntegrationPreviewFacts = Readonly<{
  ownerUid: number;
  version: number;
  main: string;
  feature: string;
  tree: string;
  clean: boolean;
  custody: boolean;
  mainFree: boolean;
  descendant: boolean;
  pending: readonly string[];
  // The trusted checker ran the fixed recipe on the exact prospective tree.
  check: Check | null;
  image: string;
}>;

export type IntegrationConsent = Readonly<{
  ownerUid: number;
  exclusive: boolean;
  confirmed: IntegrationPair | null;
}>;

export type IntegrationObservation = Readonly<{
  main: string;
  feature: string;
  tree: string;
  writerMatches: boolean;
  custody: boolean;
  mainFree: boolean;
}>;

function blocked<Reason extends string>(reason: Reason) {
  return freeze({ kind: "blocked", reason } as const);
}

function validPair(pair: IntegrationPair) {
  return (
    Number.isSafeInteger(pair.ownerUid) &&
    pair.ownerUid >= 0 &&
    Number.isSafeInteger(pair.version) &&
    pair.version >= 1 &&
    typeof pair.taskId === "string" &&
    /^[a-zA-Z0-9][a-zA-Z0-9_-]*(?![\s\S])/u.test(pair.taskId) &&
    typeof pair.repository === "string" &&
    pair.repository.startsWith("/") &&
    !pair.repository.includes("\0") &&
    pair.mainRef === "refs/heads/main" &&
    typeof pair.featureRef === "string" &&
    /^refs\/heads\/ai-runner\/[a-z][a-z0-9]*(?:-[a-z0-9]+)*\/[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?![\s\S])/u.test(
      pair.featureRef,
    ) &&
    isLocalFeatureCommitId(pair.main) &&
    isLocalFeatureCommitId(pair.feature) &&
    pair.main !== pair.feature &&
    isLocalFeatureCommitId(pair.tree) &&
    typeof pair.digest === "string" &&
    /^[a-f0-9]{64}(?![\s\S])/u.test(pair.digest)
  );
}

export function previewIntegration(
  progress: LocalFeatureProgress,
  facts: IntegrationPreviewFacts,
) {
  const { reservation, evidence } = progress;
  if (
    !Number.isSafeInteger(facts.ownerUid) ||
    facts.ownerUid < 0 ||
    facts.ownerUid !== reservation.ownerUid ||
    facts.custody !== true
  )
    return blocked("unverified-custody");
  if (
    !Number.isSafeInteger(facts.version) ||
    facts.version < 1 ||
    reservation.targetRef !== "refs/heads/main" ||
    reservation.targetCommit !== reservation.start ||
    !isLocalFeatureCommitId(reservation.start) ||
    reservation.branch?.ref !== `refs/heads/${reservation.branch?.name}`
  )
    return blocked("invalid-journal");
  if (
    !Array.isArray(facts.pending) ||
    facts.pending.length !== 1 ||
    facts.pending[0] !== "integration"
  )
    return blocked("pending-prerequisites");
  if (facts.main !== reservation.start) return blocked("main-moved");
  if (facts.mainFree !== true) return blocked("main-in-use");

  const verified = inspectLocalFeaturePrefix(progress);
  if (
    facts.clean !== true ||
    !evidence ||
    verified?.complete !== true ||
    verified.head !== facts.feature ||
    verified.tree !== facts.tree
  )
    return blocked("unverified-feature");
  if (facts.descendant !== true) return blocked("not-fast-forward");

  const pair: IntegrationPair = {
    taskId: reservation.taskId,
    ownerUid: facts.ownerUid,
    version: facts.version,
    repository: reservation.repository.root,
    mainRef: reservation.targetRef,
    main: facts.main,
    featureRef: reservation.branch.ref,
    feature: facts.feature,
    tree: facts.tree,
    digest: evidence.digest,
  };
  if (!validPair(pair)) return blocked("invalid-journal");
  if (
    facts.check?.passed !== true ||
    typeof facts.check.output !== "string" ||
    facts.image !== evidence.check.image
  )
    return blocked("fresh-check-required");
  return freeze({ kind: "preview", pair } as const);
}

export function authorizeIntegration(
  preview: IntegrationPair,
  current: IntegrationPair,
  consent: IntegrationConsent,
) {
  if (!validPair(preview)) return blocked("invalid-pair");
  if (consent.ownerUid !== preview.ownerUid)
    return blocked("owner-confirmation-required");
  if (consent.exclusive !== true) return blocked("exclusive-window-required");
  if (!same(preview, current)) return blocked("stale-preview");
  if (!same(preview, consent.confirmed))
    return blocked("pair-confirmation-required");
  return freeze({ kind: "authorized", pair: { ...preview } } as const);
}

export function confirmIntegration(
  pair: IntegrationPair,
  observation: IntegrationObservation,
) {
  if (!validPair(pair)) return blocked("invalid-pair");
  if (
    observation.writerMatches !== true ||
    observation.custody !== true ||
    observation.mainFree !== true ||
    observation.main !== pair.feature ||
    observation.feature !== pair.feature ||
    observation.tree !== pair.tree
  )
    return blocked("unconfirmed-integration");
  return freeze({ kind: "integrated", pair: { ...pair } } as const);
}
