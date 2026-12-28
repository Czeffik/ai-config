import type { Author, Comment } from "../../local-review-policy.js";
import type { HistoryCheckpoint, HistoryRole } from "./checkpoints.js";
import { canonicalJson, type Json } from "./bounds.js";
import { anchor, codeWidening, planScopeKey } from "./packets.js";
import { verifiedHunks, type DiffPort } from "./hunks.js";
import { policyReviews } from "./policy-evidence.js";
import { inventoryChanges, type Snapshot } from "./snapshots.js";

function contractPaths(plan: Json) {
  if (
    !plan ||
    typeof plan !== "object" ||
    !("tasks" in plan) ||
    !Array.isArray(plan.tasks)
  )
    return [];
  return (plan.tasks as readonly { contextFiles: readonly string[] }[]).flatMap(
    (task) => task.contextFiles,
  );
}

function planScope(plan: Json) {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) return null;
  const { objective, releaseOnly, demonstration, tests } = plan as Record<
    string,
    Json
  >;
  const paths = planScopeKey(plan);
  return (
    paths &&
    canonicalJson([
      paths,
      objective ?? null,
      releaseOnly ?? null,
      demonstration ?? null,
      tests ?? null,
    ])
  );
}

function thread(comment: Comment) {
  const {
    id,
    aliases,
    duplicateKey,
    material,
    status,
    priority,
    pending,
    milestone,
    reports,
    responses,
    rechecks,
  } = comment;
  return {
    id,
    aliases,
    duplicateKey,
    material,
    status,
    priority,
    pending,
    milestone,
    original: reports[0]?.finding,
    latest: reports.length > 1 ? reports.at(-1)?.finding : undefined,
    response: responses.at(-1)?.response ?? null,
    recheck: rechecks.at(-1)?.result ?? null,
  };
}

export function policyContext(
  checkpoint: HistoryCheckpoint,
  baseline: Snapshot,
  candidate: Snapshot,
  role: HistoryRole,
  data: object,
  diff: DiffPort,
) {
  if (role === "analyst" || role === "implementer") return data;
  const phase = candidate.scope.artifact;
  const rounds = policyReviews(checkpoint, phase);
  const author = role === "planner" || role === "corrector";
  const fields = data as {
    comments?: readonly Comment[];
    authors?: readonly Author[];
    author?: Author;
    planObligations?: readonly Comment[];
    repositoryFiles?: unknown;
    diff?: string;
    check?: { passed: boolean; output: string };
  };
  const files = Object.fromEntries(
    candidate.files.map((file) => [file.path, file.content]),
  );
  const latest = rounds.at(-1)?.evaluation;
  if (!latest)
    return role === "planner" ? data : { ...fields, repositoryFiles: files };
  const prior = rounds.at(author ? -2 : -1);
  const previous =
    prior && checkpoint.snapshots.find((s) => s.ref === prior.candidateRef);
  const from = previous ?? baseline;
  const delta = inventoryChanges(from, candidate);
  const hunks = verifiedHunks(delta.files, diff);
  const plan =
    phase === "plan"
      ? candidate.plan
      : (checkpoint.snapshots.find((s) => s.ref === candidate.approvedPlanRef)
          ?.plan ?? null);
  const contracts = contractPaths(plan);
  const comments = latest.comments.map(
    (comment) =>
      fields.comments?.find((current) => current.id === comment.id) ?? comment,
  );
  const paths = Object.keys(files);
  const locations = new Set<string>();
  let uncertain = false;
  for (const comment of comments) {
    for (const { finding } of comment.reports) {
      const path = paths.find((path) => anchor(path, finding.location));
      if (path) locations.add(path);
      else if (comment.material && phase === "code") uncertain = true;
    }
  }
  // Standing criteria and explicit replies can cite a different file from
  // the original report, even when the candidate received no edit.
  const cited = JSON.stringify([
    comments,
    fields.author?.criteria,
    fields.authors?.map((author) => author.criteria),
    fields.planObligations,
  ]);
  for (const path of paths) if (cited.includes(path)) locations.add(path);
  const priorCheck = prior?.evaluation.subject.check;
  const check = fields.check;
  const reason = (() => {
    if (prior && !previous) return "incomplete-history";
    if (!previous && role !== "corrector") return "first-review";
    if (uncertain) return "unlocated-material-evidence";
    if (!hunks) return "incomplete-delta";
    if (
      previous &&
      phase === "plan" &&
      planScope(previous.plan) !== planScope(candidate.plan)
    )
      return "changed-plan-scope";
    if (
      check?.passed === false &&
      previous &&
      (priorCheck?.passed !== false || priorCheck.output !== check.output)
    )
      return "new-check-failure";
    if (latest.review.risks.length) return "changed-risk";
    if (
      rounds.length > 1 &&
      comments.some(
        (c) =>
          c.material && c.reports[0]?.subject.round === latest.subject.round,
      )
    )
      return "new-material-finding";
    if (phase === "code")
      return codeWidening(
        {
          role,
          previous: previous ?? null,
          baseline,
          authority: {
            contractPaths: contracts,
            checkPaths: Object.keys(files).filter(
              (p) => p.startsWith("test/") || p.startsWith("src/test/"),
            ),
          },
        },
        delta.files,
      );
    return null;
  })();
  const relevant = new Set([
    ...contracts,
    ...locations,
    ...Object.keys(files).filter(
      (path) => path.startsWith("test/") || path.startsWith("src/test/"),
    ),
  ]);
  const history = {
    projection: reason ? "full" : "targeted",
    reason: reason ?? "bounded-follow-up",
    baselineRef: baseline.ref,
    previousRef: from.ref,
    candidateRef: candidate.ref,
    recipe: candidate.recipe,
    paths: Object.keys(files),
    threads: comments.map(thread),
    risks: latest.review.risks,
    delta: {
      noEdit: !delta.planChanged && !delta.files.length,
      paths: delta.files.map(({ path, kind, before, after }) => ({
        path,
        kind,
        beforeMode: before?.mode,
        afterMode: after?.mode,
      })),
      ...(delta.planChanged
        ? { priorPlan: from.plan, plan: candidate.plan }
        : {}),
      ...(hunks ? { hunks } : { changes: delta.files }),
    },
  };
  if (reason) return { ...data, repositoryFiles: files, history };
  // The full cumulative Git patch stays in the final report. Review the
  // verified incremental hunks with all affected tests and cited contracts.
  const { repositoryFiles: _files, diff: _patch, ...required } = fields;
  return {
    ...required,
    repositoryFiles: Object.fromEntries(
      Object.entries(files).filter(([path]) => relevant.has(path)),
    ),
    history,
  };
}
