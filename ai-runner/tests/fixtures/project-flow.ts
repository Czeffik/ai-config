import { previewInputs } from "./project-guidance.js";
import { taskInstructions } from "../../src/domain/project-instructions.js";
import type { TaskPorts } from "../../src/domain/project-flow.js";
import type { ProjectTask } from "../../src/domain/project-task.js";
export function taskHarness(
  answers: unknown[],
  checks: boolean[] = [],
  duplicate = false,
) {
  const roles: string[] = [],
    effects: string[] = [],
    states: ProjectTask[] = [];
  let now = 1,
    tree = "base",
    active = 0,
    peak = 0;
  const ports: TaskPorts = {
    now: () => now++,
    digest: () => "ref",
    guidance: () => ({ kind: "verified", digest: "instructions" }),
    save: (task) => {
      states.push(task);
    },
    ask: async (_task, request) => {
      roles.push(request.role);
      const sessionId = duplicate ? "same" : String(roles.length);
      const answer = answers.shift();
      active++;
      peak = Math.max(active, peak);
      await Promise.resolve();
      active--;
      return { sessionId, answer, usage: null };
    },
    branch: () => {
      effects.push("branch");
    },
    inspect: (t) => ({
      tree,
      paths: t.plan!.steps[t.cursor]?.files ?? [],
      diff: tree === "base" ? "" : "diff",
    }),
    edit: (_t, step) => {
      effects.push("edit");
      tree += "x";
      return { tree, diff: "diff", paths: step.files };
    },
    check: (_t, argv) => {
      effects.push("check");
      return {
        passed: checks.shift() ?? true,
        argv,
        output: "observed",
        durationMs: 1,
      };
    },
    commitGuidance: (t) => {
      const { command } = previewInputs();
      const result = taskInstructions(
        {
          ...command,
          phase: "committing",
          scope: t.plan!.steps[t.cursor]!.scope,
        },
        "",
      );
      if (result.kind !== "prepared") throw Error(result.reason);
      return result.evidence;
    },
    commit: () => {
      effects.push("commit");
      return "verified";
    },
  };
  return { ports, roles, effects, states, peak: () => peak };
}
