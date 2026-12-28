import type { HistoryCheckpoint } from "../../domain/review/history/checkpoints.js";
import {
  verifiedHunks,
  type DiffPort,
} from "../../domain/review/history/hunks.js";
import {
  reviewThreads,
  type ReviewRound,
} from "../../domain/review/history/rounds.js";
import {
  inventoryChanges,
  type Snapshot,
} from "../../domain/review/history/snapshots.js";

// Keep untrusted observations on one quoted line, including embedded terminal
// controls and directional marks. Never render an event as a command to run.
function data(value: unknown) {
  return JSON.stringify(value).replace(/[\p{Cf}\p{Cc}\p{Zl}\p{Zp}]/gu, (char) =>
    char
      .split("")
      .map((unit) => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0"))
      .join(""),
  );
}

function delta(from: Snapshot, to: Snapshot, diff: DiffPort) {
  const { files, planChanged } = inventoryChanges(from, to);
  const lines = [
    "  Changes from " + from.ref + " · " + data(files.map((file) => file.path)),
  ];
  if (planChanged)
    lines.push(
      "  Plan before " + data(from.plan),
      "  Plan after " + data(to.plan),
    );
  if (!planChanged && !files.length) lines.push("  No observed change");
  for (const file of files) {
    const { path, kind, before, after } = file;
    const metadata = (entry: typeof before) =>
      entry && { mode: entry.mode, tracked: entry.tracked };
    lines.push(
      "  " +
        kind +
        " " +
        data({ path, before: metadata(before), after: metadata(after) }),
    );
    const hunks = verifiedHunks([file], diff);
    if (!hunks) lines.push("  Full change " + data(file));
    else for (const hunk of hunks) lines.push("  Hunk " + data(hunk));
  }
  return lines;
}

export function historyText(checkpoint: HistoryCheckpoint, diff: DiffPort) {
  const { identity, cursor, snapshots, records, pending } = checkpoint;
  const lines = [
    "Private local review history · untrusted evidence for inspection only",
    "Run " + data(identity),
    "Checkpoint " + data(cursor),
    "Pending effects · completion unknown " + data(pending),
    "Compare this cursor with review-history.json before using this view.",
  ];
  const byRef = new Map(snapshots.map((snapshot) => [snapshot.ref, snapshot]));
  const edits = new Map<string, string>();
  const attempts = new Map<string, string | null>();
  const rounds: Record<ReviewRound["phase"], ReviewRound[]> = {
    plan: [],
    code: [],
  };
  for (const { sequence, event } of records) {
    const { utc, kind, phase, round } = event;
    lines.push("", [sequence, utc, phase, round, kind].join(" · "));
    if (event.kind === "attempt-started")
      attempts.set(event.attemptId, event.candidateRef);
    if (event.kind === "edit-intent")
      edits.set(event.editId, event.candidateRef);
    if (event.kind === "policy-review") {
      const { candidateRef, attemptId, evaluation } = event;
      lines.push(
        "  Reviewed " + candidateRef,
        "  Policy subject " + data(evaluation.subject),
        "  Reviewer attempt " + data(attemptId),
        "  Risks " + data(evaluation.review.risks),
      );
      for (const finding of evaluation.review.findings)
        lines.push("  Finding " + data(finding));
      for (const recheck of evaluation.review.rechecks)
        lines.push("  Recheck " + data(recheck));
      for (const confirmation of evaluation.review.confirmations)
        lines.push("  Confirmation " + data(confirmation));
      for (const comment of evaluation.comments)
        lines.push("  Thread " + data(comment));
      continue;
    }
    if (event.kind === "policy-responses") {
      const { candidateRef, attemptId, responses, summary } = event;
      lines.push(
        "  Candidate " + candidateRef,
        "  Author attempt " + data(attemptId),
      );
      if (event.withheldPaths)
        lines.push(
          "  Proposed edits withheld pending operator decision " +
            data(event.withheldPaths),
        );
      if (summary !== undefined) lines.push("  Summary " + data(summary));
      for (const reply of responses) lines.push("  Author " + data(reply));
      if (attempts.get(attemptId) === candidateRef)
        lines.push("  No observed change");
      continue;
    }
    if (event.kind === "review-recorded") {
      const review = event.review;
      rounds[phase].push(review);
      lines.push(
        "  Reviewed " + review.candidateRef,
        "  Risks " + data(review.risks),
      );
      for (const finding of review.findings)
        lines.push("  Finding " + data(finding));
      for (const reply of review.responses)
        lines.push("  Author " + data(reply));
      for (const recheck of review.rechecks)
        lines.push("  Recheck " + data(recheck));
      for (const { origin } of reviewThreads(rounds[phase])) {
        const reply = review.responses.find((item) => item.id === origin.id);
        const decision = review.rechecks.find((item) => item.id === origin.id);
        lines.push(
          "  Thread " +
            data({
              id: origin.id,
              priority: origin.finding.priority,
              reply: reply?.decision ?? "unanswered",
              review: decision?.decision ?? "open",
            }),
        );
      }
      continue;
    }
    const {
      key: _key,
      utc: _utc,
      kind: _kind,
      phase: _phase,
      round: _round,
      ...evidence
    } = event;
    lines.push("  " + data(evidence));
    if (
      event.kind === "author-response" &&
      attempts.get(event.author.attempt.id) === event.author.candidateRef
    )
      lines.push("  No observed change");
    if (event.kind !== "snapshot" && event.kind !== "edit-observed") continue;
    const {
      files: _files,
      plan: _plan,
      ...manifest
    } = byRef.get(event.candidateRef)!;
    lines.push("  Candidate " + data(manifest));
    const prior = manifest.parentRef ?? manifest.baselineRef;
    const source =
      event.kind === "edit-observed" ? edits.get(event.editId) : prior;
    if (source)
      lines.push(
        ...delta(byRef.get(source)!, byRef.get(event.candidateRef)!, diff),
      );
    if (prior && prior !== source)
      lines.push(
        ...delta(byRef.get(prior)!, byRef.get(event.candidateRef)!, diff),
      );
  }
  return lines.join("\n") + "\n";
}
