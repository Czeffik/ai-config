import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";

export function advanceDuringSyncCommit({
  fixture,
  LocalTargetSync,
  GitSession,
  openStorage,
}) {
  const {
    store,
    repository,
    marker,
    stage,
    scope,
    before,
    after,
    afterRejection,
  } = fixture;
  const moveMain = (oldMain, newMain) =>
    execFileSync(
      "/usr/bin/git",
      ["update-ref", "refs/heads/main", newMain, oldMain],
      { cwd: repository, stdio: "pipe" },
    );
  const expected = stage === "reserved" ? "reserved" : "executing";
  function interpose() {
    if (existsSync(marker)) return;
    let evidence;
    {
      using db = openStorage(store, "read-only");
      evidence = db.read((tx) => {
        const hold = tx.get("holds", scope)?.ref;
        if (hold?.state !== expected) return null;
        const slot = tx.get("effect", [hold.id]);
        if (slot?.reservation.target.kind !== "sync") return null;
        return {
          slot,
          started: tx.get("effect-start", [hold.id]),
          reviewId: tx.get("sync-commit-intent", [hold.id]).expected.review.id,
        };
      });
    }
    if (!evidence) return;
    moveMain(before, after);
    writeFileSync(marker, JSON.stringify(evidence));
    return true;
  }
  if (stage === "cas") {
    const operate = GitSession.prototype.operate;
    GitSession.prototype.operate = function (args, options) {
      const moved =
        args[0] === "update-ref" && args.includes("--stdin") && interpose();
      const result = operate.call(this, args, options);
      if (moved && afterRejection && result.status === 128)
        moveMain(after, afterRejection);
      return result;
    };
  } else {
    const prepare = LocalTargetSync.prototype.prepare;
    LocalTargetSync.prototype.prepare = function (...args) {
      interpose();
      return prepare.apply(this, args);
    };
  }
}
