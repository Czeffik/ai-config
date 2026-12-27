import { z } from "zod";
import { freeze, type DeepReadonly } from "./contract-values.js";
import {
  expectedJvmApplicationVersion,
  jvmExpectedCheckContext,
  jvmSourceMetadata,
  type JvmCheck,
  type JvmExpectedCheckContext,
  type JvmMachineReceipt,
} from "./jvm-contracts.js";

const id = z.string().refine((value) => value.trim().length > 0);
const gitObject = z.string().regex(/^[a-f0-9]{40}$/);
const mergeParents = z.tuple([gitObject, gitObject]);

const buildSubject = z.strictObject({
  runId: id,
  planRef: id,
  phase: z.enum(["ordinary-card", "ordinary-stage", "pre-sync", "post-sync"]),
  tree: gitObject,
  head: gitObject,
  sourceId: id,
  generation: z.int().positive(),
  sync: z
    .strictObject({
      previewId: id,
      targetPinId: id.nullable(),
      receiptId: id.optional(),
    })
    .optional(),
});

export type JvmBuildSubject = DeepReadonly<z.infer<typeof buildSubject>>;
export type JvmBuildFacts = JvmBuildSubject &
  Readonly<{
    source: JvmExpectedCheckContext["source"];
    observedParents?: readonly string[];
    /** Supplied after the durable sync effect is revalidated against Git. */
    syncHead?: Readonly<{
      id: string;
      owner: Readonly<{ runId: string; planRef: string }>;
      head: string;
      candidate: string;
      parents: readonly [string, string];
    }>;
  }>;

function checksHead(phase: JvmBuildSubject["phase"]): boolean {
  return phase === "ordinary-stage" || phase === "post-sync";
}

export const jvmBuildContext = buildSubject
  .extend({
    source: jvmSourceMetadata,
    parents: mergeParents.optional(),
  })
  .refine((build) => {
    if (
      build.source.revision !== build.head ||
      build.source.kind !==
        (checksHead(build.phase) ? "verified-commit" : "verified-parent")
    )
      return false;
    switch (build.phase) {
      case "ordinary-card":
      case "ordinary-stage":
        return build.sync === undefined && build.parents === undefined;
      case "pre-sync":
        return (
          !!build.sync &&
          build.sync.receiptId === undefined &&
          build.parents === undefined
        );
      case "post-sync":
        return (
          !!build.sync?.receiptId &&
          !!build.parents &&
          build.parents[0] !== build.parents[1] &&
          build.parents.every((parent) => parent !== build.head)
        );
    }
  }, "Build metadata disagrees with the verified check subject")
  .transform(freeze);
export type JvmBuildContext = DeepReadonly<z.infer<typeof jvmBuildContext>>;

const parseSubject = buildSubject.safeParse;
const parseBuild = jvmBuildContext.safeParse;
const parseParents = mergeParents.safeParse;
const parseExpected = jvmExpectedCheckContext.safeParse;

/** The caller supplies Git custody facts independently of the check result.
 * Use original intent and observed direct-child history when verifying a historical card.
 */
export function verifyJvmBuildContext(
  subject: JvmBuildSubject,
  facts: JvmBuildFacts | null | undefined,
): JvmBuildContext | null {
  if (!facts) return null;
  const { source, syncHead, observedParents, ...identity } = facts;
  const observed = parseSubject(identity);
  const expected = parseSubject(subject);
  if (
    !observed.success ||
    !expected.success ||
    JSON.stringify(observed.data) !== JSON.stringify(expected.data)
  )
    return null;
  if (subject.phase !== "post-sync") {
    if (syncHead !== undefined || observedParents !== undefined) return null;
    const build = parseBuild({ ...observed.data, source });
    return build.success ? build.data : null;
  }
  const parents = parseParents(observedParents);
  if (
    !parents.success ||
    !syncHead ||
    syncHead.id !== subject.sync?.receiptId ||
    syncHead.owner?.runId !== subject.runId ||
    syncHead.owner?.planRef !== subject.planRef ||
    syncHead.head !== observed.data.head ||
    syncHead.candidate !== observed.data.tree ||
    !Array.isArray(syncHead.parents) ||
    syncHead.parents.length !== 2 ||
    syncHead.parents[0] !== parents.data[0] ||
    syncHead.parents[1] !== parents.data[1]
  )
    return null;
  const build = parseBuild({ ...observed.data, source, parents: parents.data });
  return build.success ? build.data : null;
}

/** Missing live facts are distinct from the absence of a build seal in a legacy check. */
export function sameJvmBuildContext(
  sealed: JvmBuildContext | null | undefined,
  observed: JvmBuildContext | null | undefined,
): boolean {
  if (sealed === undefined && observed === undefined) return true;
  const first = parseBuild(sealed);
  const second = parseBuild(observed);
  return (
    first.success &&
    second.success &&
    JSON.stringify(first.data) === JSON.stringify(second.data)
  );
}

function receiptCandidate(build: JvmBuildContext) {
  return checksHead(build.phase)
    ? { candidate: build.head, candidateKind: "head" as const }
    : { candidate: build.tree, candidateKind: "tree" as const };
}

function buildScope(build: JvmBuildContext) {
  return build.phase === "ordinary-card" ? "card" : "stage";
}

/** Compare a prevalidated receipt's origin against the check seal without a recipe.
 * Call the recipe gate before relying on the result.
 */
export function jvmReceiptMatchesBuild(
  receipt: JvmMachineReceipt,
  build: JvmBuildContext,
): boolean {
  const { candidate, candidateKind } = receiptCandidate(build);
  return (
    receipt.candidate === candidate &&
    receipt.candidateKind === candidateKind &&
    receipt.runId === build.runId &&
    receipt.planRef === build.planRef &&
    receipt.scope === buildScope(build) &&
    JSON.stringify(receipt.source) === JSON.stringify(build.source)
  );
}

export function expectedJvmCheckContext(
  build: JvmBuildContext,
  recipe: JvmCheck,
  attemptId: string,
): JvmExpectedCheckContext | null {
  const parsedBuild = parseBuild(build);
  if (!parsedBuild.success || recipe.scope !== buildScope(parsedBuild.data))
    return null;
  const { runId, planRef, source } = parsedBuild.data;
  const expected = parseExpected({
    runId,
    planRef,
    attemptId,
    ...receiptCandidate(parsedBuild.data),
    checkerDigest: recipe.pins.harnessDigest,
    imageId: recipe.pins.imageId,
    source,
    applicationVersion: expectedJvmApplicationVersion(
      recipe.assertions.artifact.version,
      source,
    ),
  });
  return expected.success ? freeze(expected.data) : null;
}
