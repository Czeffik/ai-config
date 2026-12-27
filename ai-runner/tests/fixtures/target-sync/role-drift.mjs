import childProcess, { execFileSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { Database } from "node:sqlite";

export function moveMainAtRoleBoundary(
  repository,
  boundary,
  witness,
  interruption,
) {
  const role = (value) => value.reservation?.target?.assignment?.role;
  const matches = {
    "pinned-ordinary-review": (bucket, value) =>
      bucket === "effect" &&
      value.state === "reserved" &&
      role(value) === "reviewer" &&
      value.reservation.target.ordinaryChecks?.target?.pin,
    "review-claim": (bucket, value) =>
      bucket === "effect" &&
      value.state === "reserved" &&
      value.reservation.target.sync &&
      role(value) === "reviewer",
    "conflict-admission": (bucket, value) =>
      bucket === "effect" &&
      value.state === "reserved" &&
      role(value) === "conflict-resolution",
    "conflict-projection": (bucket, value) =>
      bucket === "role-artifacts" &&
      !value.view &&
      role(value) === "conflict-resolution",
    "review-projection": (bucket, value) =>
      bucket === "role-artifacts" && !value.view && role(value) === "reviewer",
    "conflict-history": (bucket, value) =>
      bucket === "effect" &&
      value.state === "reserved" &&
      role(value) === "conflict-resolution",
    "conflict-view-foreign": (bucket, value) =>
      bucket === "role-artifacts" &&
      !!value.view &&
      !value.seal &&
      role(value) === "conflict-resolution",
    "conflict-start": (bucket, value) =>
      bucket === "effect" &&
      value.state === "executing" &&
      role(value) === "conflict-resolution",
    "conflict-stop": (bucket, value) =>
      bucket === "runtime-stop" && role(value) === "conflict-resolution",
    "conflict-result": (bucket, value) =>
      bucket === "role-result" &&
      value.state === "resolution-pending" &&
      value.expected.reservation.target.assignment.role ===
        "conflict-resolution",
  }[boundary];

  const prepare = Database.prototype.prepare;
  const exec = Database.prototype.exec;
  const pending = new WeakMap();
  const interrupt = new WeakSet();
  let moved = false;
  let historyReservation;
  function advance(reservation) {
    moved = true;
    execFileSync(
      "/usr/bin/git",
      ["commit", "--allow-empty", "-m", "Advance fixture main during role"],
      { cwd: repository, stdio: "pipe" },
    );
    writeFileSync(witness, JSON.stringify(reservation), { flag: "wx" });
  }
  if (boundary === "conflict-history") {
    const spawn = childProcess.spawnSync;
    childProcess.spawnSync = function (file, args, options) {
      const result = spawn(file, args, options);
      if (!moved && historyReservation && args.includes("merge-tree"))
        advance(historyReservation);
      return result;
    };
    syncBuiltinESMExports();
  }
  Database.prototype.prepare = function (sql) {
    const statement = prepare.call(this, sql);
    if (!/^INSERT (?:OR IGNORE )?INTO records/.test(sql)) return statement;
    const run = statement.run.bind(statement);
    statement.run = (...args) => {
      const result = run(...args);
      const [bucket, , json] = args;
      const value = JSON.parse(json);
      if (
        moved &&
        result.changes === 1 &&
        ((interruption === "observation" &&
          bucket === "effect-current-observation" &&
          value.status === "absent" &&
          value.target.assignment?.role === "conflict-resolution") ||
          (interruption === "settlement" &&
            bucket === "effect" &&
            value.state === "verified-absent" &&
            role(value) === "conflict-resolution"))
      )
        interrupt.add(this);
      if (!moved && result.changes === 1 && matches(bucket, value))
        pending.set(this, value);
      return result;
    };
    return statement;
  };
  Database.prototype.exec = function (sql) {
    const result = exec.call(this, sql);
    const value = pending.get(this);
    if (sql === "ROLLBACK") {
      pending.delete(this);
      interrupt.delete(this);
    }
    if (sql === "COMMIT" && interrupt.delete(this))
      throw new Error("Interrupted after committing expiry evidence");
    if (sql === "COMMIT" && value) {
      pending.delete(this);
      const reservation = value.reservation ?? value.expected.reservation;
      if (boundary === "conflict-history") historyReservation = reservation;
      else {
        if (boundary === "conflict-view-foreign")
          writeFileSync(
            join(value.view.directory, "foreign.txt"),
            "Keep unsealed contents.\n",
          );
        advance(reservation);
      }
    }
    return result;
  };
}
