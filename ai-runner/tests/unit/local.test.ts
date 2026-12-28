import { describe, expect, it } from "vitest";
import { deliverLocal } from "../../src/domain/local.js";
import {
  analysis,
  author,
  draft,
  fixedMissingOrder,
  resolvedMissingOrder,
  blockingReview,
  cleanReview,
  contract,
  existingTest,
  failing,
  implementation,
  localFixture,
  newTest,
  passing,
  plan,
  requirement,
  source,
  tests,
} from "./local-fixture.js";

const planned = [analysis, draft(plan), cleanReview];
const implemented = [...planned, implementation, tests];
const wallet = "src/main/java/desk/domain/Wallet.java";
const submission = "src/test/java/SubmissionTests.java";
const publicChecks = "src/test/java/PublicChecks.java";
const walletFiles = {
  [wallet]: "record Wallet(int balance) {}",
  "src/main/java/desk/Main.java": "class Main {}",
  "src/main/java/desk/interfaces/Cli.java": "class Cli {}",
  [publicChecks]: "class PublicChecks {}",
  "README.md": "Prepaid desk operator instructions",
  "TASK.md": "Charge and refund prepaid purchases",
};
const walletTask = {
  ...plan.tasks[0]!,
  files: [wallet, submission, "README.md"],
  contextFiles: [
    "src/main/java/desk/interfaces/Cli.java",
    publicChecks,
    "TASK.md",
  ],
};

describe("nested Java delivery", () => {
  it("plans and independently reviews with complete Wallet context and uncommitted delivery", async () => {
    // Given a plan spanning the existing Wallet packages, submission and operator guide
    const candidate = { ...plan, tasks: [walletTask] };
    const fixture = localFixture(
      [
        analysis,
        draft(candidate),
        cleanReview,
        {
          ...author,
          summary: "Implement and test Wallet payments",
          edits: [
            { path: wallet, content: "record Wallet(long balance) {}" },
            { path: submission, content: "class SubmissionTests {}" },
            { path: "README.md", content: "Updated operator instructions" },
          ],
        },
        cleanReview,
      ],
      { files: walletFiles },
    );

    // When the runner plans, implements and reviews the Java changes
    const result = await deliverLocal(requirement, fixture.ports);

    // Then reviewers see all paths and current contents, including unchanged classes
    expect(result.kind).toBe("ready");
    const [, planner, planReviewer, implementer, reviewer] = fixture.requests;
    for (const request of [planner, planReviewer, reviewer]) {
      expect(request?.prompt).toContain("class Cli {}");
      expect(request?.prompt).toContain("class PublicChecks {}");
      expect(request?.prompt).toContain("Charge and refund prepaid purchases");
      expect(request?.prompt).toContain("src/main/java/desk/domain");
      expect(request?.prompt).toContain("uncommitted");
    }
    expect(planner?.prompt).toContain("javac --release 21 -proc:none");
    expect(planner?.prompt).toContain("operator instructions");
    expect(implementer?.prompt).toContain("uncommitted");
    expect(reviewer?.prompt).toContain("record Wallet(long balance)");
    expect(reviewer?.prompt).toContain(passing.output);
  });

  it.each([
    ["src/main/java/desk/domain/Child/Payment.java", true],
    ["src/main/java/desk/domain/Bad-Name.java", true],
    ["src/main/java/desk/ExtraComposition.java", true],
    ["src/test/java/publicchecks.java", true],
    [publicChecks, true],
    ["TASK.md", true],
    ["README.md", false],
  ])(
    "rejects a Wallet plan to edit %j outside its scope",
    async (path, readme) => {
      // Given a plan claiming a protected, missing or out-of-package file
      const files = Object.fromEntries(
        Object.entries(walletFiles).filter(
          ([key]) => readme || key !== "README.md",
        ),
      );
      const candidate = {
        ...plan,
        tasks: [{ ...walletTask, files: [wallet, submission, path] }],
      };
      const fixture = localFixture([analysis, draft(candidate)], { files });

      // When the plan is validated
      expect(await deliverLocal(requirement, fixture.ports)).toMatchObject({
        summary: "The planner returned an invalid plan.",
      });

      // Then an invalid assignment reaches neither review nor approval
      expect(fixture.effects).toEqual(["analyst", "planner"]);
    },
  );

  it.each([
    ["no submission", [], false],
    ["a different filename", ["src/test/java/SubmissionTest.java"], false],
    ["an existing submission", [], true],
  ] as const)(
    "requires the exact missing submission path when there is %s",
    async (description, tests, existing) => {
      // Given the starter or a project with an existing submission main
      const files = existing
        ? { ...walletFiles, [submission]: "class SubmissionTests {}" }
        : walletFiles;
      const candidate = {
        ...plan,
        tasks: [{ ...walletTask, files: [wallet, ...tests] }],
      };
      const fixture = localFixture([analysis, draft(candidate), cleanReview], {
        files,
        approve: false,
      });

      // When the plan omits edits to the exact submission path
      const result = await deliverLocal(requirement, fixture.ports);

      // Then approval is available only if the main already exists
      expect(result.summary, description).toBe(
        existing
          ? "The reviewed plan was declined."
          : "The planner returned an invalid plan.",
      );
      expect(fixture.effects.includes("approve")).toBe(existing);
    },
  );

  it.each([
    [16, 12, 4, true],
    [17, 12, 4, false],
    [16, 13, 4, false],
    [16, 12, 5, false],
  ])(
    "bounds Wallet plans with %i editable paths, %i context paths and %i tasks",
    async (editCount, contextCount, taskCount, accepted) => {
      // Given the requested number of distinct existing context and new Java paths
      const contextFiles = Array.from(
        { length: contextCount },
        (_, index) => `src/main/java/desk/domain/Contract${index}.java`,
      );
      const files = {
        ...walletFiles,
        ...Object.fromEntries(
          contextFiles.map((path) => [path, "class Contract {}"]),
        ),
      };
      const allEdits = Array.from({ length: editCount }, (_, index) =>
        index === 0
          ? submission
          : `src/main/java/desk/domain/Payment${index}.java`,
      );
      const candidate = {
        ...plan,
        tasks: Array.from({ length: taskCount }, (_, index) => ({
          ...walletTask,
          id: `task-${index}`,
          files: allEdits.filter(
            (_, position) => position % taskCount === index,
          ),
          contextFiles: contextFiles.filter(
            (_, position) => position % taskCount === index,
          ),
        })),
      };
      const fixture = localFixture([analysis, draft(candidate), cleanReview], {
        files,
        approve: false,
      });

      // When the local workflow validates the plan
      await deliverLocal(requirement, fixture.ports);

      // Then only plans within each bound reach the approval prompt
      expect(fixture.effects.includes("approve")).toBe(accepted);
    },
  );
});

describe("local delivery", () => {
  it("approves the reviewed plan, limits assignment context, and reviews the tested diff", async () => {
    // given: a first-pass implementation and independent review
    const fixture = localFixture([...implemented, cleanReview]);

    // when: carrying the request through delivery
    const result = await deliverLocal(requirement, fixture.ports);

    // then: the approved plan precedes writes and tests precede review
    expect(result.kind).toBe("ready");
    expect(result.checks).toEqual([passing]);
    expect(result.implementations.map(({ files }) => files)).toEqual([
      [source],
      [newTest],
    ]);
    expect(fixture.plans).toEqual([plan]);
    expect(fixture.effects).toEqual([
      "analyst",
      "planner",
      "planReviewer",
      "approve",
      "implementer",
      "apply",
      "implementer",
      "apply",
      "check",
      "codeReviewer",
    ]);
    const [analyst, planner, , implementer, secondImplementer, reviewer] =
      fixture.requests;
    expect(analyst?.prompt).toContain("class OrdersTest");
    expect(planner?.prompt).toContain(analysis.summary);
    expect(planner?.prompt).not.toContain("class OrdersTest");
    expect(implementer?.prompt).not.toContain("class OrdersTest");
    expect(implementer?.prompt).toContain("record OrderNumber(int value)");
    expect(secondImplementer?.prompt).not.toContain(
      "record OrderNumber(int value)",
    );
    expect(secondImplementer?.prompt).toContain("int lookup()");
    expect(reviewer?.prompt).toContain(`diff --git a/${newTest} b/${newTest}`);
    expect(reviewer?.prompt).toContain(passing.output);
    expect(Object.isFrozen(result.implementations[0]?.files)).toBe(true);
    expect(Object.isFrozen(fixture.plans[0]?.tasks[0]?.files)).toBe(true);
  });

  it("reviews one revised plan and stops when a material finding remains", async () => {
    // given: both plan reviews report a blocking concern
    const fixture = localFixture([
      analysis,
      draft(plan),
      blockingReview,
      draft(plan, {
        responses: [
          {
            id: "missing-order",
            decision: "declined",
            evidence: "The existing contract defines lookup.",
            verification: "Recheck the missing-order requirement.",
          },
        ],
      }),
      blockingReview,
    ]);

    // when: attempting delivery
    const result = await deliverLocal(requirement, fixture.ports);

    // then: no approval or implementation is requested
    expect(result.kind).toBe("stopped");
    expect(result.planReviews).toEqual([blockingReview, blockingReview]);
    expect(fixture.effects).toEqual([
      "analyst",
      "planner",
      "planReviewer",
      "planner",
      "planReviewer",
    ]);
    expect(fixture.requests[3]?.prompt).toContain(
      blockingReview.findings[0]?.issue,
    );
  });

  it("requests approval only for the revised plan that passes review", async () => {
    // given: a reviewer requests a revision and the human declines it
    const revised = {
      ...plan,
      solution: "Use an index and check missing orders.",
    };
    const fixture = localFixture(
      [
        analysis,
        draft(plan),
        blockingReview,
        draft(revised, { responses: [fixedMissingOrder] }),
        resolvedMissingOrder,
      ],
      { approve: false },
    );

    // when: the reviewed revision is presented to the human
    const result = await deliverLocal(requirement, fixture.ports);

    // then: no implementation starts
    expect(result).toMatchObject({ kind: "stopped", plan: revised });
    expect(fixture.plans).toEqual([revised]);
    expect(fixture.effects.at(-1)).toBe("approve");
  });

  it.each([
    "../Orders.java",
    "src/nested/Orders.java",
    "README.md",
    "src/Orders.java\n",
  ])("rejects a plan containing %j before its review", async (path) => {
    // given: a plan that includes a path outside the allowed Java locations
    const invalid = { ...plan, tasks: [{ ...plan.tasks[0], files: [path] }] };
    const fixture = localFixture([analysis, draft(invalid)]);

    // when: evaluating the plan
    const result = await deliverLocal(requirement, fixture.ports);

    // then: no approval or write can occur
    expect(result.kind).toBe("stopped");
    expect(fixture.effects).toEqual(["analyst", "planner"]);
  });

  it.each([
    { ...plan.tasks[0]!, dependsOn: ["later"] },
    { ...plan.tasks[0]!, files: [source, source] },
    { ...plan.tasks[0]!, id: "lookup", unexpected: true },
    { ...plan.tasks[0]!, contextFiles: [newTest] },
    { ...plan.tasks[0]!, contextFiles: [contract, contract] },
    { ...plan.tasks[0]!, contextFiles: [source] },
  ])("stops before review for an invalid task graph or shape", async (task) => {
    // given: the planner returns an invalid task
    const fixture = localFixture([analysis, draft({ ...plan, tasks: [task] })]);

    // when: evaluating the plan
    const result = await deliverLocal(requirement, fixture.ports);

    // then: the invalid plan has no effects beyond planning
    expect(result.kind).toBe("stopped");
    expect(fixture.effects).toEqual(["analyst", "planner"]);
  });

  it.each([[5], [4, 4, 1]])(
    "limits the selected context at task and plan level (%j)",
    async (...counts) => {
      // given: selected context paths exist, but too many are requested
      const paths = Array.from(
        { length: 9 },
        (_, index) => `src/Contract${index}.java`,
      );
      const additional = Object.fromEntries(
        paths.map((path) => [path, "// Existing Java contract"]),
      );
      let start = 0;
      const tasks = counts.map((count, index) => {
        const contextFiles = paths.slice(start, start + count);
        start += count;
        return { ...plan.tasks[0], id: `task-${index}`, contextFiles };
      });
      const fixture = localFixture([analysis, draft({ ...plan, tasks })]);

      // when: evaluating the plan
      const result = await deliverLocal(requirement, {
        ...fixture.ports,
        read: () => ({ ...fixture.ports.read(), ...additional }),
      });

      // then: no review or approval can disclose the oversized context
      expect(result.summary).toBe("The planner returned an invalid plan.");
      expect(fixture.effects).toEqual(["analyst", "planner"]);
    },
  );

  it("rejects the entire write batch when one edit is outside the task scope", async () => {
    // given: the implementer returns a scoped edit and an edit for a different approved task
    const fixture = localFixture([
      ...planned,
      { ...implementation, edits: [...implementation.edits, ...tests.edits] },
    ]);

    // when: validating the batch
    const result = await deliverLocal(requirement, fixture.ports);

    // then: neither file changes
    expect(result.kind).toBe("stopped");
    expect(fixture.batches).toEqual([]);
    expect(fixture.effects.at(-1)).toBe("implementer");
  });

  it("rejects writes to a selected read-only Java contract", async () => {
    // given: an implementer tries to change a file shared as read-only context
    const fixture = localFixture([
      ...planned,
      {
        ...implementation,
        edits: [
          ...implementation.edits,
          { path: contract, content: "class OrderNumber {}" },
        ],
      },
    ]);

    // when: evaluating the returned batch
    const result = await deliverLocal(requirement, fixture.ports);

    // then: receipt of read-only context confers no authority to write
    expect(result.kind).toBe("stopped");
    expect(fixture.batches).toEqual([]);
    expect(fixture.requests.at(-1)?.prompt).toContain(
      "record OrderNumber(int value)",
    );
  });

  it("sends check failure and review findings for correction and reruns both", async () => {
    // given: one failed check and blocking review, followed by a corrected implementation
    const fix = {
      ...author,
      responses: [fixedMissingOrder],
      summary: "Handle absent orders and extend the existing test main.",
      edits: [
        {
          path: source,
          content: "class Orders { int lookup() { return 2; } }",
        },
        {
          path: existingTest,
          content: "class OrdersTest { void checkMissingOrder() {} }",
        },
      ],
    };
    const fixture = localFixture(
      [...implemented, blockingReview, fix, resolvedMissingOrder],
      { checks: [failing, passing] },
    );

    // when: delivering the corrected change
    const result = await deliverLocal(requirement, fixture.ports);

    // then: the tests and reviewer both observe a fresh candidate
    expect(result.kind).toBe("ready");
    expect(result.checks).toEqual([failing, passing]);
    expect(result.codeReviews).toEqual([blockingReview, resolvedMissingOrder]);
    expect(result.corrections).toMatchObject([
      { summary: fix.summary, files: [source, existingTest] },
    ]);
    expect(fixture.effects.slice(-6)).toEqual([
      "check",
      "codeReviewer",
      "corrector",
      "apply",
      "check",
      "codeReviewer",
    ]);
    expect(fixture.requests.at(-2)?.prompt).toContain(failing.output);
    expect(fixture.requests.at(-2)?.prompt).toContain(
      "record OrderNumber(int value)",
    );
    expect(fixture.requests.at(-2)?.prompt).toContain(
      blockingReview.findings[0]?.fix,
    );
    expect(fixture.requests.at(-1)?.prompt).toContain("return 2");
  });

  it("stops on failing tests after two corrections even when review finds no issue", async () => {
    // given: checks keep failing despite the two available corrections
    const fix = {
      ...author,
      summary: "Revise lookup.",
      edits: [
        {
          path: source,
          content: "class Orders { int lookup() { return 3; } }",
        },
      ],
    };
    const nextFix = {
      ...fix,
      edits: [
        {
          path: source,
          content: "class Orders { int lookup() { return 4; } }",
        },
      ],
    };
    const fixture = localFixture(
      [...implemented, cleanReview, fix, cleanReview, nextFix, cleanReview],
      { checks: [failing, failing, failing] },
    );

    // when: exhausting the correction allowance
    const result = await deliverLocal(requirement, fixture.ports);

    // then: the unresolved check and previous attempts remain visible
    expect(result.summary).toBe(
      "The required check failed after two corrections.",
    );
    expect(result.kind).toBe("stopped");
    expect(result.checks).toEqual([failing, failing, failing]);
    expect(result.corrections).toHaveLength(2);
    expect(
      fixture.effects.filter((effect) => effect === "corrector"),
    ).toHaveLength(2);
  });

  it("retains the final advisory findings and risks without a correction", async () => {
    // given: a passing check and advisory review
    const advisory = {
      ...blockingReview,
      findings: [
        {
          ...blockingReview.findings[0],
          priority: "nice-to-have",
          basis: "optional-value",
        },
      ],
    };
    const fixture = localFixture([...implemented, advisory]);

    // when: delivering the passing implementation
    const result = await deliverLocal(requirement, fixture.ports);

    // then: no correction starts and the advisory remains visible
    expect(result.kind).toBe("ready");
    expect(result.codeReviews).toEqual([advisory]);
    expect(result.remainingRisks).toEqual(
      expect.arrayContaining(advisory.risks),
    );
    expect(result.codeComments[0]?.status).toBe("open");
    expect(fixture.effects.at(-1)).toBe("codeReviewer");
  });

  it("stops before any session when the task or source contains recognizable credentials", async () => {
    // given: recognizable example credentials in the requirement and initial source
    const task = "Use password=local-test-example";
    const fixture = localFixture([]);
    const secretFiles = {
      ...fixture.ports.read(),
      [source]: "// password=local-test-example",
    };

    // when: delivering either input
    const taskResult = await deliverLocal(task, fixture.ports);
    const filesResult = await deliverLocal(requirement, {
      ...fixture.ports,
      read: () => secretFiles,
    });

    // then: nothing is disclosed to a model
    expect(taskResult.summary).toBe(
      "The task contains a recognizable credential.",
    );
    expect(filesResult.summary).toBe(
      "The repository context contains a recognizable credential.",
    );
    expect(fixture.requests).toEqual([]);
  });

  it("stops after collecting approval if the approved baseline changed", async () => {
    // given: the repository changes while the approval prompt is open
    const fixture = localFixture(planned);
    let modified = false;
    const ports = {
      ...fixture.ports,
      read: () =>
        modified
          ? { ...fixture.ports.read(), [source]: "class Orders { int newer; }" }
          : fixture.ports.read(),
      approve: async () => {
        modified = true;
        return true;
      },
    };

    // when: continuing after approval
    const result = await deliverLocal(requirement, ports);

    // then: no implementation starts against a different baseline
    expect(result.summary).toBe(
      "The repository changed before implementation.",
    );
    expect(result.plan).toEqual(plan);
    expect(fixture.effects).toEqual(["analyst", "planner", "planReviewer"]);
  });

  it("retains approved plan and completed edits after a technical failure", async () => {
    // given: testing cannot start after implementation
    const fixture = localFixture(implemented);
    const ports = {
      ...fixture.ports,
      check: () => {
        throw new Error("private technical detail");
      },
    };

    // when: the check port fails
    const result = await deliverLocal(requirement, ports);

    // then: delivery stops safely with its completed progress
    expect(result).toMatchObject({
      kind: "stopped",
      summary: "A local operation failed.",
      plan,
      checks: [],
    });
    expect(result.implementations).toHaveLength(2);
    expect(fixture.effects.at(-1)).toBe("apply");
  });

  it("stops when the implementation only changed tests", async () => {
    // given: a task may edit production or test files and only changes a test
    const combined = {
      ...plan,
      tasks: [
        {
          id: "all",
          summary: "Implement and test",
          files: [source, newTest],
          contextFiles: [],
          dependsOn: [],
        },
      ],
    };
    const fixture = localFixture([
      analysis,
      draft(combined),
      cleanReview,
      tests,
    ]);

    // when: checking the resulting candidate
    const result = await deliverLocal(requirement, fixture.ports);

    // then: the test-only diff is reported without declaring readiness
    expect(result).toMatchObject({
      kind: "stopped",
      summary: "The candidate has no Java production source changes.",
    });
    expect(fixture.effects.at(-1)).toBe("apply");
  });
});
