import { createInterface } from "node:readline/promises";
import type { ProjectTask } from "../../domain/project-task.js";
import { CliError, required, type Request } from "./cli.js";

const actions = {
  init: [0],
  doctor: [0, "config"],
  preview: [1, "config", "recipe"],
  list: [0],
  plan: [1, "config", "live"],
  run: [1, "config", "live", "trust-project"],
  revise: [2, "ref", "live", "config"],
  approve: [1, "ref", "delegated"],
  execute: [1, "live", "trust-project"],
  resume: [1, "live", "trust-project"],
  status: [1],
  report: [1],
  accept: [1, "ref"],
} as const;
type TaskAction = keyof typeof actions;
export function decodeTask(request: Request) {
  const [verb, arg = "", detail = ""] = request.args;
  if (!verb || !Object.hasOwn(actions, verb))
    throw new CliError("usage", "Choose a task action from --help.", 2);
  const action = verb as TaskAction;
  const [count, ...options] = actions[action];
  const allowed = new Set<string>(["home", "json", ...options]);
  const { flags } = request;
  if (
    request.args.length !==
      (action === "preview" && flags.recipe ? 1 : count + 1) ||
    (action === "preview" && !flags.recipe && !arg.trim()) ||
    Object.keys(flags).some((f) => !allowed.has(f))
  )
    throw new CliError("usage", "Unexpected task arguments. See --help.", 2);
  if (allowed.has("live") && !flags.live)
    throw new CliError(
      "unauthorized",
      "Supply --live to authorize ChatGPT sessions. Credits may apply.",
    );
  if ((action === "execute" || action === "run") && !flags["trust-project"])
    throw new CliError(
      "unauthorized",
      "Supply --trust-project only for trusted projects. Checks run in isolated environments.",
    );
  if (
    action === "run" &&
    (flags.json || !process.stdin.isTTY || !process.stdout.isTTY)
  )
    throw new CliError(
      "usage",
      "Use task plan for scripted or non-interactive planning.",
      2,
    );
  const creating = action === "plan" || action === "run";
  const preview = action === "preview";
  const id = creating || preview ? "" : arg;
  if (!creating && !preview && count > 0 && !/^[a-f0-9]{12}$/.test(id))
    throw new CliError("usage", "Supply the exact task ID.", 2);
  return {
    action,
    id,
    text: creating || preview ? arg : detail,
    ref: allowed.has("ref") ? required(request, "ref") : "",
    config:
      flags.config === undefined ? undefined : required(request, "config"),
    trusted: flags["trust-project"] === true,
    actor: flags.delegated ? ("delegated" as const) : ("operator" as const),
  };
}

export function projectProgress(t: ProjectTask) {
  const step = t.plan?.steps[t.cursor]?.id;
  process.stderr.write(
    `Task ${t.id} · ${t.pending ?? t.phase}${step ? " · " + step : ""} · ${t.calls.length}/${t.project.maxCalls} calls completed\n`,
  );
}

export function nextCommand(t: ProjectTask, home?: string) {
  if (t.pending) return "Inspect the unresolved effect. No automatic replay.";
  const prefix = home
    ? "ai-runner --home '" + home.replaceAll("'", "'\\''") + "' task "
    : "ai-runner task ";
  if (t.phase === "ready")
    return prefix + "accept " + t.id + " --ref " + t.head;
  if (t.phase === "accepted") return null;
  if (
    t.phase === "reviewed" &&
    t.project.environment &&
    t.project.checks.length
  )
    return prefix + "approve " + t.id + " --ref " + t.ref;
  if (t.phase === "blocked" && t.tree !== null)
    return "Inspect the unresolved review evidence. Execution cannot restart planning.";
  if (["questions", "reviewed", "blocked"].includes(t.phase))
    return (
      prefix +
      "revise " +
      t.id +
      ' "Your clarification" --ref ' +
      t.ref +
      " --live" +
      (t.project.recipePath && t.project.recipePath !== ".ai-runner.json"
        ? " --config '" + t.project.recipePath.replaceAll("'", "'\\''") + "'"
        : "")
    );
  if (t.phase === "approved")
    return prefix + "execute " + t.id + " --live --trust-project";
  return (
    prefix +
    "resume " +
    t.id +
    " --live" +
    (t.approval ? " --trust-project" : "")
  );
}

export function planApproval(ref: string) {
  const code = ref.slice(0, 12);
  return { code, matches: (value: string) => value === code };
}

export async function planPrompt(t: ProjectTask) {
  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    process.stdout.write(
      JSON.stringify(
        {
          task: t.id,
          base: t.base,
          launcher: t.launcher,
          request: t.request,
          instructions: t.instructions,
          plan: t.plan,
          review: t.review,
          project: t.project,
          team: t.team,
        },
        null,
        2,
      ) + "\n",
    );
    if (t.phase === "questions")
      return (
        await terminal.question("Clarification (Enter saves and exits): ")
      ).trim();
    const approval = planApproval(t.ref);
    process.stdout.write(
      `Plan reference: ${t.ref}\nApproval code: ${approval.code}\n`,
    );
    const value = await terminal.question(
      "Run the shown checks in isolated environments? Type the approval code to approve, or Enter to save and exit: ",
    );
    return approval.matches(value) ? "approve" : "";
  } finally {
    terminal.close();
  }
}

type ProjectSummary = Readonly<{
  branch: string;
  worktree: string;
  next: string | null;
  elapsedMs: number;
  totals: {
    inputTokens: number | null;
    outputTokens: number | null;
    totalUsd: string | null;
  };
  verification: readonly {
    argv: readonly string[];
    passed: boolean;
    durationMs: number;
  }[];
  codeReviews: readonly unknown[];
}>;
export function taskText(t: ProjectTask, summary: ProjectSummary) {
  const { totals, elapsedMs, next } = summary;
  const rows = [
    `Task ${t.id} · ${t.phase} · revision ${t.revision}`,
    `${t.repo} at ${t.base} (committed files only)`,
    t.request,
    ...t.instructions,
  ];
  if (t.pending) rows.push("Pending effect: " + t.pending);
  if (t.stop) rows.push("Stopped: " + t.stop);
  if (t.plan) {
    rows.push(
      "",
      t.plan.summary,
      ...t.plan.questions.map((q) => "? " + q),
      ...t.plan.criteria.map((c) => "- " + c),
    );
    for (const step of t.plan.steps)
      rows.push(
        "",
        step.id +
          " · " +
          step.title +
          (step.dependsOn.length ? " after " + step.dependsOn.join(", ") : ""),
        step.approach,
        "Tests: " + step.tests,
        "Files: " + step.files.join(", "),
        ...(step.scope ?? []).map(
          (group) =>
            "Subjects for " +
            group.files.join(", ") +
            ": " +
            group.subjects.join(", "),
        ),
      );
  }
  if (t.review)
    rows.push(
      "",
      "Plan review: " + t.review.summary,
      ...t.review.blocking.map((s) => "Blocking: " + s),
      ...(t.review.missingEvidence ?? []).map((s) => "Missing evidence: " + s),
      ...(t.review.questions ?? []).map((s) => "? " + s),
      ...(t.review.advice ?? []).map((s) => "Advice: " + s),
      ...t.review.risks.map((s) => "Risk: " + s),
    );
  if (t.phase === "reviewed") {
    rows.push(
      "",
      "Isolated setup and checks",
      ...t.project.setup.concat(t.project.checks).map((c) => JSON.stringify(c)),
    );
    if (!t.project.environment || !t.project.checks.length)
      rows.push(
        "Pin checks, a local image and independent suite assertions, then request revision before approval.",
      );
    rows.push(
      "Settings: " + JSON.stringify(t.project),
      "Team: " + JSON.stringify(t.team),
    );
  }
  if (t.approval)
    rows.push(
      "",
      "Approval: " + t.approval,
      `${t.cursor}/${t.plan!.steps.length} steps committed`,
      summary.branch,
      summary.worktree,
      t.head,
    );
  for (const check of summary.verification)
    rows.push(
      `${check.passed ? "PASS" : "FAIL"} · ${check.durationMs} ms · ${JSON.stringify(check.argv)}`,
    );
  for (const review of summary.codeReviews)
    rows.push("Code review: " + JSON.stringify(review));
  rows.push(
    "",
    `${t.calls.length}/${t.project.maxCalls} calls · ${Math.round(elapsedMs / 1000)} s · ${totals.inputTokens ?? "unknown"} input / ${totals.outputTokens ?? "unknown"} output tokens · API equivalent USD ${totals.totalUsd ?? "unknown"}`,
  );
  if (next) rows.push("", next);
  return (
    rows.map((line) => line.replace(/[\p{Cc}\p{Cf}]/gu, " ")).join("\n") + "\n"
  );
}
