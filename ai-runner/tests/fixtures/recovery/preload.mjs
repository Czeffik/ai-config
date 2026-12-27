import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Database } from "node:sqlite";

const NativeDate = globalThis.Date;
const home = process.argv[process.argv.indexOf("--home") + 1];
const clockFile =
  process.env.RECOVERY_CLOCK ?? join(dirname(dirname(home)), "clock");
const time = JSON.parse(readFileSync(clockFile, "utf8"));
if (time) {
  const clock = () => time.start + NativeDate.now() - time.changedAt;
  // The host-side SDK launcher uses the native clock. The rehearsal moves time
  // forward so the launcher's absolute deadline cannot already have expired.
  globalThis.Date = class extends NativeDate {
    constructor(...args) {
      super(...(args.length ? args : [clock()]));
    }

    static now() {
      return clock();
    }
  };
}

if (process.env.RECOVERY_INTERRUPT) {
  const pending = new WeakMap();
  const prepare = Database.prototype.prepare;
  const exec = Database.prototype.exec;
  const matches = {
    "implementer-role-reserved": (bucket, value) =>
      bucket === "role-approval" && value.kind === "delivery",
    "correction-role-reserved": (bucket, value) =>
      bucket === "role-approval" && value.kind === "correction",
    reservation: (bucket) => bucket === "worker-reservation",
    registration: (bucket) => bucket === "claim",
    "model-write": (bucket, value) =>
      bucket === "runtime-stop" &&
      value.reservation.target.assignment.role === "implementer",
    "check-started": (bucket, value) =>
      bucket === "effect" &&
      value.state === "executing" &&
      value.reservation.target.kind === "ordinary-check",
    "check-finished": (bucket) => bucket === "checker-diagnostics",
    "review-recorded": (bucket) => bucket === "code-review",
    "commit-written": (bucket, value) =>
      bucket === "effect" &&
      value.state === "observed" &&
      value.reservation.target.kind === "commit",
    "merge-written": (bucket) => bucket === "sync-ref-writer-exited",
    "worker-removed": (bucket, value) =>
      bucket === "effect" &&
      value.state === "observed" &&
      value.reservation.target.kind === "remove-worktree",
    checkpoint: (bucket) => bucket === "local-checkpoint",
    "ready-checkpoint": (bucket, value) =>
      bucket === "verification-position" && value.readyId !== null,
  }[process.env.RECOVERY_INTERRUPT];
  if (!matches) throw Error("Unknown recovery interruption");

  Database.prototype.prepare = function (sql) {
    const statement = prepare.call(this, sql);
    if (!/^INSERT (?:OR IGNORE )?INTO records/.test(sql)) return statement;
    const run = statement.run.bind(statement);
    statement.run = (...args) => {
      const result = run(...args);
      const [bucket, , json] = args;
      const value = JSON.parse(json);
      if (result.changes === 1 && matches(bucket, value))
        pending.set(this, { bucket, value });
      return result;
    };
    return statement;
  };
  const interrupt = (record) => {
    writeFileSync(process.env.RECOVERY_WITNESS, JSON.stringify(record), {
      mode: 0o600,
      flag: "wx",
      flush: true,
    });
    process.kill(
      process.pid,
      process.env.RECOVERY_INTERRUPT === "ready-checkpoint"
        ? "SIGTERM"
        : "SIGKILL",
    );
  };
  Database.prototype.exec = function (sql) {
    const record = pending.get(this);
    // Git removed the worker and its ref before entering this transaction.
    // Crash before recording the removal receipt to leave a real evidence gap.
    if (
      sql === "COMMIT" &&
      record &&
      process.env.RECOVERY_INTERRUPT === "worker-removed"
    )
      interrupt(record);
    const result = exec.call(this, sql);
    if (sql === "ROLLBACK") pending.delete(this);
    if (sql === "COMMIT" && record) {
      pending.delete(this);
      interrupt(record);
    }
    return result;
  };
}

if (process.env.RECOVERY_START === "gated") {
  const message = once(process, "message");
  process.send("ready");
  const [command] = await message;
  if (command !== "go") throw Error("Unexpected start barrier message");
  process.disconnect();
}
