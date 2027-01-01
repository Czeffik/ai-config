import { guidanceRequests } from "../../src/domain/project-scope.js";
import {
  decideTask,
  type MeasuredText,
} from "../../src/domain/project-task.js";
import { it, expect } from "vitest";
import { driveTask, type TaskPorts } from "../../src/domain/project-flow.js";
import {
  draft,
  edit,
  plannedTask,
  review,
  step,
} from "../fixtures/project-task.js";
import { taskHarness } from "../fixtures/project-flow.js";
import { projectReport } from "../../src/infrastructure/config/project-report.js";

it("returns a question without a review or any worktree effects", async () => {
  // given: an incomplete idea
  const h = taskHarness([
    { ...draft, questions: ["How should invalid input behave?"], steps: [] },
  ]);
  // when: the planner requests a decision
  const out = await driveTask(
    plannedTask({ phase: "planning", plan: null }),
    h.ports,
  );
  // then: it stops at the decision
  expect(out).toMatchObject({ kind: "changed", task: { phase: "questions" } });
  expect(h.roles).toEqual(["planner"]);
  expect(h.effects).toEqual([]);
});

it("details multiple steps separately and re-reviews a corrected plan", async () => {
  // given: the initial independent reviewer finds an omission
  const plan = {
    ...draft,
    steps: [
      step,
      {
        ...step,
        id: "B",
        files: ["second.ts"],
        scope: [{ files: ["second.ts"], subjects: ["code"] }],
      },
    ],
  };
  const detail = {
    guidanceIssue: null,
    approach: "Check the inputs",
    tests: "Include boundary cases",
  };
  const h = taskHarness([
    plan,
    detail,
    detail,
    { ...review, blocking: ["Missing boundary"] },
    plan,
    detail,
    detail,
    review,
  ]);
  // when: the bounded planning process completes
  const out = await driveTask(
    plannedTask({ phase: "planning", plan: null }),
    h.ports,
  );
  // then: no approval is inferred
  expect(out).toMatchObject({
    kind: "changed",
    task: { phase: "reviewed", approval: null, planRound: 1 },
  });
  expect(h.roles).toEqual([
    "planner",
    "detailPlanner",
    "detailPlanner",
    "planReviewer",
    "planner",
    "detailPlanner",
    "detailPlanner",
    "planReviewer",
  ]);
  expect(h.peak()).toBe(2);
  expect(h.effects).toEqual([]);
  expect(h.readiness).toEqual([]);
});

it("keeps optional plan advice visible without spending a revision", async () => {
  // given: one independently verifiable increment and a preference for two
  const advice = ["Consider splitting the change into two steps."];
  const h = taskHarness([{ ...review, advice, risks: ["One larger diff."] }]);
  // when: the independent review returns only advice and a residual risk
  const out = await driveTask(plannedTask({ phase: "plan-review" }), h.ports);
  // then: it needs approval but no further planner or reviewer
  expect(out).toMatchObject({
    kind: "changed",
    task: {
      phase: "reviewed",
      review: { advice },
      feedback: [],
      approval: null,
    },
  });
  expect(h.roles).toEqual(["planReviewer"]);
  expect(h.effects).toEqual([]);
});

it("requests missing plan evidence from the planner before fresh review", async () => {
  // given: the review needs proof that a test double is feasible
  const proof = "How can the final service be controlled?";
  const h = taskHarness([
    { ...review, missingEvidence: [proof, proof] },
    {
      ...draft,
      summary:
        "Make the service extensible and record calls in a test subclass.",
    },
    review,
  ]);
  // when: the planner supplies the evidence within the automatic revision budget
  const out = await driveTask(plannedTask({ phase: "plan-review" }), h.ports);
  // then: the independent reviewer sees the same open question once
  expect(h.roles).toEqual(["planReviewer", "planner", "planReviewer"]);
  const retry = h.states.find(
    (s) => s.phase === "plan-review" && s.planRound === 1,
  )!;
  expect(retry.feedback).toEqual([expect.stringContaining(proof)]);
  expect(out).toMatchObject({
    kind: "changed",
    task: { phase: "reviewed", feedback: [], planRound: 1 },
  });
  expect(h.effects).toEqual([]);
});

it("keeps the previous decision and its disposition when a second review still needs work", async () => {
  // given: an owner clarification and a planner rebuttal resolve the earlier objections
  const question = "Which signature is public?";
  const finding = "A commit subject is missing.";
  const proof = "The title supplies the subject.";
  const disposition =
    "The handler signature is preserved and the title is valid.";
  const remaining = "Verify the CLI command and call count.";
  const h = taskHarness([
    { ...review, blocking: [finding], questions: [question] },
    { ...draft, summary: proof },
    { ...review, summary: disposition, blocking: [remaining] },
    draft,
    review,
  ]);
  const initial = await driveTask(
    plannedTask({ phase: "plan-review" }),
    h.ports,
  );
  if (initial.kind !== "changed") throw Error(initial.reason);
  const clarified = decideTask(initial.task, {
    action: "revise",
    ref: initial.task.ref,
    text: "Keep the handler signature.",
    project: initial.task.project,
    team: initial.task.team,
  });
  if (clarified.kind !== "changed") throw Error(clarified.reason);
  // when: a different finding requires a further plan
  const out = await driveTask(clarified.task, h.ports);
  // then: fresh review has the prior evidence and the current work
  const retry = h.states.find(
    (s) => s.phase === "plan-review" && s.planRound === 1,
  )!;
  expect(retry.feedback).toEqual([remaining]);
  expect(retry.planDiscussion).toEqual([
    finding,
    expect.stringContaining(question),
    expect.stringContaining(proof),
    expect.stringContaining(disposition),
  ]);
  expect(out).toMatchObject({
    kind: "changed",
    task: { phase: "reviewed", planDiscussion: [] },
  });
});

it("stops on missing plan evidence when no automatic revision remains", async () => {
  // given: a verification gap with no confirmed defect
  const missingEvidence = ["Show that a missing suite fails verification."];
  const h = taskHarness([{ ...review, missingEvidence }]);
  const task = plannedTask({ phase: "plan-review" });
  // when: the last review requests evidence
  const out = await driveTask(
    { ...task, planRound: task.project.planRevisions },
    h.ports,
  );
  // then: approval remains unavailable and the operator can supply the missing evidence
  expect(out).toMatchObject({
    kind: "changed",
    task: {
      phase: "blocked",
      stop: expect.stringMatching(/evidence/),
      review: { missingEvidence },
    },
  });
  expect(h.roles).toEqual(["planReviewer"]);
});

it.each(["questions", "missingEvidence", "blocking"])(
  "refuses approval and execution while a review has unresolved %s",
  async (field) => {
    // given: a checkpoint whose phase claims a pass despite an open finding
    const task = plannedTask({
      review: { ...review, [field]: ["Unresolved"] },
    });
    const h = taskHarness([]);
    // when: the owner approves or resumes a previously approved checkpoint
    const approve = decideTask(task, {
      action: "approve",
      ref: task.ref,
      actor: "operator",
    });
    const resume = await driveTask(
      { ...task, phase: "approved", approval: "operator" },
      h.ports,
    );
    // then: neither gate permits the first effect
    expect(approve.kind).toBe("rejected");
    expect(resume.kind).toBe("rejected");
    expect(h.effects).toEqual([]);
    expect(h.roles).toEqual([]);
  },
);

it.each([14, 15])(
  "keeps both checks and fresh review inside an execution cap of %i calls",
  async (limit) => {
    // given: seven planning starts, two increments and a required correction on each
    const second = {
      ...step,
      id: "B",
      files: ["second.ts"],
      scope: [{ files: ["second.ts"], subjects: ["code" as const] }],
    };
    const plan = { ...draft, steps: [step, second] };
    const detail = {
      guidanceIssue: null,
      approach: step.approach,
      tests: step.tests,
    };
    const finding = { ...review, blocking: ["Cover the omitted boundary."] };
    const h = taskHarness([
      plan,
      detail,
      detail,
      finding,
      { ...plan, steps: [step, { ...second, tests: "Reject empty input." }] },
      { ...detail, tests: "Reject empty input." },
      review,
      edit,
      finding,
      edit,
      review,
      edit,
      finding,
      edit,
      review,
    ]);
    const ports: TaskPorts = {
      ...h.ports,
      async ask(task, assignment, resource) {
        const answer = await h.ports.ask(task, assignment, resource);
        return answer.files
          ? {
              ...answer,
              files: [{ path: assignment.step!.files[0]!, content: "new" }],
            }
          : answer;
      },
    };
    const task = plannedTask({ phase: "planning", plan: null });
    const environment = task.project.environment!;
    const planned = await driveTask(
      {
        ...task,
        project: {
          ...task.project,
          corrections: 2,
          maxCalls: limit,
          checks: [
            ["check", "public"],
            ["check", "submitted"],
          ],
          environment: {
            ...environment,
            suites: [
              environment.suites[0]!,
              { ...environment.suites[0]!, id: "submitted" },
            ],
          },
        },
      },
      ports,
    );
    if (planned.kind !== "changed") throw Error(planned.reason);
    expect(planned.task).toMatchObject({ phase: "reviewed", stop: null });
    expect(h.roles).toHaveLength(7);
    if (limit === 14) {
      const plannedReport = projectReport(planned.task, "/task", false);
      expect(plannedReport.data.approvalBudget).toEqual({
        used: 7,
        limit: 14,
        mandatory: 4,
        spare: 3,
        correctionReviewPairs: 1,
      });
      expect
        .soft(plannedReport.text)
        .toContain(
          "Approval budget · 7/14 calls used · 4 mandatory execution calls · 3 spare calls · 1 full correction and review pair",
        );
    }
    const approved = decideTask(planned.task, {
      action: "approve",
      actor: "delegated",
      ref: planned.task.ref,
    });
    if (approved.kind !== "changed") throw Error(approved.reason);
    // when: both increments reach independent code review
    const out = await driveTask(approved.task, ports);
    if (out.kind !== "changed") throw Error(out.reason);
    expect(h.roles.slice(7, 13)).toEqual([
      "implementer",
      "codeReviewer",
      "corrector",
      "codeReviewer",
      "implementer",
      "finalReviewer",
    ]);
    const stopped = limit === 14;
    expect(out.task).toMatchObject({
      cursor: stopped ? 1 : 2,
      phase: stopped ? "correcting" : "ready",
    });
    expect(h.roles).toHaveLength(stopped ? 13 : 15);
    expect(h.effects.slice(-4)).toEqual(
      stopped
        ? ["commit", "edit", "check", "check"]
        : ["edit", "check", "check", "commit"],
    );
    expect(h.effects.filter((effect) => effect === "commit")).toHaveLength(
      stopped ? 1 : 2,
    );
    expect(h.effects.filter((effect) => effect === "check")).toHaveLength(
      stopped ? 6 : 8,
    );
    const reviews = h.states.filter((t) => t.pending === "finalReviewer");
    if (!stopped) {
      expect(h.roles.slice(13)).toEqual(["corrector", "finalReviewer"]);
      expect(reviews[0]!.tree).not.toBe(reviews[1]!.tree);
      expect(reviews[1]!.checks.map((check) => check.request.tree)).toEqual([
        reviews[1]!.tree,
        reviews[1]!.tree,
      ]);
      expect(
        out.task.history.filter((row) => row.event === "committing").at(-1)
          ?.evidence,
      ).toMatchObject({ tree: reviews[1]!.tree, reviewSession: "15" });
    } else {
      const effects = [...h.effects];
      const resumed = await driveTask(out.task, ports);
      expect(resumed).toMatchObject({
        kind: "changed",
        task: { tree: out.task.tree, stop: out.task.stop },
      });
      expect(h.roles).toHaveLength(13);
      expect(h.effects).toEqual(effects);
      const report = projectReport(out.task, "/task", false);
      expect(report.data.executionBudgetStop).toMatchObject({
        kind: "execution-call-budget",
        phase: "correcting",
        step: "B",
        limit: 14,
        used: 13,
        minimumRemaining: 2,
        shortfall: 1,
      });
      expect(report.data.next).not.toContain("resume");
      expect
        .soft(report.text)
        .toContain(
          "Step B · correcting · 13/14 calls used · 2 mandatory calls remaining · shortfall 1",
        );
      const { history } = out.task;
      const stop = history.at(-1)!;
      for (const evidence of [
        out.task.stop,
        { ...(stop.evidence as object), step: "A" },
      ]) {
        const unverified = projectReport(
          {
            ...out.task,
            history: [...history.slice(0, -1), { ...stop, evidence }],
          },
          "/task",
          false,
        );
        expect(unverified.data.executionBudgetStop).toBeNull();
        expect(unverified.text).toContain(
          "Execution call budget details could not be verified.",
        );
      }
    }
  },
);

it("checks each correction and reviews the latest candidate before committing", async () => {
  // given: a test fails and a reviewer then requests another fix
  const h = taskHarness(
    [edit, edit, { ...review, blocking: ["Omission"] }, edit, review],
    [false, true, true],
  );
  // when: the operator executes
  const out = await driveTask(
    plannedTask({ phase: "approved", approval: "delegated" }),
    h.ports,
  );
  // then: the full loop reaches inspection only after fresh evidence
  expect(out).toMatchObject({
    kind: "changed",
    task: { phase: "ready", head: "verified" },
  });
  expect(h.roles).toEqual([
    "implementer",
    "corrector",
    "finalReviewer",
    "corrector",
    "finalReviewer",
  ]);
  expect(h.effects).toEqual([
    "branch",
    "edit",
    "check",
    "edit",
    "check",
    "edit",
    "check",
    "commit",
  ]);
});

it("freezes exact deletions and empty files through correction and review", async () => {
  // given: both move paths are approved and the first check needs a correction
  const files = ["input.ts", "replacement.ts"];
  const task = plannedTask({
    phase: "approved",
    approval: "operator",
    plan: {
      ...draft,
      steps: [{ ...step, files, scope: [{ files, subjects: ["code"] }] }],
    },
  });
  const h = taskHarness([edit, edit, review], [false, true]);
  const moving: readonly MeasuredText[] = [
    { path: "input.ts", content: null },
    { path: "replacement.ts", content: "" },
  ];
  const restoring: readonly MeasuredText[] = [
    { path: "input.ts", content: "" },
    { path: "replacement.ts", content: null },
  ];
  const staged: (readonly MeasuredText[])[] = [];
  const digestInputs: string[] = [];

  // when: both turns report measured changes against their current copy
  const out = await driveTask(task, {
    ...h.ports,
    digest(value) {
      digestInputs.push(value);
      return h.ports.digest(value);
    },
    async ask(...args) {
      const turn = await h.ports.ask(...args);
      if (args[1].role === "implementer") return { ...turn, files: moving };
      if (args[1].role === "corrector") return { ...turn, files: restoring };
      return turn;
    },
    edit(t, approved, measured) {
      expect(h.states.at(-1)).toMatchObject({
        pending: "staging",
        frozen: { files: measured },
      });
      expect(approved.files).toEqual(files);
      staged.push(measured);
      return h.ports.edit(t, approved, measured);
    },
  });

  // then: staging and verification distinguish absence from zero bytes
  expect(staged).toEqual([moving, restoring]);
  expect(digestInputs).toContain(JSON.stringify(["ref", moving]));
  expect(digestInputs).toContain(JSON.stringify(["ref", restoring]));
  expect(out).toMatchObject({ kind: "changed", task: { phase: "ready" } });
  expect(h.roles).toEqual(["implementer", "corrector", "finalReviewer"]);
  expect(h.effects).toEqual([
    "branch",
    "edit",
    "check",
    "edit",
    "check",
    "commit",
  ]);
});

it("keeps an interrupted deletion reserved and refuses replay", async () => {
  // given: the writer removes one approved tracked file
  const task = plannedTask({ phase: "approved", approval: "operator" });
  const h = taskHarness([edit]);
  const files: readonly MeasuredText[] = [{ path: "input.ts", content: null }];
  let attempts = 0;
  const ports: typeof h.ports = {
    ...h.ports,
    async ask(...args) {
      return { ...(await h.ports.ask(...args)), files };
    },
    edit(_task, _step, measured) {
      attempts++;
      expect(measured).toEqual(files);
      throw Error("interrupted after unlink");
    },
  };

  // when: staging may have unlinked the file before interruption
  await expect(driveTask(task, ports)).rejects.toThrow(
    "interrupted after unlink",
  );

  // then: a restart preserves the exact removal and never stages, checks or commits
  const pending = h.states.at(-1)!;
  expect(pending).toMatchObject({ pending: "staging", frozen: { files } });
  await expect(driveTask(pending, ports)).resolves.toMatchObject({
    kind: "rejected",
  });
  expect(attempts).toBe(1);
  expect(h.effects).toEqual(["branch"]);
});

it("refuses a second use of a reviewer thread and preserves missing evidence", async () => {
  // given: the reviewer claims the implementation session
  const h = taskHarness([edit, review], [], true);
  // when: executing an approved task
  const out = await driveTask(
    plannedTask({ phase: "approved", approval: "operator" }),
    h.ports,
  );
  // then: no commit follows
  expect(out).toMatchObject({
    kind: "changed",
    task: { phase: "code-review", stop: expect.any(String) },
  });
  expect(h.effects).not.toContain("commit");
});
it("never repeats unresolved effects", async () => {
  // given: a journal opened after a crash
  const h = taskHarness([]);
  // when: a caller requests execution
  const out = await driveTask(
    plannedTask({ phase: "checking", pending: "check" }),
    h.ports,
  );
  // then: the reservation blocks all actions
  expect(out.kind).toBe("rejected");
  expect(h.readiness).toEqual([]);
  expect(h.effects).toEqual([]);
  expect(h.roles).toEqual([]);
});

it.each([
  {
    usage: {
      inputTokens: 90,
      cachedInputTokens: 80,
      outputTokens: 10,
      reasoningOutputTokens: 5,
    },
    reason: "token limit",
  },
  { usage: null, reason: "missing usage" },
])(
  "stops before approval or another paid launch at $reason",
  async ({ usage, reason }) => {
    // given: a prior call has consumed exactly the allowed total or lacks measurements
    const h = taskHarness([review]);
    const task = plannedTask();
    const prior = {
      role: "planner" as const,
      step: null,
      requested: task.team.planner,
      sessionId: "prior",
      usage,
      started: 1,
      durationMs: 3,
      error: null,
    };
    const saved = {
      ...task,
      project: { ...task.project, maxTokens: 100 },
      calls: [prior],
    };
    // when: review requires another session
    const out = await driveTask({ ...saved, phase: "plan-review" }, h.ports);
    // then: cached and reasoning tokens are never counted twice and unknown usage cannot open a capped launch
    expect(out).toMatchObject({
      kind: "changed",
      task: { stop: expect.stringContaining(reason) },
    });
    expect(h.roles).toEqual([]);
    expect(h.effects).toEqual([]);
    expect(
      decideTask(saved, {
        action: "approve",
        ref: saved.ref,
        actor: "operator",
      }).kind,
    ).toBe("rejected");
  },
);
it("permits the next launch below the measured limit and lets an in-flight turn finish", async () => {
  // given: input already includes cached tokens
  const h = taskHarness([review]);
  const task = plannedTask();
  const prior = {
    role: "planner" as const,
    step: null,
    requested: task.team.planner,
    sessionId: "prior",
    usage: {
      inputTokens: 90,
      cachedInputTokens: 80,
      outputTokens: 9,
      reasoningOutputTokens: 2,
    },
    started: 1,
    durationMs: 3,
    error: null,
  };
  // when: the independent review begins with one token remaining
  const out = await driveTask(
    {
      ...task,
      project: { ...task.project, maxTokens: 100 },
      calls: [prior],
      phase: "plan-review",
    },
    h.ports,
  );
  // then: it can complete without another call
  expect(out).toMatchObject({ kind: "changed", task: { phase: "reviewed" } });
  expect(h.roles).toEqual(["planReviewer"]);
});

it("resumes a confirmed failed reviewer without repeating the edit or check", async () => {
  // given: the review produced no structured response
  const h = taskHarness([edit, {}, review]);
  const task = plannedTask({ phase: "approved", approval: "operator" });
  const first = await driveTask(task, h.ports);
  expect(first.kind).toBe("changed");
  if (first.kind !== "changed") throw Error();
  expect(first.task).toMatchObject({
    phase: "code-review",
    pending: null,
    stop: expect.any(String),
  });
  // when: a fresh foreground invocation owns the next call
  const resumed = await driveTask(first.task, h.ports);
  // then: it reviews the saved tree again without reapplying the edits
  expect(resumed).toMatchObject({ kind: "changed", task: { phase: "ready" } });
  expect(h.roles).toEqual(["implementer", "finalReviewer", "finalReviewer"]);
  expect(h.effects).toEqual(["branch", "edit", "check", "commit"]);
});

it("retains a reservation and refuses replay when a role exit is uncertain", async () => {
  // given: an interrupted launch
  const h = taskHarness([]);
  const task = plannedTask({ phase: "planning", plan: null });
  // when: the adapter loses the ability to confirm the stop
  await expect(
    driveTask(task, {
      ...h.ports,
      ask: async () => {
        throw Error("uncertain");
      },
    }),
  ).rejects.toThrow("uncertain");
  // then: the last durable state cannot dispatch or publish a result
  const saved = h.states.at(-1)!;
  expect(saved.pending).toBe("planner");
  expect((await driveTask(saved, h.ports)).kind).toBe("rejected");
  expect(h.roles).toEqual([]);
});

it("stops corrections at the configured ceiling and never commits a failing tree", async () => {
  // given: no correction starts remain
  const h = taskHarness([edit], [false]);
  const task = plannedTask({ phase: "approved", approval: "operator" });
  // when: verification fails
  const out = await driveTask(
    { ...task, project: { ...task.project, corrections: 0 } },
    h.ports,
  );
  // then: a failure does not become an approval
  expect(out).toMatchObject({
    kind: "changed",
    task: { phase: "correcting", stop: expect.stringMatching(/limit/) },
  });
  expect(h.effects).toEqual(["branch", "edit", "check"]);
  expect(h.roles).toEqual(["implementer"]);
  expect(h.readiness).toHaveLength(1);
});

it("stops a detail planner's unresolved guidance issue before review", async () => {
  // given: guidance conflicts within a single assignment
  const h = taskHarness([
    {
      approach: "Blocked",
      tests: "Blocked",
      guidanceIssue: "Two equally specific requirements conflict.",
    },
  ]);
  // when: the planner requests resolution
  const out = await driveTask(plannedTask({ phase: "detailing" }), h.ports);
  // then: no dependent role or effect starts
  expect(out).toMatchObject({
    kind: "changed",
    task: {
      phase: "blocked",
      stop: expect.stringMatching(/guidance.*step A/i),
    },
  });
  expect(h.roles).toEqual(["detailPlanner"]);
  expect(h.effects).toEqual([]);
});

it("keeps an unresolved author conflict private and applies no edit", async () => {
  // given: an author identifies a conflict even while including edits
  const guidanceIssue = "Two conflicting obligations in the same scope";
  const h = taskHarness([{ ...edit, guidanceIssue }]);
  // when: the author responds
  const out = await driveTask(
    plannedTask({ phase: "approved", approval: "delegated" }),
    h.ports,
  );
  // then: only the private evidence includes the explanation
  expect(out).toMatchObject({
    kind: "changed",
    task: {
      phase: "implementing",
      stop: "Unresolved guidance. Inspect the private report before continuing.",
    },
  });
  expect(h.states.at(-1)?.history.at(-1)?.evidence).toMatchObject([
    { guidanceIssue },
  ]);
  expect(h.effects).toEqual(["branch"]);
});

it("stops a draft before dependent calls when any planned role lacks guidance", async () => {
  // given: an unreadable author guide for a proposed step
  const h = taskHarness([draft, review]);
  const ports: typeof h.ports = {
    ...h.ports,
    guidance: (t) =>
      t.phase === "planning"
        ? h.ports.guidance(t)
        : {
            kind: "rejected" as const,
            reason: "Role guidance file-limit at src/AGENTS.md",
          },
  };
  // when: the initial planner discovers scope
  const result = await driveTask(
    plannedTask({ phase: "planning", plan: null, guidanceDigest: null }),
    ports,
  );
  // then: review and approval never start
  expect(result).toMatchObject({
    kind: "changed",
    task: {
      phase: "plan-review",
      stop: expect.stringContaining("file-limit"),
      guidanceDigest: null,
    },
  });
  expect(h.roles).toEqual(["planner"]);
  expect(h.effects).toEqual([]);
});

it("refuses a different delivered instruction set before approved work", async () => {
  // given: the recorded plan was approved under different guidance
  const h = taskHarness([edit, review]);
  const task = plannedTask({
    phase: "approved",
    approval: "delegated",
    guidanceDigest: "old",
  });
  // when: a later invocation cannot reproduce that delivery
  const result = await driveTask(task, h.ports);
  // then: it neither allocates a branch nor calls an author
  expect(result).toMatchObject({
    kind: "rejected",
    reason: expect.stringContaining("guidance"),
  });
  expect(h.effects).toEqual([]);
  expect(h.roles).toEqual([]);
});

it("does not require a disabled corrector or an unused detail planner", () => {
  // given: no corrections allowed and exactly one step
  const task = plannedTask();
  // when: the reachable assignments are pinned
  const requests = guidanceRequests({
    ...task,
    project: { ...task.project, corrections: 0 },
  });
  // then: missing instructions for unreachable phases cannot block the plan
  expect(requests.map((r) => r.phase)).toEqual([
    "planning",
    "plan-review",
    "implementing",
    "code-review",
    "committing",
  ]);
});

it("reserves each direct effect, keeps the writer alone and records no polling call", async () => {
  // given: two mandatory commands and an edit response with a summary
  const task = plannedTask({ phase: "approved", approval: "operator" });
  const env = task.project.environment!;
  const project = {
    ...task.project,
    checks: [["test"], ["build"]],
    environment: {
      ...env,
      suites: [env.suites[0]!, { ...env.suites[0]!, id: "build" }],
    },
  };
  const h = taskHarness([edit, review]);
  // when: both observations pass
  const result = await driveTask({ ...task, project }, h.ports);
  // then: a single worker edits, the runner completes the gates and review sees both
  expect(result).toMatchObject({ kind: "changed", task: { phase: "ready" } });
  expect(h.roles).toEqual(["implementer", "finalReviewer"]);
  expect(h.effects).toEqual(["branch", "edit", "check", "check", "commit"]);
  expect(h.states.filter((t) => t.pending).map((t) => t.pending)).toEqual([
    "approved",
    "implementer",
    "staging",
    "checking",
    "checking",
    "finalReviewer",
    "committing",
  ]);
  expect(h.states.find((t) => t.phase === "staging")?.frozen).toEqual({
    resource: expect.any(String),
    files: [{ path: "input.ts", content: "new" }],
    binding: expect.any(String),
    summary: edit.summary,
  });
  const history = h.states.at(-1)!.history;
  expect(history.find((entry) => entry.event === "staging")?.evidence).toEqual({
    step: step.id,
    attempt: 1,
    tree: "basex",
    summary: edit.summary,
  });
  expect(
    history
      .filter((entry) => entry.event === "checking")
      .map((entry) => entry.evidence),
  ).toMatchObject([
    { argv: ["test"], passed: true },
    { argv: ["build"], passed: true },
  ]);
});

it.each([
  "outside path",
  "missing checks",
  "changed diff",
  "missing review",
  "changed title",
  "changed attempt",
  "changed reviewer",
])("denies runner commit preparation with %s", async (problem) => {
  // given: a legitimate checked and reviewed checkpoint
  const h = taskHarness([edit, review]);
  await driveTask(
    plannedTask({ phase: "approved", approval: "delegated" }),
    h.ports,
  );
  const saved = h.states.find((t) => t.phase === "committing" && !t.pending)!;
  h.effects.length = 0;
  const replay = {
    ...saved,
    ...(problem === "changed title" ? { subject: "Unreviewed title" } : {}),
    ...(problem === "changed attempt" ? { attempt: 9 } : {}),
    ...(problem === "changed reviewer"
      ? { calls: saved.calls.map((c) => ({ ...c, sessionId: "different" })) }
      : {}),
    ...(problem === "missing checks" ? { checks: [] } : {}),
    ...(problem === "missing review" ? { reviewedChange: null } : {}),
  };
  const inspect = () => ({
    tree: saved.tree!,
    diff: problem === "changed diff" ? "different" : "diff",
    paths: problem === "outside path" ? ["another.ts"] : step.files,
  });
  // when: resumption no longer has the exact evidence
  const result = await driveTask(replay, {
    ...h.ports,
    digest: (value) => (value === "different" ? "other" : "ref"),
    inspect,
  });
  // then: no Git or additional client effect is reserved
  expect(result).toMatchObject({
    kind: "changed",
    task: {
      phase: "blocked",
      pending: null,
      stop: expect.stringMatching(/commit|evidence/i),
    },
  });
  expect(h.effects).toEqual([]);
  expect(h.roles).toEqual(["implementer", "finalReviewer"]);
});
it.each(["implementer", "staging", "checking", "committing"])(
  "never replays an interrupted %s",
  async (effect) => {
    // given: the runner loses custody while the effect is reserved
    const task = plannedTask({ phase: "approved", approval: "operator" });
    const h = taskHarness([edit, review]);
    function lost(): never {
      throw Error("interrupted");
    }
    const port = {
      implementer: "ask",
      staging: "edit",
      checking: "check",
      committing: "commit",
    }[effect]!;
    // when: no settlement can be recorded
    await expect(driveTask(task, { ...h.ports, [port]: lost })).rejects.toThrow(
      "interrupted",
    );
    // then: a restart cannot repeat it
    const pending = h.states.at(-1)!;
    expect(pending.pending).toBe(effect);
    expect(pending.history.at(-1)?.evidence).toMatchObject({
      resource: expect.any(String),
      ref: task.ref,
      head: task.head,
    });
    const readinessCalls = h.readiness.length;
    expect((await driveTask(pending, h.ports)).kind).toBe("rejected");
    expect(h.readiness).toHaveLength(readinessCalls);
  },
);

it("protects the reviewer from optional drafts and uses only the approved fallback", async () => {
  // given: only the mandatory two calls remain
  const h = taskHarness([edit, review]);
  const task = plannedTask({ phase: "approved", approval: "operator" });
  // when: both drafts are configured
  const result = await driveTask(
    {
      ...task,
      project: {
        ...task.project,
        maxCalls: 2,
        testDraft: true,
        commitSubject: "draft-or-title",
      },
    },
    h.ports,
  );
  // then: review and the preapproved title survive
  expect(h.roles).toEqual(["implementer", "finalReviewer"]);
  expect(h.readiness).toHaveLength(1);
  expect(result).toMatchObject({ kind: "changed", task: { phase: "ready" } });
});

it("binds a test draft and subject suggestion to the reviewed candidate", async () => {
  // given: the owner selected separate read-only drafters
  const task = plannedTask({ phase: "approved", approval: "operator" });
  const h = taskHarness([
    { draft: "Exercise invalid input" },
    edit,
    { subject: "Reject invalid input", tree: "basex", parent: task.head },
    review,
  ]);
  // when: the draft names the verified parent and candidate
  const result = await driveTask(
    {
      ...task,
      project: { ...task.project, testDraft: true, commitSubject: "draft" },
    },
    h.ports,
  );
  // then: one commit uses the checked subject
  expect(h.roles).toEqual([
    "testDrafter",
    "implementer",
    "subjectDrafter",
    "finalReviewer",
  ]);
  expect(h.readiness).toHaveLength(2);
  expect(result).toMatchObject({ kind: "changed", task: { phase: "ready" } });
  expect(h.states.at(-1)?.history.at(-1)?.evidence).toMatchObject({
    subject: "Reject invalid input",
  });
});

it.each(["title", "draft", "draft-or-title"] as const)(
  "keeps a subject-only objection out of source corrections in %s mode",
  async (commitSubject) => {
    // given: the reviewer accepts the checked files but rejects the wording
    const task = plannedTask({ phase: "approved", approval: "operator" });
    const suggestion = {
      subject: "Unrelated change",
      tree: "basex",
      parent: task.head,
    };
    const objection = {
      ...review,
      subjectIssue: "Subject omits the input change",
    };
    const h = taskHarness([
      edit,
      ...(commitSubject === "title" ? [] : [suggestion]),
      objection,
      review,
    ]);
    // when: no source defect needs a new attempt
    const result = await driveTask(
      { ...task, project: { ...task.project, commitSubject } },
      h.ports,
    );
    // then: only an approved alternative may be reviewed and committed
    expect(h.roles).not.toContain("corrector");
    if (commitSubject === "draft-or-title") {
      expect(h.roles).toEqual([
        "implementer",
        "subjectDrafter",
        "finalReviewer",
        "finalReviewer",
      ]);
      expect(h.effects).toEqual(["branch", "edit", "check", "commit"]);
      expect(h.states.at(-1)?.history.at(-1)?.evidence).toMatchObject({
        subject: step.title,
      });
    } else {
      expect(h.effects).toEqual(["branch", "edit", "check"]);
      expect(result).toMatchObject({
        kind: "changed",
        task: { phase: "blocked", feedback: [objection.subjectIssue] },
      });
    }
  },
);

it.each([3, 4])(
  "requires a fresh passing review of a fallback within %i calls",
  async (maxCalls) => {
    // given: the draft is rejected and the preapproved title could also fail
    const task = plannedTask({ phase: "approved", approval: "operator" });
    const objection = {
      ...review,
      subjectIssue: "Title omits the input change",
    };
    const h = taskHarness([
      edit,
      { subject: "Unrelated change", tree: "basex", parent: task.head },
      objection,
      objection,
    ]);
    // when: there is room for at most one more review
    const result = await driveTask(
      {
        ...task,
        project: { ...task.project, commitSubject: "draft-or-title", maxCalls },
      },
      h.ports,
    );
    // then: neither exhausting the budget nor rejecting both subjects can advance Git
    expect(h.roles).toHaveLength(maxCalls);
    expect(h.roles.at(-1)).toBe("finalReviewer");
    expect(h.effects).toEqual(["branch", "edit", "check"]);
    expect(result).toMatchObject({
      kind: "changed",
      task: {
        phase: maxCalls === 3 ? "code-review" : "blocked",
        stop: expect.any(String),
      },
    });
  },
);

it("reserves token capacity for the writer and reviewer before optional drafts", async () => {
  // given: there is no provable upper bound for optional token consumption
  const task = plannedTask({ phase: "approved", approval: "operator" });
  const h = taskHarness([edit, review]);
  // when: the recipe enables optional drafting under a token limit
  const out = await driveTask(
    { ...task, project: { ...task.project, maxTokens: 100, testDraft: true } },
    {
      ...h.ports,
      ask: async (...args) => ({
        ...(await h.ports.ask(...args)),
        usage: {
          inputTokens: 10,
          cachedInputTokens: 0,
          outputTokens: 1,
          reasoningOutputTokens: null,
        },
      }),
    },
  );
  // then: no optional draft jeopardizes the mandatory calls
  expect(h.roles).toEqual(["implementer", "finalReviewer"]);
  expect(out).toMatchObject({ kind: "changed", task: { phase: "ready" } });
});

it("requires a durable gate observation before reviewing a resumed pass", async () => {
  // given: someone copied a passed check without its independent receipt
  const task = plannedTask({ phase: "approved", approval: "operator" });
  const h = taskHarness([edit, {}, review]);
  const out = await driveTask(task, h.ports);
  if (out.kind !== "changed") throw Error();
  // when: the receipt is absent
  const resumed = await driveTask(
    {
      ...out.task,
      history: out.task.history.filter((row) => row.event !== "checking"),
    },
    h.ports,
  );
  // then: no new model or commit starts
  expect(resumed).toMatchObject({
    kind: "changed",
    task: { stop: expect.stringMatching(/evidence/) },
  });
  expect(h.roles).toEqual(["implementer", "finalReviewer"]);
  expect(h.effects).not.toContain("commit");
});

it("answers a reviewer's evidence question from the receipts without another writer or check", async () => {
  // given: the reviewer asks whether the approved suite actually ran
  const task = plannedTask({ phase: "approved", approval: "operator" });
  const h = taskHarness([
    edit,
    {
      ...review,
      evidenceQuestions: [{ check: 1, fact: "suite", suite: "test" }],
    },
    review,
  ]);
  // when: the independent reviewer receives the bound observation
  const out = await driveTask(task, h.ports);
  // then: the single receipt suffices for a new independent assessment
  expect(out).toMatchObject({ kind: "changed", task: { phase: "ready" } });
  expect(h.roles).toEqual(["implementer", "finalReviewer", "finalReviewer"]);
  expect(h.effects).toEqual(["branch", "edit", "check", "commit"]);
});

it.each(["draft", "draft-or-title"] as const)(
  "validates the parent before using a subject in %s mode",
  async (commitSubject) => {
    // given: a seemingly valid suggestion for a different parent
    const task = plannedTask({ phase: "approved", approval: "operator" });
    const h = taskHarness([
      edit,
      { subject: "Change input", tree: "basex", parent: "stale" },
      review,
    ]);
    // when: the subject is returned
    const result = await driveTask(
      { ...task, project: { ...task.project, commitSubject } },
      h.ports,
    );
    // then: only a previously authorized fallback can land
    if (commitSubject === "draft") {
      expect(result).toMatchObject({
        kind: "changed",
        task: { phase: "subject-draft", stop: expect.any(String) },
      });
      expect(h.effects).not.toContain("commit");
    } else
      expect(h.states.at(-1)?.history.at(-1)?.evidence).toMatchObject({
        subject: step.title,
      });
  },
);

it("keeps a second unanswered evidence request on the corrected attempt inspection-only", async () => {
  // given: the initial test failed and a fresh correction passed
  const question = {
    ...review,
    evidenceQuestions: [{ check: 1, fact: "input", suite: null }],
  };
  const task = plannedTask({ phase: "approved", approval: "operator" });
  const h = taskHarness([edit, edit, question, question], [false, true]);
  // when: the fresh reviewer cannot resolve the question from the records
  const out = await driveTask(task, h.ports);
  if (out.kind !== "changed") throw Error();
  // then: it neither restarts planning nor discards the existing branch
  expect(h.roles).toEqual([
    "implementer",
    "corrector",
    "finalReviewer",
    "finalReviewer",
  ]);
  expect(out.task.phase).toBe("blocked");
  expect(
    decideTask(out.task, {
      action: "revise",
      ref: task.ref,
      text: "Restart",
      project: task.project,
      team: task.team,
    }).kind,
  ).toBe("rejected");
  expect(h.effects).not.toContain("commit");
});

it("pins optional draft deliveries without delegating edits or commits", () => {
  // given: both optional roles can run on a single reviewed step
  const task = plannedTask();
  // when: collecting the plan's reachable instructions
  const requests = guidanceRequests({
    ...task,
    project: {
      ...task.project,
      testDraft: true,
      commitSubject: "draft-or-title",
    },
  });
  // then: each draft is bound independently of its mandatory counterpart
  expect(
    requests.filter((r) => r.draft).map((r) => [r.phase, r.draft]),
  ).toEqual([
    ["implementing", "testDrafter"],
    ["committing", "subjectDrafter"],
  ]);
});

const walletDefect = "Test a failed write to an existing wallet.";
const walletQuestion = "Show that PublicChecks ran.";
const walletOutput =
  "CHECKS 2 2\nSubmissionTests passed\nSubmissionTests passed";
const walletFix = {
  ...edit,
  summary: "Verify a failed update preserves the existing wallet",
};

function walletRun(verdict: unknown, ...further: unknown[]) {
  const task = plannedTask({ phase: "approved", approval: "operator" });
  const h = taskHarness([
    { ...edit, summary: "Implement wallet" },
    { ...review, blocking: [walletDefect] },
    walletFix,
    verdict,
    ...further,
  ]);
  const check = h.ports.check;
  const ports = {
    ...h.ports,
    check: async (...args: Parameters<typeof check>) => ({
      ...(await check(...args)),
      output: walletOutput,
    }),
  };
  return { ...h, task, ports };
}

it("replays the Wallet evidence-only reply to a second blocking review offline", async () => {
  // given: both suites ran but only SubmissionTests appeared in the combined output
  const h = walletRun(
    {
      ...review,
      summary: "Existing wallet finding closed",
      blocking: [walletQuestion],
    },
    { ...edit, summary: "Both checks already passed", edits: [] },
  );
  // when: the scripted writer proposes no change (the original live turn timed out)
  const out = await driveTask(h.task, {
    ...h.ports,
    ask: async (...args) => {
      const turn = await h.ports.ask(...args);
      return h.roles.length === 5 ? { ...turn, files: [] } : turn;
    },
  });
  // then: a blocking verdict dispatches a corrector and a bare assertion cannot authorize Git
  expect(h.roles).toEqual([
    "implementer",
    "finalReviewer",
    "corrector",
    "finalReviewer",
    "corrector",
  ]);
  expect(h.effects).toEqual(["branch", "edit", "check", "edit", "check"]);
  const second = h.states.filter((t) => t.pending === "corrector")[1]!;
  expect(second).toMatchObject({
    correction: 1,
    feedback: [walletQuestion],
    checks: [{ passed: true, request: { tree: "basexx", attempt: 2 } }],
  });
  expect(
    second.history
      .filter((row) => row.event === "checking")
      .map((row) => row.evidence),
  ).toMatchObject([
    { passed: true, output: walletOutput, request: { tree: "basex" } },
    { passed: true, output: walletOutput, request: { tree: "basexx" } },
  ]);
  expect(out).toMatchObject({
    kind: "changed",
    task: {
      phase: "correcting",
      stop: expect.stringMatching(/Invalid role output/),
    },
  });
});

const missingReplay = "Add the refund replay with insufficient balance.";
const incompleteEdit = { ...edit, incomplete: missingReplay };
const completeEdit = { ...edit, incomplete: null };

it("treats a historical writer summary as prose", async () => {
  const h = taskHarness([
    {
      ...edit,
      summary:
        "The edit is incomplete. Missing required work: " + missingReplay,
    },
    review,
  ]);
  const out = await driveTask(
    plannedTask({ phase: "approved", approval: "operator" }),
    h.ports,
  );
  expect(h.roles).toEqual(["implementer", "finalReviewer"]);
  expect(out).toMatchObject({ kind: "changed", task: { phase: "ready" } });
});

it.each([true, false])(
  "checks a measured incomplete edit before correction and checks again before review (last gate passes: %s)",
  async (passes) => {
    // given: an initial edit that omits an assigned case and two approved gates
    const task = plannedTask({ phase: "approved", approval: "operator" });
    const env = task.project.environment!;
    const project = {
      ...task.project,
      checks: [["test"], ["build"]],
      environment: {
        ...env,
        suites: [env.suites[0]!, { ...env.suites[0]!, id: "build" }],
      },
      commitSubject: "draft" as const,
    };
    const h = taskHarness(
      [
        incompleteEdit,
        completeEdit,
        { subject: "Cover replay", tree: "basexx", parent: task.head },
        review,
      ],
      [true, passes, true, true],
    );

    const out = await driveTask({ ...task, project }, h.ports);

    // then: only the corrected, freshly checked candidate gets a subject and review
    expect(h.roles).toEqual([
      "implementer",
      "corrector",
      "subjectDrafter",
      "finalReviewer",
    ]);
    const correction = h.states.find((t) => t.pending === "corrector")!;
    expect(correction.feedback).toContainEqual(
      expect.stringContaining(missingReplay),
    );
    if (!passes)
      expect(correction.feedback).toContainEqual(
        expect.stringContaining('"command":"build"'),
      );
    expect(correction.checks).toMatchObject([
      { passed: true, request: { tree: "basex", attempt: 1, index: 0 } },
      { passed: passes, request: { tree: "basex", attempt: 1, index: 1 } },
    ]);
    expect(
      h.states.find((t) => t.pending === "finalReviewer")?.checks,
    ).toMatchObject([
      { passed: true, request: { tree: "basexx", attempt: 2, index: 0 } },
      { passed: true, request: { tree: "basexx", attempt: 2, index: 1 } },
    ]);
    expect(h.effects).toEqual([
      "branch",
      "edit",
      "check",
      "check",
      "edit",
      "check",
      "check",
      "commit",
    ]);
    expect(out).toMatchObject({ kind: "changed", task: { phase: "ready" } });
  },
);

it.each([
  { limit: { corrections: 0 }, stop: /Correction limit/ },
  { limit: { maxCalls: 2 }, stop: /budget/ },
])(
  "preserves checked incomplete work when $limit prevents correction",
  async ({ limit, stop }) => {
    const task = plannedTask({ phase: "approved", approval: "operator" });
    const h = taskHarness([incompleteEdit]);
    const out = await driveTask(
      { ...task, project: { ...task.project, ...limit } },
      h.ports,
    );
    expect(h.roles).toEqual(["implementer"]);
    expect(h.effects).toEqual(["branch", "edit", "check"]);
    expect(out).toMatchObject({
      kind: "changed",
      task: {
        phase: "correcting",
        stop: expect.stringMatching(stop),
        correction: 0,
        feedback: [expect.stringContaining(missingReplay)],
        tree: "basex",
      },
    });
  },
);

it("retains a writer omission across restart before staging and before a refused check", async () => {
  const task = plannedTask({ phase: "approved", approval: "operator" });
  const h = taskHarness([incompleteEdit, completeEdit, review]);
  await expect(
    driveTask(task, {
      ...h.ports,
      save: (snapshot) => {
        h.ports.save(snapshot);
        if (snapshot.phase === "staging" && !snapshot.pending)
          throw Error("Runner stopped after saving the writer reply.");
      },
    }),
  ).rejects.toThrow("Runner stopped after saving the writer reply.");
  const frozen = h.states.at(-1)!;
  expect(frozen).toMatchObject({
    phase: "staging",
    pending: null,
    frozen: { incomplete: missingReplay },
  });

  const refused = await driveTask(frozen, {
    ...h.ports,
    check: async () => ({ kind: "notStarted", reason: "Checker unavailable." }),
  });
  if (refused.kind !== "changed") throw Error("Check refusal did not settle.");
  expect(refused.task).toMatchObject({
    phase: "checking",
    pending: null,
    tree: "basex",
    checks: [],
  });

  const done = await driveTask(refused.task, h.ports);
  expect(h.roles).toEqual(["implementer", "corrector", "finalReviewer"]);
  expect(h.effects).toEqual([
    "branch",
    "edit",
    "check",
    "edit",
    "check",
    "commit",
  ]);
  expect(h.states.find((t) => t.pending === "corrector")?.feedback).toEqual([
    expect.stringContaining(missingReplay),
  ]);
  expect(done).toMatchObject({ kind: "changed", task: { phase: "ready" } });
});

it.each([
  { response: completeEdit, files: [], stop: /No measured change/ },
  {
    response: { ...completeEdit, support: "+new" },
    files: [],
    stop: /Known assignment work/,
  },
  {
    response: edit,
    files: [{ path: "input.ts", content: "fixed" }],
    stop: /Invalid role output/,
  },
])(
  "requires a measured, explicit completion before review ($stop)",
  async ({ response, files, stop }) => {
    const h = taskHarness([incompleteEdit, response]);
    const out = await driveTask(
      plannedTask({ phase: "approved", approval: "operator" }),
      {
        ...h.ports,
        async ask(...args) {
          const turn = await h.ports.ask(...args);
          return args[1].role === "corrector" ? { ...turn, files } : turn;
        },
      },
    );
    expect(h.roles).toEqual(["implementer", "corrector"]);
    expect(h.effects).toEqual(["branch", "edit", "check"]);
    expect(out).toMatchObject({
      kind: "changed",
      task: {
        phase: "correcting",
        attempt: 1,
        correction: 0,
        stop: expect.stringMatching(stop),
        feedback: [expect.stringContaining(missingReplay)],
      },
    });
  },
);

it("keeps a pending evidence question on the final checked tree after an incomplete correction", async () => {
  const question = { check: 1, fact: "exit", suite: null };
  const h = taskHarness([
    completeEdit,
    {
      ...review,
      blocking: ["Add the required replay case."],
      evidenceQuestions: [question],
    },
    incompleteEdit,
    completeEdit,
    review,
  ]);
  const out = await driveTask(
    plannedTask({ phase: "approved", approval: "operator" }),
    h.ports,
  );
  expect(h.roles).toEqual([
    "implementer",
    "finalReviewer",
    "corrector",
    "corrector",
    "finalReviewer",
  ]);
  const corrector = h.states.filter((t) => t.pending === "corrector").at(-1)!;
  expect(corrector).toMatchObject({
    attempt: 2,
    evidenceRequests: [question],
    feedback: [expect.stringContaining(missingReplay)],
  });
  const reviewer = h.states
    .filter((t) => t.pending === "finalReviewer")
    .at(-1)!;
  expect(reviewer).toMatchObject({
    attempt: 3,
    evidenceRequests: [question],
    feedback: [expect.stringMatching(/basexxx attempt 3.*exit status 0/)],
  });
  expect(out).toMatchObject({ kind: "changed", task: { phase: "ready" } });
});

it("blocks a recovered checkpoint that tries to review an incomplete candidate", async () => {
  const task = plannedTask({ phase: "approved", approval: "operator" });
  const h = taskHarness([incompleteEdit]);
  const stopped = await driveTask(
    { ...task, project: { ...task.project, corrections: 0 } },
    h.ports,
  );
  if (stopped.kind !== "changed") throw Error("Missing correction checkpoint.");
  const out = await driveTask(
    { ...stopped.task, phase: "code-review" },
    h.ports,
  );
  expect(out).toMatchObject({
    kind: "changed",
    task: {
      phase: "blocked",
      stop: expect.stringContaining("completion of the writer's assignment"),
    },
  });
  expect(h.roles).toEqual(["implementer"]);
  expect(h.effects).toEqual(["branch", "edit", "check"]);
});

it("keeps the approved scope binding when the writer reports an omission", async () => {
  const h = taskHarness([incompleteEdit]);
  await expect(
    driveTask(plannedTask({ phase: "approved", approval: "operator" }), {
      ...h.ports,
      async ask(...args) {
        return {
          ...(await h.ports.ask(...args)),
          files: [{ path: "unassigned.ts", content: "outside scope" }],
        };
      },
    }),
  ).rejects.toThrow("Stale or invalid projection.");
  expect(h.effects).toEqual(["branch"]);
});

it("retains the passing prefix and failed gate for the corrector on the same tree", async () => {
  // given: two mandatory suites with a failure in the second
  const task = plannedTask({ phase: "approved", approval: "operator" });
  const env = task.project.environment!;
  const project = {
    ...task.project,
    checks: [["test"], ["build"]],
    environment: {
      ...env,
      suites: [env.suites[0]!, { ...env.suites[0]!, id: "build" }],
    },
  };
  const h = taskHarness([edit, edit, review], [true, false, true, true]);
  // when: the correction passes both gates
  await driveTask({ ...task, project }, h.ports);
  // then: only the new batch is current for the fresh review
  expect(h.states.find((t) => t.pending === "corrector")?.checks).toMatchObject(
    [
      { passed: true, request: { attempt: 1, index: 0 } },
      { passed: false, exit: 1, request: { attempt: 1, index: 1 } },
    ],
  );
  expect(
    h.states.find((t) => t.pending === "finalReviewer")?.checks,
  ).toMatchObject([
    { passed: true, request: { attempt: 2, index: 0 } },
    { passed: true, request: { attempt: 2, index: 1 } },
  ]);
  expect(h.effects).toEqual([
    "branch",
    "edit",
    "check",
    "check",
    "edit",
    "check",
    "check",
    "commit",
  ]);
});

it.each([
  "reordered",
  "old attempt",
  "altered receipt",
  "false passing result",
  "missing verdict",
  "open question",
  "reused session",
])("rejects a resumed commit with %s in the journal", async (problem) => {
  // given: a verified candidate awaiting the commit reservation
  const h = taskHarness([edit, review]);
  await driveTask(
    plannedTask({ phase: "approved", approval: "operator" }),
    h.ports,
  );
  const saved = h.states.find((t) => t.phase === "committing" && !t.pending)!;
  const history = [...saved.history];
  const gate = history.findIndex((row) => row.event === "checking");
  const verdict = history.at(-1)!;
  let checks = saved.checks;
  if (problem === "reordered")
    history.splice(gate, 0, { at: 1, event: "stopped", evidence: null });
  if (problem === "old attempt")
    history[gate - 1] = {
      ...history[gate - 1]!,
      evidence: { ...(history[gate - 1]!.evidence as object), attempt: 0 },
    };
  if (problem === "altered receipt") {
    history[gate] = {
      ...history[gate]!,
      evidence: { ...(history[gate]!.evidence as object), output: "replaced" },
    };
  }
  if (problem === "false passing result") {
    const forged = { ...checks[0]!, observation: null };
    checks = [forged];
    history[gate] = { ...history[gate]!, evidence: forged };
  }
  if (problem === "missing verdict") history.pop();
  if (problem === "open question")
    history[history.length - 1] = {
      ...verdict,
      evidence: [
        {
          ...review,
          evidenceQuestions: [{ check: 1, fact: "result", suite: null }],
        },
      ],
    };
  const calls = saved.calls.map((c) =>
    problem === "reused session"
      ? { ...c, sessionId: saved.calls.at(-1)!.sessionId }
      : c,
  );
  h.effects.length = 0;
  // when: the journal no longer settles the same checks and final verdict
  const out = await driveTask({ ...saved, history, checks, calls }, h.ports);
  // then: a saved digest alone cannot authorize Git
  expect(out).toMatchObject({
    kind: "changed",
    task: {
      stop: expect.stringContaining(
        problem === "altered receipt"
          ? "check 1 receipt"
          : problem === "false passing result"
            ? "check 1 command and probe observations"
            : "independent evidence",
      ),
    },
  });
  expect(h.effects).toEqual([]);
});

const publicChecks = { check: 1, fact: "suite", suite: "PublicChecks" };
const askForProof = {
  ...review,
  summary: "Existing wallet finding closed. " + walletQuestion,
  evidenceQuestions: [publicChecks],
};

it("returns the independently observed Wallet probe for fresh review at the correction limit", async () => {
  // given: an approved probe identifies PublicChecks independently of ambiguous stdout
  const h = walletRun(askForProof, review);
  const env = h.task.project.environment!;
  const task = {
    ...h.task,
    project: {
      ...h.task.project,
      corrections: 1,
      environment: {
        ...env,
        suites: [{ ...env.suites[0]!, id: "PublicChecks" }],
      },
    },
  };
  // when: the runner checks both edits and the reviewer asks for proof
  const out = await driveTask(task, h.ports);
  // then: the same corrected tree and exact recorded proof are reconsidered independently
  expect(h.roles).toEqual([
    "implementer",
    "finalReviewer",
    "corrector",
    "finalReviewer",
    "finalReviewer",
  ]);
  expect(h.effects).toEqual([
    "branch",
    "edit",
    "check",
    "edit",
    "check",
    "commit",
  ]);
  const second = h.states.filter((t) => t.pending === "finalReviewer").at(-1)!;
  expect(second).toMatchObject({
    tree: "basexx",
    attempt: 2,
    correction: 1,
    feedback: [expect.stringMatching(/basexx.*approved probe PublicChecks/)],
  });
  expect(out).toMatchObject({ kind: "changed", task: { phase: "ready" } });
  expect(h.states.at(-1)?.history.at(-1)?.evidence).toMatchObject({
    attempt: 2,
    reviewSession: "5",
    tree: "basexx",
  });
});

it("stops Wallet for the adapter owner if the passed wrapper did not attest PublicChecks", async () => {
  // given: the same stdout but only an unrelated approved probe
  const h = walletRun(askForProof, review);
  // when: the reviewer closes the defect and asks only for suite identity
  const out = await driveTask(h.task, h.ports);
  // then: no unsupported reviewer assertion, extra writer or replay can authorize Git
  if (out.kind !== "changed") throw Error();
  expect(out.task).toMatchObject({
    phase: "blocked",
    correction: 1,
    stop: expect.stringMatching(/Check 1.*basexx.*PublicChecks.*adapter owner/),
  });
  expect((await driveTask(out.task, h.ports)).kind).toBe("rejected");
  expect(h.roles).toHaveLength(4);
  expect(h.effects).toEqual(["branch", "edit", "check", "edit", "check"]);
});

it.each([
  { output: "", reason: "unavailable" },
  { output: "password=private-value", reason: "withheld" },
  { output: "x".repeat(9000), reason: "truncated" },
])(
  "rejects a request for a complete log when it is $reason",
  async ({ output, reason }) => {
    const h = taskHarness([
      edit,
      {
        ...review,
        evidenceQuestions: [{ check: 1, fact: "log", suite: null }],
      },
      review,
    ]);
    const out = await driveTask(
      plannedTask({ phase: "approved", approval: "operator" }),
      {
        ...h.ports,
        check: async (...args) => ({
          ...(await h.ports.check(...args)),
          logStatus: "available",
          output,
        }),
      },
    );
    expect(out).toMatchObject({
      kind: "changed",
      task: { phase: "blocked", stop: expect.stringContaining(reason) },
    });
    expect(h.effects).toEqual(["branch", "edit", "check"]);
  },
);

it("preserves mixed proof requests across a correction before considering a clean verdict", async () => {
  const h = taskHarness([
    edit,
    { ...askForProof, blocking: [walletDefect] },
    walletFix,
    review,
  ]);
  const out = await driveTask(
    plannedTask({ phase: "approved", approval: "delegated" }),
    h.ports,
  );
  expect(h.roles).toEqual([
    "implementer",
    "finalReviewer",
    "corrector",
    "finalReviewer",
  ]);
  expect(h.effects).toEqual(["branch", "edit", "check", "edit", "check"]);
  expect(
    h.states.filter((t) => t.pending === "finalReviewer").at(-1)?.feedback,
  ).toEqual([expect.stringMatching(/basexx.*PublicChecks/)]);
  expect(out).toMatchObject({
    kind: "changed",
    task: { phase: "blocked", stop: expect.stringContaining("PublicChecks") },
  });
});

it("returns a known result, exit and log without spending a code correction", async () => {
  const task = plannedTask({ phase: "approved", approval: "operator" });
  const h = taskHarness([
    edit,
    {
      ...review,
      evidenceQuestions: ["result", "exit", "log"].map((fact) => ({
        check: 1,
        fact,
        suite: null,
      })),
    },
    review,
  ]);
  const out = await driveTask(
    { ...task, project: { ...task.project, corrections: 0 } },
    {
      ...h.ports,
      check: async (...args) => ({
        ...(await h.ports.check(...args)),
        logStatus: "available",
      }),
    },
  );
  expect(
    h.states.filter((t) => t.pending === "finalReviewer").at(-1)?.feedback,
  ).toEqual([
    expect.stringContaining("passed"),
    expect.stringContaining("exit status 0"),
    expect.stringContaining("sanitized log"),
  ]);
  expect(out).toMatchObject({ kind: "changed", task: { phase: "ready" } });
  expect(h.effects).toEqual(["branch", "edit", "check", "commit"]);
});

it("keeps the call ceiling between a recorded answer and fresh review", async () => {
  const task = plannedTask({ phase: "approved", approval: "operator" });
  const h = taskHarness([
    edit,
    { ...review, evidenceQuestions: [{ check: 1, fact: "exit", suite: null }] },
    review,
  ]);
  const out = await driveTask(
    { ...task, project: { ...task.project, maxCalls: 2 } },
    h.ports,
  );
  expect(out).toMatchObject({
    kind: "changed",
    task: { phase: "code-review", stop: expect.stringMatching(/budget/) },
  });
  expect(h.roles).toHaveLength(2);
  expect(h.effects).not.toContain("commit");
});

const disputed = {
  ...review,
  blocking: ["The correction still loses the old value."],
};
const rebuttal = {
  summary: "The update preserves the old value on failure.",
  guidanceIssue: null,
  support: "+keepOldValue()",
};
function disputedRun(answers: unknown[], passes: boolean[] = []) {
  const h = taskHarness(answers, passes);
  const ports = {
    ...h.ports,
    inspect: (t: Parameters<typeof h.ports.inspect>[0]) => {
      const candidate = h.ports.inspect(t);
      return candidate.diff
        ? {
            ...candidate,
            diff: "@@ -1 +1 @@\n-removeOldValue()\n+keepOldValue()\n",
          }
        : candidate;
    },
    ask: async (...args: Parameters<typeof h.ports.ask>) => {
      const turn = await h.ports.ask(...args);
      return args[1].role === "corrector" ? { ...turn, files: [] } : turn;
    },
  };
  return { ...h, ports };
}
it("returns a supported rebuttal for review of the unchanged draft", async () => {
  // given: an independently checked attempt with a disputed source finding
  const task = plannedTask({ phase: "approved", approval: "operator" });
  const subject = "Keep the existing value";
  const h = disputedRun([
    edit,
    { subject, tree: "basex", parent: task.head },
    disputed,
    rebuttal,
    review,
  ]);
  // when: the corrector cites the measured diff and returns no changed files
  const out = await driveTask(
    {
      ...task,
      project: { ...task.project, commitSubject: "draft" },
    },
    h.ports,
  );
  // then: only the new independent reviewer can authorize the original checked subject
  expect(h.roles).toEqual([
    "implementer",
    "subjectDrafter",
    "finalReviewer",
    "corrector",
    "finalReviewer",
  ]);
  expect(h.effects).toEqual(["branch", "edit", "check", "commit"]);
  const fresh = h.states.filter((t) => t.pending === "finalReviewer").at(-1)!;
  expect(fresh).toMatchObject({
    attempt: 1,
    correction: 0,
    subject,
    feedback: [...disputed.blocking, rebuttal.summary, rebuttal.support],
  });
  expect(out).toMatchObject({ kind: "changed", task: { phase: "ready" } });
  expect(h.states.at(-1)?.history.at(-1)?.evidence).toMatchObject({
    reviewSession: "5",
    subject,
    attempt: 1,
  });
});
it.each([
  "missing quote",
  "failed check",
  "obsolete check list",
  "guidance conflict",
  "contradictory rebuttal",
  "changed files",
  "unknown files",
  "partial effect",
  "repeated dispute",
])("denies a no-edit rebuttal with %s", async (problem) => {
  const task = plannedTask({ phase: "approved", approval: "operator" });
  const response = {
    ...rebuttal,
    ...(problem === "contradictory rebuttal"
      ? { guidanceIssue: "Conflicting rules" }
      : {}),
    ...(problem === "missing quote" ? { support: "keepNewValue()" } : {}),
    ...(problem === "obsolete check list" ? { checks: ["test"] } : {}),
    ...(problem === "guidance conflict"
      ? { guidanceIssue: "Conflicting rules", support: null }
      : {}),
  };
  const failed = problem === "failed check";
  const h = disputedRun(
    [edit, ...(failed ? [] : [disputed]), response, disputed, review],
    [!failed],
  );
  const out = await driveTask(task, {
    ...h.ports,
    ask: async (...args) => {
      const turn = await h.ports.ask(...args);
      if (args[1].role !== "corrector") return turn;
      if (problem === "unknown files") {
        const { files: _unobserved, ...reply } = turn;
        return reply;
      }
      if (problem === "changed files")
        return { ...turn, files: [{ path: "input.ts", content: "other" }] };
      if (problem === "partial effect")
        return { ...turn, partial: "Uncertain writer exit." };
      return turn;
    },
  });
  if (out.kind !== "changed") throw Error();
  expect(out.task.correction).toBe(0);
  expect(out.task.stop).toBeTruthy();
  expect(h.roles.filter((r) => r === "corrector")).toHaveLength(1);
  expect(h.effects).toEqual(["branch", "edit", "check"]);
  if (problem === "repeated dispute") expect(out.task.phase).toBe("blocked");
  if (["contradictory rebuttal", "obsolete check list"].includes(problem))
    expect(out.task.stop).toMatch(/invalid role output/i);
  if (problem === "guidance conflict")
    expect(out.task.stop).toMatch(/guidance/i);
  if (["changed files", "unknown files", "partial effect"].includes(problem))
    expect(out.task.pending).toBe("corrector");
  if (out.task.pending || out.task.phase === "blocked")
    expect((await driveTask(out.task, h.ports)).kind).toBe("rejected");
});
it("keeps the dispute bound when a fallback subject needs another verdict", async () => {
  const task = plannedTask({ phase: "approved", approval: "operator" });
  const h = disputedRun([
    edit,
    { subject: "Draft", tree: "basex", parent: task.head },
    disputed,
    rebuttal,
    { ...review, subjectIssue: "Use the title" },
    disputed,
  ]);
  const out = await driveTask(
    { ...task, project: { ...task.project, commitSubject: "draft-or-title" } },
    h.ports,
  );
  expect(out).toMatchObject({
    kind: "changed",
    task: { phase: "blocked", subject: null, correction: 0 },
  });
  expect(h.roles.slice(-3)).toEqual([
    "corrector",
    "finalReviewer",
    "finalReviewer",
  ]);
  expect(h.effects).toEqual(["branch", "edit", "check"]);
});

it("rejects a free-text request before another reviewer or commit", async () => {
  const task = plannedTask({ phase: "approved", approval: "operator" });
  const h = taskHarness([
    edit,
    { ...review, evidenceQuestions: ["Which suite ran?"] },
    review,
  ]);

  const out = await driveTask(task, h.ports);

  expect(out).toMatchObject({
    kind: "changed",
    task: { stop: expect.stringContaining("Invalid role output") },
  });
  expect(h.roles).toEqual(["implementer", "finalReviewer"]);
  expect(h.effects).not.toContain("commit");
});

it.each(["cleared", "repeated question", "repeated finding"])(
  "bounds an evidence follow-up after a resolved rebuttal (%s)",
  async (outcome) => {
    const question = {
      ...review,
      evidenceQuestions: [{ check: 1, fact: "input", suite: null }],
    };
    const h = disputedRun([
      edit,
      disputed,
      rebuttal,
      question,
      outcome === "cleared"
        ? review
        : outcome === "repeated question"
          ? question
          : disputed,
    ]);
    const out = await driveTask(
      plannedTask({ phase: "approved", approval: "operator" }),
      h.ports,
    );
    expect(h.roles).toEqual([
      "implementer",
      "finalReviewer",
      "corrector",
      "finalReviewer",
      "finalReviewer",
    ]);
    expect(
      h.states.filter((t) => t.pending === "finalReviewer").at(-1)?.feedback,
    ).toEqual([expect.stringContaining("approved probe input")]);
    expect(out).toMatchObject({
      kind: "changed",
      task: { phase: outcome === "cleared" ? "ready" : "blocked" },
    });
    expect(h.effects).toEqual([
      "branch",
      "edit",
      "check",
      ...(outcome === "cleared" ? ["commit"] : []),
    ]);
  },
);

it.each([
  "orphaned reservation",
  "missing receipt",
  "wrong attempt",
  "incomplete probe",
])(
  "identifies the affected check and prevents replay after recovery (%s)",
  async (problem) => {
    // given: the journal and the mutable summary no longer agree after recovery
    const h = taskHarness([edit, review]);
    await driveTask(
      plannedTask({ phase: "approved", approval: "operator" }),
      h.ports,
    );
    const saved =
      problem === "orphaned reservation"
        ? h.states.find((t) => t.pending === "checking")!
        : h.states.find((t) => t.phase === "code-review" && !t.pending)!;
    const history = [...saved.history];
    const checks = [...saved.checks];
    if (problem === "missing receipt") history.pop();
    if (problem === "wrong attempt")
      history[history.length - 2] = {
        ...history.at(-2)!,
        evidence: { ...(history.at(-2)!.evidence as object), attempt: 7 },
      };
    if (problem === "incomplete probe") {
      const invalid = { ...checks[0]!, observation: null };
      checks[0] = invalid;
      history[history.length - 1] = { ...history.at(-1)!, evidence: invalid };
    }
    h.effects.length = 0;
    h.roles.length = 0;
    // when: a nominally idle snapshot is opened
    const out = await driveTask(
      { ...saved, history, checks, pending: null },
      h.ports,
    );
    // then: preserve both the reservation and tree for investigation
    expect(out).toMatchObject({
      kind: "changed",
      task: {
        phase: "blocked",
        stop: expect.stringMatching(
          /evidence.*check 1.*basex.*attempt 1.*operator/i,
        ),
      },
    });
    if (out.kind !== "changed") throw Error();
    expect((await driveTask(out.task, h.ports)).kind).toBe("rejected");
    expect(h.effects).toEqual([]);
    expect(h.roles).toEqual([]);
  },
);
