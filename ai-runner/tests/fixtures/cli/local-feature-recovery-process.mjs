import childProcess from "node:child_process";
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, join } from "node:path";

const root = realpathSync(process.cwd());
if (!basename(root).startsWith("runner-cli-"))
  throw Error("The recovery process requires its disposable CLI workspace.");

function trace(line) {
  appendFileSync(join(root, "recovery-trace"), line + "\n");
}

function stop(point) {
  trace("stop:" + point);
  process.kill(process.pid, "SIGKILL");
}

function observeChildren(interrupt, ref) {
  const spawn = childProcess.spawnSync;
  const repository = join(root, "repo");
  childProcess.spawnSync = (command, args, options) => {
    const tool = basename(command);
    if (tool === "codex") {
      trace("unexpected:codex");
      throw Error("Live model execution is outside the recovery fixture.");
    }
    const gitHere =
      tool === "git" && args.includes("--git-dir=" + join(repository, ".git"));
    const worktreeAdd =
      gitHere && args.includes("worktree") && args.includes("--no-checkout");
    const featureUpdate =
      tool === "git" &&
      args.some((arg) =>
        arg.startsWith(
          "--git-dir=" + join(repository, ".git", "worktrees") + "/",
        ),
      ) &&
      args.includes("update-ref") &&
      args.includes(ref);
    if (worktreeAdd && interrupt === "reserved") stop(interrupt);
    if (featureUpdate && interrupt === "staged") stop(interrupt);

    const result = spawn(command, args, options);
    if (tool === "docker" && args[4] === "run") trace("jdk:" + result.status);
    if (result.status === 0) {
      if (worktreeAdd && interrupt === "partial") stop(interrupt);
      if (featureUpdate && interrupt === "committed") stop(interrupt);
    }
    return result;
  };
  syncBuiltinESMExports();
}

if (import.meta.main) {
  const { input, plan, increments, interrupt, accepted, id, authorized, ref } =
    JSON.parse(readFileSync(0, "utf8"));
  if (
    input.repository !== join(root, "repo") ||
    input.home !== join(root, "home", "v2")
  )
    throw Error("Unexpected repository or task home for recovery fixture.");
  observeChildren(interrupt, ref);
  const localFeature =
    await import("../../../dist/infrastructure/config/local-feature.js");
  const ports = {
    async ask({ role, taskId }) {
      trace(role + ":" + taskId);
      if (interrupt === "planner" && role === "planner") stop(interrupt);
      switch (role) {
        case "analyst":
          return { summary: "Counter and executable Java test mains" };
        case "planner":
          return plan;
        case "planReviewer":
        case "codeReviewer":
          return { findings: [], risks: [] };
        case "implementer": {
          const increment = increments.find(({ id }) => id === taskId);
          if (!increment) throw Error("Unexpected assignment " + taskId);
          return { summary: increment.summary, edits: increment.edits };
        }
        default:
          throw Error("Unexpected role " + role);
      }
    },
    async approve() {
      trace("approve");
      return accepted;
    },
    notice(message) {
      if (interrupt === "linked" && /^task-.* · linked · v/m.test(message))
        stop(interrupt);
    },
  };
  const outcome = id
    ? await localFeature.resumeFeature(input.home, id, ports, authorized)
    : await localFeature.runFeature(input, ports);
  process.stdout.write(JSON.stringify(outcome));
} else {
  // The actual CLI uses its own isolated home. Observe process effects without
  // supplying any roles, authorizations or answers to that entry point.
  observeChildren();
}
