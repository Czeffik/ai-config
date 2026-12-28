import { readFileSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { createReviewHistory } from "../../../src/infrastructure/review-history/store.ts";

const [, , repo, report, encodedIdentity, interruption, encodedSeed] =
  process.argv;
const created = createReviewHistory(report, JSON.parse(encodedIdentity));
if (created.kind !== "created") throw Error("Could not create fixture history");
const seed = JSON.parse(encodedSeed);
let cursor = created.initial;
function append(event, snapshot) {
  const saved = created.store.append(cursor, event, snapshot);
  if (saved.kind !== "saved") throw Error("Could not write fixture checkpoint");
  cursor = saved.checkpoint.cursor;
}

if (seed) {
  for (const { event } of seed.checkpoint.records) {
    const snapshot =
      event.kind === "snapshot"
        ? seed.checkpoint.snapshots.find(
            ({ ref }) => ref === event.candidateRef,
          )
        : undefined;
    append(event, snapshot);
  }
  append(seed.intent);
  const path = join(repo, "src/Counter.java");
  writeFileSync(
    path,
    readFileSync(path, "utf8").replace("return 1", "return 2"),
  );
} else if (interruption === "after-phase") {
  append({
    phase: "plan",
    round: 0,
    utc: "2026-03-01T10:00:00.000Z",
    key: "stopped",
    kind: "stopped",
    reason: "The run ended before the next observation.",
    possiblePaths: [],
  });
}
writeSync(1, JSON.stringify(cursor));
process.kill(process.pid, "SIGKILL");
