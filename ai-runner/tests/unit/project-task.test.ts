import { expect, it } from "vitest";
import {
  validateProject,
  validateDraft,
  decideTask,
} from "../../src/domain/project-task.js";
import { draft, plannedTask, step } from "../fixtures/project-task.js";
import { roleTemplate } from "../../src/domain/project-role-text.js";
import { planReference } from "../../src/domain/project-flow.js";
import {
  correctionResponseSchema,
  validateWriter,
  writerResponseSchema,
} from "../../src/domain/project-policy.js";

it("keeps local writer validation compatible with omitted nullable fields", () => {
  // given: a writer response without explicit guidance or support
  const answer = { summary: "Updated the input." };

  // when: both local writer roles validate the response
  const written = validateWriter(answer);
  const corrected = validateWriter(answer, true);

  // then: a missing guidance issue stays absent and the support default applies
  expect(written).toStrictEqual(answer);
  expect(corrected).toStrictEqual({ ...answer, support: null });
});

it.each(["implementing", "correcting"] as const)(
  "directs the %s writer to finish known omissions in the same turn",
  (phase) => {
    const prompt = roleTemplate(phase);
    expect(prompt).toContain(
      "Before returning, check your edits against the approved assignment",
    );
    expect(prompt).toContain("Finish any known missing work in the same turn");
    expect(prompt).toContain("incomplete");
  },
);

it("requires explicit nullable guidance, completeness and support in native writer responses", () => {
  // given: a writer response with explicit nulls for its nullable fields
  const edit = {
    summary: "Updated the input.",
    guidanceIssue: null,
    incomplete: null,
  };
  const correction = { ...edit, support: null };

  // when: the native schemas validate the responses
  // then: each role accepts its full response and requires its nullable fields
  expect(writerResponseSchema.safeParse(edit).success).toBe(true);
  expect(correctionResponseSchema.safeParse(correction).success).toBe(true);
  expect(
    writerResponseSchema.safeParse({ summary: edit.summary }).success,
  ).toBe(false);
  expect(
    correctionResponseSchema.safeParse({ summary: edit.summary, support: null })
      .success,
  ).toBe(false);
  expect(correctionResponseSchema.safeParse(edit).success).toBe(false);
  const { incomplete: _omitted, ...legacy } = edit;
  expect(writerResponseSchema.safeParse(legacy).success).toBe(false);
  expect(
    correctionResponseSchema.safeParse({ ...legacy, support: null }).success,
  ).toBe(false);
});

it.each([
  {
    role: "implementer",
    correcting: false,
    schema: writerResponseSchema,
    fields: {},
  },
  {
    role: "corrector",
    correcting: true,
    schema: correctionResponseSchema,
    fields: { support: null },
  },
])(
  "rejects extra $role response fields and credentials",
  ({ correcting, schema, fields }) => {
    // given: the fields required for the role
    const answer = {
      summary: "Updated the input.",
      guidanceIssue: null,
      incomplete: null,
      ...fields,
    };

    // when: the worker adds an unsupported field or a credential
    // then: neither validator accepts the unsupported field, and local validation rejects credentials
    for (const extra of [
      { checks: [] },
      { checks: ["test"] },
      { passed: true },
      { edits: [] },
    ]) {
      expect(schema.safeParse({ ...answer, ...extra }).success).toBe(false);
      expect(validateWriter({ ...answer, ...extra }, correcting)).toBeNull();
    }
    expect(
      validateWriter(
        { ...answer, summary: "api_key=synthetic-fixture" },
        correcting,
      ),
    ).toBeNull();
  },
);

it("validates the bounded omission independently of summary, guidance and support", () => {
  const answer = { summary: "Updated the input.", incomplete: " Add a test. " };
  expect(validateWriter(answer)).toMatchObject({ incomplete: "Add a test." });
  for (const incomplete of [" ", "x".repeat(4001), "api_key=synthetic-fixture"])
    expect(validateWriter({ ...answer, incomplete })).toBeNull();
  expect(
    validateWriter({ ...answer, guidanceIssue: "Conflicting rules." }),
  ).toBeNull();
  expect(validateWriter({ ...answer, support: "+new" }, true)).toBeNull();
});

it("binds the launcher commit and model source digest into the reviewed reference", () => {
  // given: the same plan, project and requested settings
  const task = plannedTask();
  const ref = planReference(task, (value) => value);
  // when: the launcher changes without changing the model choices
  for (const change of [
    { revision: "f".repeat(40) },
    { digest: "sha256:" + "e".repeat(64) },
  ]) {
    const changed = { ...task, launcher: { ...task.launcher, ...change } };
    // then: prior approval cannot carry over
    expect(planReference(changed, (value) => value)).not.toBe(ref);
  }
});

it("pins explicit planning modes while keeping legacy recipe objects unchanged", () => {
  // given: a recipe with no planning mode and two supported explicit modes
  const legacy = validateProject({});
  const single = validateProject({ planningMode: "single" });
  const detailed = validateProject({ planningMode: "detailed" });
  // then: only configured modes appear in the recipe snapshot
  expect(legacy).not.toHaveProperty("planningMode");
  expect(single).toMatchObject({ planningMode: "single" });
  expect(detailed).toMatchObject({ planningMode: "detailed" });
  expect(validateProject({ planningMode: "automatic" })).toBeNull();
  // and: a different planning mode changes the exact plan reference
  if (!single || !detailed) throw Error("Missing validated recipe");
  const task = plannedTask();
  const ref = planReference({ ...task, project: single }, (text) => text);
  expect(
    planReference({ ...task, project: detailed }, (text) => text),
  ).not.toBe(ref);
});

it("binds subjects to exactly the planned paths, independently of filenames", () => {
  // given: two identically named files with different obligations
  const files = ["api/input", "manual/input"];
  const scope = [
    { files: ["api/input"], subjects: ["adapter", "entry-point"] },
    { files: ["manual/input"], subjects: ["documents"] },
  ];
  const plan = { ...draft, steps: [{ ...step, files, scope }] };
  // when: the draft and optional initial hints use the same groups
  const validated = validateDraft(plan);
  // then: a change to the declaration changes what the operator approves
  expect(validated).toEqual(plan);
  expect(validateProject({ scope })?.scope).toEqual(scope);
  const changed = validateDraft({
    ...draft,
    steps: [{ ...step, files, scope: [{ files, subjects: ["code"] }] }],
  });
  expect(changed).not.toBeNull();
  const reference = (plan: typeof validated) =>
    planReference(plannedTask({ plan }), (value) => value);
  expect(reference(changed)).not.toBe(reference(validated));
});

it.for(["one group", "one group per path"] as const)(
  "accepts 25 exact paths in a draft and recipe with %s",
  (layout) => {
    // given: a step with an exact partition and the same scope as a planning hint
    const files = Array.from({ length: 25 }, (_, i) => `input-${i}.ts`);
    const scope = (
      layout === "one group" ? [files] : files.map((file) => [file])
    ).map((group) => ({ files: group, subjects: ["code"] }));
    const plan = { ...draft, steps: [{ ...step, files, scope }] };

    // when: both inputs are validated
    // then: every path and subject declaration survives
    expect(validateDraft(plan)).toEqual(plan);
    expect(validateProject({ scope })?.scope).toEqual(scope);
  },
);

it("rejects incomplete or repeated declarations for a step with over 24 paths", () => {
  // given: 26 valid paths and one subject group for each path
  const files = Array.from({ length: 26 }, (_, i) => `input-${i}.ts`);
  const scope = files.map((file) => ({ files: [file], subjects: ["code"] }));
  const incomplete = scope.slice(1);
  const repeated = [scope[1]!, ...incomplete];

  // when: a draft omits a path or repeats a declaration
  // then: it cannot be reviewed, and recipe hints also require unique paths
  expect(
    validateDraft({ ...draft, steps: [{ ...step, files, scope: incomplete }] }),
  ).toBeNull();
  expect(
    validateDraft({ ...draft, steps: [{ ...step, files, scope: repeated }] }),
  ).toBeNull();
  expect(validateProject({ scope: repeated })).toBeNull();
});

it.each(
  [
    undefined,
    [],
    [{ files: ["other"], subjects: ["code"] }],
    [{ files: ["input.ts", "extra"], subjects: ["domain"] }],
    [{ files: ["input.ts"], subjects: [] }],
    [{ files: ["input.ts"], subjects: ["java"] }],
    [{ files: ["input.ts"], subjects: ["code", "code"] }],
    [
      { files: ["input.ts"], subjects: ["domain"] },
      { files: ["input.ts"], subjects: ["code"] },
    ],
  ].map((scope) => ({ scope })),
)(
  "rejects incomplete or ambiguous subject declarations $scope",
  ({ scope }) => {
    // when: a step cannot establish a unique subject group for every file
    const result = validateDraft({ ...draft, steps: [{ ...step, scope }] });
    // then: there is no plan to review
    expect(result).toBeNull();
  },
);

it("allows planning without check setup and prevents approval without mandatory checks", () => {
  // given: a reviewed draft in a repository without a recipe
  const task = plannedTask({ project: validateProject({})! });
  // when: the operator attempts approval
  const outcome = decideTask(task, {
    action: "approve",
    ref: task.ref,
    actor: "operator",
  });
  // then: no execution authority exists
  expect(outcome).toMatchObject({ kind: "rejected" });
  expect(task.phase).toBe("reviewed");
});

it("binds delegation to the current reviewed revision and invalidates it on revision", () => {
  // given: a reviewed task
  const task = plannedTask();
  // when: approval refers to an old revision
  const stale = decideTask(task, {
    action: "approve",
    ref: "stale",
    actor: "operator",
  });
  // then: no approval
  expect(stale.kind).toBe("rejected");
  // when: explicit delegation names this revision
  const approved = decideTask(task, {
    action: "approve",
    ref: task.ref,
    actor: "delegated",
  });
  // then: the choice stays distinguishable from an operator decision
  expect(approved).toMatchObject({
    kind: "changed",
    task: { phase: "approved", approval: "delegated" },
  });
  if (approved.kind !== "changed") throw Error();
  // when: the owner changes a requirement
  const revised = decideTask(approved.task, {
    action: "revise",
    ref: task.ref,
    text: "Handle invalid UTF-8 too",
    project: task.project,
    team: task.team,
  });
  // then: the prior review and approval no longer authorize implementation
  expect(revised).toMatchObject({
    kind: "changed",
    task: { phase: "planning", approval: null, revision: 2 },
  });
  expect(Object.isFrozen(approved.task)).toBe(true);
});

it("keeps open feedback across repeated revisions without carrying the old verdict", () => {
  // given: no automatic revisions remain and approval is unavailable
  const feedback = ["Show how to control a final service."];
  const task = plannedTask({
    phase: "blocked",
    feedback,
    review: {
      summary: "Check test feasibility",
      blocking: feedback,
      risks: [],
    },
  });
  const decision = {
    action: "revise" as const,
    ref: task.ref,
    text: "The public handler signature stays the same.",
    project: task.project,
    team: task.team,
  };
  // when: a clarification is followed by another before a fresh review
  const first = decideTask(task, decision);
  if (first.kind !== "changed") throw Error(first.reason);
  const second = decideTask(
    { ...first.task, ref: "new" },
    { ...decision, ref: "new", text: "Leave production wiring alone." },
  );
  // then: both planners receive the same unresolved finding exactly once
  for (const result of [first, second])
    expect(result).toMatchObject({
      kind: "changed",
      task: { feedback, review: null, approval: null, guidanceDigest: null },
    });
});

it.each(["writer", "runner"])(
  "resolves a recipe with legacy check initiation %s as if omitted",
  (checkInitiation) => {
    // given: a valid recipe without the legacy setting
    const recipe = { maxCalls: 8 };

    // when: both forms are validated
    const project = validateProject(recipe);
    const legacy = validateProject({ ...recipe, checkInitiation });

    // then: both resolve to the same settings with no legacy field
    expect(project).not.toBeNull();
    expect(project).not.toHaveProperty("checkInitiation");
    expect(legacy).toStrictEqual(project);
  },
);

it.each([
  { checks: [[]] },
  { checks: [[""]] },
  { checkInitiation: "skip" },
  { maxCalls: 0 },
  { parallel: 20 },
  { models: { planner: { model: "x", effort: "unbounded" } } },
  { bogus: true },
])("refuses malformed settings %j", (value) => {
  // when: the project supplies invalid configuration
  const result = validateProject(value);
  // then: the configuration has no authority
  expect(result).toBeNull();
});

it.each([
  "../foreign",
  "/etc/passwd",
  "nested/.git/config",
  "a/*",
  "./file",
  ".ai-runner.json",
])("refuses plan path %s", (path) => {
  // when: the planner requests an unsafe or protected file
  const result = validateDraft({
    ...draft,
    steps: [
      {
        ...step,
        files: [path],
        scope: [{ files: [path], subjects: ["code"] }],
      },
    ],
  });
  // then: no executable plan is available
  expect(result).toBeNull();
});

it("preserves ordering for serial writers and rejects forward dependencies", () => {
  // given: two independent steps followed by an integration step
  const steps = [
    step,
    {
      ...step,
      id: "B",
      files: ["other.ts"],
      scope: [{ files: ["other.ts"], subjects: ["code"] }],
    },
    { ...step, id: "C", dependsOn: ["A", "B"] },
  ];
  // when: the draft fixes the execution order
  // then: only earlier dependencies are valid
  expect(validateDraft({ ...draft, steps })?.steps).toEqual(steps);
  expect(validateDraft({ ...draft, steps: [steps[2], step] })).toBeNull();
  expect(validateDraft({ ...draft, steps: [step, step] })).toBeNull();
});

it("validates the direct policy, independent suites and draft models before approval", () => {
  // given: two commands with only one observed suite
  const hash = "sha256:" + "a".repeat(64);
  const environment = {
    image: hash,
    suites: [
      {
        id: "test",
        probe: ["/usr/local/bin/node", "-e", "process.stdout.write('ok')"],
        input: "",
        expectedDigest: hash,
        commandDigest: hash,
      },
    ],
  };
  const policy = {
    environment,
    checks: [["test"]],
    testDraft: true,
    commitSubject: "draft-or-title",
    models: { testDrafter: { model: "cheap", effort: "low" } },
  };
  // when: the recipe is decoded
  // then: missing suite observations or unknown policies cannot be frozen
  expect(validateProject(policy)).toMatchObject(policy);
  expect(
    validateProject({ ...policy, checks: [["build"], ["test"]] }),
  ).toBeNull();
  expect(validateProject({ ...policy, commitSubject: "maybe" })).toBeNull();
  expect(validateProject({})).toMatchObject({
    commitSubject: "title",
    testDraft: false,
  });
});

it.each([
  ["a", "A"],
  [".gIt/config"],
  ["git~1/x"],
  ["f", "f/x"],
  ["x."],
  ["a", "a"],
])("refuses ambiguous task path %s", (...files) => {
  // when: the plan aliases protected or mutually overlapping files
  // then: no executable plan is available
  expect(
    validateDraft({
      ...draft,
      steps: [{ ...step, files, scope: [{ files, subjects: ["code"] }] }],
    }),
  ).toBeNull();
});
