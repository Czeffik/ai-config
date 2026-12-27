import { execFileSync } from "node:child_process";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Database } from "node:sqlite";
import { DockerChecker } from "../../../dist/infrastructure/checks/docker.js";
import { LocalTargetSync } from "../../../dist/infrastructure/target-sync/git.js";

const arm = join(process.cwd(), "move-main-before-check");
const repository = join(process.cwd(), "repo");
let timing;
try {
  timing = readFileSync(arm, "utf8");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

if (timing) {
  const git = (...args) =>
    execFileSync("/usr/bin/git", args, {
      cwd: repository,
      env: process.env,
      encoding: "utf8",
    }).trim();
  const advanceMain = () =>
    git("commit", "--allow-empty", "-m", "Move main before Docker");
  const advanceTask = () => {
    const ref = "refs/heads/codex/cli-fixture";
    const head = git("rev-parse", ref);
    const commit = git(
      "commit-tree",
      `${head}^{tree}`,
      "-p",
      head,
      "-m",
      "Move the task during checker retirement",
    );
    git("update-ref", ref, commit, head);
  };
  const move = () => {
    unlinkSync(arm);
    advanceMain();
  };
  const writes = new WeakMap();
  const postSyncAttempts = new Set();
  const prepare = Database.prototype.prepare;
  Database.prototype.prepare = function (sql) {
    const statement = prepare.call(this, sql);
    if (!/^INSERT (?:OR IGNORE )?INTO records/.test(sql)) return statement;
    const run = statement.run.bind(statement);
    statement.run = (...args) => {
      const result = run(...args);
      if (args[0] === "sync-check-attempt" && result.changes === 1) {
        const attempt = JSON.parse(args[2]);
        if (attempt.subject.phase === "post-sync")
          postSyncAttempts.add(attempt.id);
      }
      if (
        args[0] === "sync-check-start" &&
        timing === "crash-post-sync-after-start" &&
        postSyncAttempts.has(JSON.parse(args[1])[0])
      ) {
        writes.set(this, "post-sync-check-start");
        return result;
      }
      if (
        args[0] === "sync-check-dispatch" &&
        JSON.parse(args[2]).state === "authorized"
      )
        writes.set(this, "sync-check-authorized");
      if (
        result.changes === 1 &&
        ["sync-candidate", "sync-check-attempt", "sync-check-start"].includes(
          args[0],
        )
      )
        writes.set(this, args[0]);
      return result;
    };
    return statement;
  };
  let reads = 0;
  let previewed = false;
  let started = false;
  let driftedDuringRetirement = false;
  const exec = Database.prototype.exec;
  Database.prototype.exec = function (sql) {
    const result = exec.call(this, sql);
    if (sql === "COMMIT") {
      const effect = writes.get(this);
      writes.delete(this);
      if (
        (timing === "crash-after-reservation" &&
          effect === "sync-check-attempt") ||
        (timing === "crash-after-start" && effect === "sync-check-start") ||
        (timing === "crash-post-sync-after-start" &&
          effect === "post-sync-check-start") ||
        (timing === "crash-after-authorization" &&
          effect === "sync-check-authorized")
      ) {
        unlinkSync(arm);
        process.kill(process.pid, "SIGKILL");
      }
      if (effect === "sync-candidate") previewed = true;
      if (timing === "after-reservation" && effect === "sync-check-attempt")
        move();
      if (effect === "sync-check-start") {
        started = true;
        if (
          [
            "after-start",
            "again-during-retirement",
            "task-during-retirement",
          ].includes(timing)
        )
          move();
      }
    }
    return result;
  };
  if (timing === "cancel-during-image-inspect") {
    const imageAvailable = DockerChecker.prototype.imageAvailable;
    DockerChecker.prototype.imageAvailable = function (...args) {
      if (started && args[2]) {
        unlinkSync(arm);
        writeFileSync(join(this.configDir, "cancel-image-inspect"), "");
      }
      return imageAvailable.apply(this, args);
    };
  }
  const branches = LocalTargetSync.prototype.branches;
  LocalTargetSync.prototype.branches = function (integration) {
    if (timing === "before-reservation" && previewed && ++reads === 2) move();
    if (
      started &&
      ["second-authority-read", "before-dispatch"].includes(timing)
    ) {
      const read = timing === "second-authority-read" ? 2 : 3;
      if (++reads === read) move();
    }
    return branches.call(this, integration);
  };
  const advancement = LocalTargetSync.prototype.advancement;
  LocalTargetSync.prototype.advancement = function (...args) {
    if (started && !driftedDuringRetirement) {
      driftedDuringRetirement = true;
      if (timing === "again-during-retirement") advanceMain();
      if (timing === "task-during-retirement") advanceTask();
    }
    return advancement.apply(this, args);
  };
}
