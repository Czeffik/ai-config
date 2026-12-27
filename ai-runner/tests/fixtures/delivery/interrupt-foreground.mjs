import { Database } from "node:sqlite";

const saved = new WeakSet();
const refObserved = new WeakSet();
const prepare = Database.prototype.prepare;
const exec = Database.prototype.exec;
Database.prototype.prepare = function (sql) {
  const statement = prepare.call(this, sql);
  if (!/^INSERT (?:OR IGNORE )?INTO records/.test(sql)) return statement;
  const run = statement.run.bind(statement);
  statement.run = (...args) => {
    const result = run(...args);
    if (result.changes !== 1) return result;
    const fixture = process.env.F8C_FIXTURE_INTERRUPTION;
    const conflictStop =
      fixture === "conflict-stop" &&
      args[0] === "runtime-stop" &&
      JSON.parse(args[2]).reservation.target.assignment.role ===
        "conflict-resolution";
    const candidateCaptured =
      fixture === "candidate-captured" && args[0] === "delivery-candidate";
    const syncWriterExited =
      fixture === "sync-writer-exited" && args[0] === "sync-ref-writer-exited";
    const targetPin =
      fixture === "target-pin" && args[0] === "target-pin-history";
    const ordinaryCheckStart =
      fixture === "ordinary-check-start" && args[0] === "effect-start";
    const ordinaryCheckPassed =
      fixture === "ordinary-check-passed" &&
      args[0] === "run" &&
      JSON.parse(args[2]).phase === "checked";
    const cardReceipt = fixture === "card-receipt" && args[0] === "integration";
    if (fixture === "card-ref-observed" && args[0] === "effect") {
      const effect = JSON.parse(args[2]);
      if (
        effect.state === "observed" &&
        effect.reservation.target.kind === "commit"
      )
        refObserved.add(this);
    }
    const syncReview =
      args[0] === "sync-review" &&
      (fixture === "pre-sync-review" || fixture === "post-sync-review") &&
      JSON.parse(args[2]).approval.purpose === fixture.replace("-review", "");
    if (
      conflictStop ||
      candidateCaptured ||
      syncWriterExited ||
      targetPin ||
      ordinaryCheckStart ||
      ordinaryCheckPassed ||
      cardReceipt ||
      syncReview
    )
      saved.add(this);
    return result;
  };
  return statement;
};
Database.prototype.exec = function (sql) {
  const result = exec.call(this, sql);
  if (sql === "COMMIT" && saved.has(this)) process.kill(process.pid, "SIGKILL");
  if (sql === "COMMIT" && refObserved.delete(this))
    throw new Error("Fixture interrupted after the durable ref observation.");
  return result;
};
