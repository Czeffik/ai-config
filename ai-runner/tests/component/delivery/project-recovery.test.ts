import { it, expect } from "vitest";
import { join } from "node:path";
import { existsSync, writeFileSync, readFileSync, unlinkSync } from "node:fs";
import { projectCli } from "../../fixtures/project-cli.js";
import { projectLauncher } from "../../fixtures/project-launcher.js";
import { review } from "../../fixtures/project-task.js";

it.each(["implementer", "staging", "checking", "committing"])(
  "preserves the private journal when the runner dies during %s",
  { timeout: 90000 },
  (effect) => {
    // given: the task process exits after the physical effect and before settlement
    using owned = interruptedProject(effect);
    const { f, plan } = owned;
    // when: a new process reads and tries to resume the same generation
    const report = f.ok("report", plan.id);
    const retry = f.cli("resume", plan.id, "--live", "--trust-project");
    // then: nothing restarts or advances twice, even if the ref already moved
    expect(report.pending).toBe(effect);
    expect(report.history.at(-1)).toMatchObject({
      event: "reserved",
      evidence: { resource: expect.stringMatching(/^[0-9a-f]{64}$/) },
    });
    expect(retry.status).not.toBe(0);
    if (effect === "committing") {
      // when: the operator tries to accept the commit made before interruption
      const head = f.git("rev-parse", report.branch);
      const accept = f.cli("accept", plan.id, "--ref", head);
      // then: the open reservation prevents acceptance of that physical commit
      expect(accept.status).not.toBe(0);
      expect(accept.error).toContain("Unsettled task effect");
    }
    expect(f.ok("status", plan.id).generation).toBe(report.generation);
    expect(f.git("rev-list", "--count", plan.base + ".." + report.branch)).toBe(
      effect === "committing" ? "1" : "0",
    );
    expect(existsSync(join(f.home, "call-" + report.reservedCalls))).toBe(
      false,
    );
  },
);

function interruptedProject(effect: string) {
  const f = projectCli();
  try {
    f.configure();
    const plan = f.ok("plan", "Change old to new", "--live");
    f.ok("approve", plan.id, "--ref", plan.ref);
    writeFileSync(join(f.home, "interrupt"), effect);
    expect(f.cli("execute", plan.id, "--live", "--trust-project").status).toBe(
      77,
    );
    return { f, plan, [Symbol.dispose]: f.dispose };
  } catch (error) {
    f.dispose();
    throw error;
  }
}

it(
  "plans without Docker and resumes before the first paid draft after repair",
  { timeout: 90000 },
  ({ onTestFinished }) => {
    // given: no setup commands and no local Docker connection even during planning
    const f = projectCli();
    onTestFinished(f.dispose);
    const failure = join(f.home, "docker-failure");
    writeFileSync(failure, "unavailable");
    f.configure({ ...f.recipe, testDraft: true });
    f.script([
      f.plan,
      review,
      { draft: "Check the changed input." },
      {
        summary: "Change input",
        guidanceIssue: null,
        writes: {
          "src/input.ts": "new",
          "src/input.test.cjs": "process.stdout.write('ok')",
        },
      },
      review,
    ]);
    const plan = f.ok("plan", "Change input", "--live");
    f.ok("approve", plan.id, "--ref", plan.ref);
    // when: the owner authorizes execution
    const failed = f.cli("execute", plan.id, "--live", "--trust-project");
    // then: the reviewed plan remains approved with no draft, writer or check
    expect(failed.status).toBe(1);
    expect(failed.data).toMatchObject({
      phase: "test-draft",
      approval: "operator",
      ref: plan.ref,
      pending: null,
      stop: expect.stringMatching(/Docker CLI/),
      callCount: 2,
      reservedCalls: 2,
      verification: [],
      next: `ai-runner task resume ${plan.id} --live --trust-project`,
    });
    expect(existsSync(join(f.home, "call-2"))).toBe(false);
    // when: Docker is restored and a fresh process resumes the same task
    unlinkSync(failure);
    const resumed = f.ok("resume", plan.id, "--live", "--trust-project");
    // then: the first new call drafts the tests and the writer runs once
    expect(resumed).toMatchObject({
      phase: "ready",
      ref: plan.ref,
      verification: [{ passed: true }],
    });
    expect(
      f.ok("report", plan.id).calls.map((c: { role: string }) => c.role),
    ).toEqual([
      "planner",
      "planReviewer",
      "testDrafter",
      "implementer",
      "finalReviewer",
    ]);
  },
);

it(
  "resumes at the second check on the same candidate after a confirmed launch refusal",
  { timeout: 90000 },
  ({ onTestFinished }) => {
    // given: readiness succeeds and only the second approved check cannot start
    const f = projectCli();
    onTestFinished(f.dispose);
    const failure = join(f.home, "docker-failure");
    writeFileSync(failure, "before-second");
    const suite = f.recipe.environment.suites[0]!;
    f.configure({
      checks: [
        ...f.recipe.checks,
        ["/usr/local/bin/node", "-e", "process.stdout.write('ok')"],
      ],
      environment: {
        ...f.recipe.environment,
        suites: [suite, { ...suite, id: "second" }],
      },
    });
    f.script([
      f.plan,
      review,
      {
        summary: "Change input",
        guidanceIssue: null,
        writes: {
          "src/input.ts": "new",
          "src/input.test.cjs": "process.stdout.write('ok')",
        },
      },
      review,
    ]);
    const plan = f.ok("plan", "Change input", "--live");
    f.ok("approve", plan.id, "--ref", plan.ref);

    // when: the first check passes but the daemon refuses the next launch before create
    const failed = f.cli("execute", plan.id, "--live", "--trust-project");
    // then: only the completed check counts and the reservation has a matching refusal
    expect(failed.status).toBe(1);
    const stopped = f.ok("report", plan.id);
    expect(stopped).toMatchObject({
      phase: "checking",
      pending: null,
      stop: expect.stringMatching(/daemon/),
      verification: [{ attempt: 1, passed: true, verifiedSuites: ["test"] }],
      callCount: 3,
      commandMs: 1,
    });
    const { tree } = stopped.verification[0];
    const { gate, resource } = stopped.history.at(-2).evidence;
    expect(gate).toMatchObject({ tree, attempt: 1, index: 1 });
    expect(stopped.history.at(-1)).toMatchObject({
      event: "notStarted",
      evidence: { pending: "checking", resource, gate, reason: stopped.stop },
    });
    expect(existsSync(join(stopped.worktree, "..", "source-" + resource))).toBe(
      false,
    );

    // when: a new process resumes after local repair
    unlinkSync(failure);
    const ready = f.ok("resume", plan.id, "--live", "--trust-project");
    // then: only the second check and final review remain before committing that tree
    expect(ready).toMatchObject({
      phase: "ready",
      ref: plan.ref,
      callCount: 4,
      reservedCalls: 4,
      verification: [
        stopped.verification[0],
        { tree, attempt: 1, passed: true, verifiedSuites: ["second"] },
      ],
    });
    expect(f.git("rev-parse", ready.head + "^{tree}")).toBe(tree);
  },
);

it(
  "keeps the check pending after a lost container create reply",
  { timeout: 90000 },
  ({ onTestFinished }) => {
    // given: the daemon is ready before dispatch
    const f = projectCli();
    onTestFinished(f.dispose);
    f.configure();
    const failure = join(f.home, "docker-failure");
    writeFileSync(failure, "lost-create");
    const plan = f.ok("plan", "Change input", "--live");
    f.ok("approve", plan.id, "--ref", plan.ref);
    // when: Docker may have accepted the create request
    expect(
      f.cli("execute", plan.id, "--live", "--trust-project").status,
    ).not.toBe(0);
    // then: even a healthy daemon cannot make that check safe to repeat
    const report = f.ok("report", plan.id);
    expect(report).toMatchObject({
      pending: "checking",
      stop: expect.stringMatching(/create is uncertain/),
      verification: [],
    });
    unlinkSync(failure);
    const retry = f.cli("resume", plan.id, "--live", "--trust-project");
    expect(retry.status).not.toBe(0);
    expect(retry.error).toContain("Unsettled task effect");
    expect(f.ok("report", plan.id)).toEqual(report);
  },
);

it(
  "uses the original launcher settings and Git guidance through revision and resume",
  { timeout: 60_000 },
  ({ onTestFinished }) => {
    // given: two fixed Git inputs and an offline client that can interrupt revision
    const f = projectLauncher(onTestFinished);
    const launcherRevision = f.gitLauncher("rev-parse", "HEAD");
    const base = f.git("rev-parse", "HEAD");
    const requested = { model: "gpt-6.2-sol", effort: "high" };
    const originalRule = "A clear request settles goal and scope.";
    const originalGuide = "Preserve the nested contract.";
    const rules = "rules/collaboration.md";
    const models = "config/models.json";
    const guide = "src/AGENTS.md";
    const originalRules = readFileSync(join(f.launcher, rules), "utf8");
    const originalModels = readFileSync(join(f.launcher, models), "utf8");
    f.configure({ timeoutSeconds: 5 });
    f.script([f.plan, review, null, f.plan, review]);

    // when: the first plan discovers the nested scope
    const planned = f.ok("plan", "Change input", "--live");
    // then: review can see the approved base guide and planning grants no approval
    expect(planned).toMatchObject({
      base,
      launcher: { revision: launcherRevision },
      phase: "reviewed",
      approval: null,
    });
    expect(f.prompt(0)).not.toContain(originalGuide);
    expect(f.prompt(1)).toContain(originalGuide);

    // when: a newer launcher commit and an uncommitted edit change both inputs
    function changeLauncher(version: string, effort: "medium" | "low") {
      const settings = JSON.parse(originalModels);
      settings.providers.openai.advanced = version + "-launcher-model";
      settings.defaults.worker.effort = effort;
      settings.defaults.reviewer.effort = effort;
      writeFileSync(join(f.launcher, models), JSON.stringify(settings));
      writeFileSync(
        join(f.launcher, rules),
        originalRules.replace(originalRule, version + " launcher rule."),
      );
    }
    changeLauncher("new", "medium");
    f.gitLauncher("add", models, rules);
    f.gitLauncher("commit", "-qm", "Change launcher settings and rule");
    changeLauncher("dirty", "low");
    writeFileSync(join(f.repo, guide), "New project guide.");
    f.git("add", guide);
    f.git("commit", "-qm", "Change project guide");
    writeFileSync(join(f.repo, guide), "Dirty project guide.");
    expect(f.gitLauncher("rev-parse", "HEAD")).not.toBe(launcherRevision);
    expect(f.git("rev-parse", "HEAD")).not.toBe(base);

    // and: an invalid answer stops the revised plan before its review
    const interrupted = f.cli(
      "revise",
      planned.id,
      "Keep input decoding strict",
      "--ref",
      planned.ref,
      "--live",
    );
    // then: the planning checkpoint is safe to resume
    expect(interrupted.status).toBe(1);
    expect(interrupted.data).toMatchObject({
      phase: "planning",
      pending: null,
      stop: expect.stringContaining("Invalid role output"),
      callCount: 3,
    });
    // when: a fresh process resumes the revised plan
    const resumed = f.ok("resume", planned.id, "--live");
    // then: both pins and the requested model survive all actual submissions
    expect(resumed).toMatchObject({
      base,
      launcher: planned.launcher,
      phase: "reviewed",
      approval: null,
      instructions: ["Keep input decoding strict"],
    });
    expect(resumed.ref).not.toBe(planned.ref);
    expect(resumed.guidanceDigest).toBe(planned.guidanceDigest);
    const report = f.ok("report", planned.id);
    const roles = [
      "planner",
      "planReviewer",
      "planner",
      "planner",
      "planReviewer",
    ];
    expect(report.calls).toHaveLength(roles.length);
    for (const [id, role] of roles.entries()) {
      const { argv, prompt } = f.submission(id);
      expect(argv[argv.indexOf("--model") + 1]).toBe(requested.model);
      expect(argv).toContain('model_reasoning_effort="high"');
      expect(report.calls[id]).toMatchObject({ role, requested });
      expect(prompt).toContain(originalRule);
      if (id > 0) expect(prompt).toContain(originalGuide);
      expect(prompt).not.toMatch(
        /(?:new|dirty) launcher rule|(?:New|Dirty) project guide/,
      );
    }
  },
);
