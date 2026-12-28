import { expect, it } from "vitest";
import {
  prepareLocalContext,
  prepareLocalContextRequest,
  type LocalContextCommand,
} from "../../src/domain/local-context.js";
import type { Role } from "../../src/domain/local.js";
import acceptance from "../fixtures/local-context-acceptance.json" with { type: "json" };
import {
  fixtureHead,
  localContextFixture,
  localGuidance,
  sha256,
  walletScope,
} from "../fixtures/local-context.js";

const roles = acceptance.baseline.roles as Role[];
const variants = ["baseline", "team"] as const;
const model = "gpt-6.2-sol";
const groundRules = ["everyLayout"] as const;
const walletRules = [
  "entryPointOrAdapter",
  "completeCliAndPersistenceFlow",
  "entryPointAdapterOrCompleteFlow",
  "durability",
  "readme",
] as const;
const ordersRules = [
  ...groundRules,
  "analysis",
  "planningAndReplanning",
  "planReview",
  "plannedOrReviewedJavaChanges",
  "assignmentAndCorrection",
  "independentReview",
  "codeReview",
] as const;
const scopeFor = (role: Role, paths: readonly string[], attempt = 1) => ({
  observedHead: fixtureHead,
  attempt,
  ...(role === "implementer" || role === "codeReviewer" || role === "corrector"
    ? { paths }
    : {}),
});
const request = (role: Role) => ({
  role,
  prompt: "[role input from the local workflow]",
  taskId: "fixture",
  schema: { type: "object" },
});

function prepared(command = localContextFixture()) {
  const result = prepareLocalContext(command, sha256);
  expect(result.kind).toBe("prepared");
  if (result.kind !== "prepared") throw Error(result.reason);
  return result;
}

function selected(
  result: ReturnType<typeof prepared>,
  role: Role,
  paths: readonly string[],
  attempt = 1,
) {
  const ready = prepareLocalContextRequest(
    result,
    request(role),
    scopeFor(role, paths, attempt),
    sha256,
  );
  expect(ready.kind).toBe("ready");
  if (ready.kind !== "ready") throw Error(ready.reason);
  return ready;
}

function withProjectDocuments(
  command: LocalContextCommand,
  ...documents: NonNullable<LocalContextCommand["project"]["documents"]>
) {
  return { ...command, project: { ...command.project, documents } };
}

it.each(["orders", "wallet"] as const)(
  "preflights the frozen matrix for all six roles in %s",
  (layout) => {
    // given: the frozen scope expectations and supplied distribution sections
    const command = localContextFixture(layout);
    const active =
      layout === "wallet" ? [...ordersRules, ...walletRules] : ordersRules;
    const paths = command.project.paths;
    // when: both strategies prepare all roles against the same input
    for (const explicit of variants) {
      const result = prepared({ ...command, explicit });
      // then: selection changes only guidance and keeps requests bound to the preview
      expect(Object.keys(result.preview.roles)).toEqual(roles);
      expect(result.preview.release.commitsAvailable).toBe(false);
      expect(result.preview.release.required).toBe(layout === "wallet");
      expect(result.preview.release.walletIntegrityRequirementAvailable).toBe(
        layout === "wallet",
      );
      for (const role of roles) {
        const ready = selected(result, role, paths);
        const preview = result.preview.roles[role];
        expect(ready.requested).toEqual({ model, effort: "high" });
        expect(ready.policyDigest).toBe(result.preview.policyDigest);
        expect(ready.projectionDigest).toBe(preview.projectionDigest);
        expect(ready.request.prompt.endsWith(request(role).prompt)).toBe(true);
        expect(ready.request.schema).toEqual(request(role).schema);
        expect(preview.instructionBytes).toBe(
          Buffer.byteLength(ready.request.prompt) -
            Buffer.byteLength(request(role).prompt),
        );
        expect(preview.actualModel).toBeNull();
        expect(preview.actualEffort).toBeNull();
        if (explicit === "baseline") {
          expect(ready.request).toEqual(request(role));
          expect(preview.sources).toEqual(acceptance.baseline.addedSources);
          expect(preview.instructionBytes).toBe(
            acceptance.baseline.addedInstructionBytes,
          );
          continue;
        }
        const expected = active.flatMap((id) =>
          acceptance.team[id].roles.includes(role)
            ? acceptance.team[id].required
            : [],
        );
        for (const { source, fragments } of expected) {
          expect(
            preview.sources.filter(
              ({ path, section }) => `${path}#${section}` === source,
            ),
          ).toHaveLength(1);
          for (const fragment of fragments)
            expect(ready.request.prompt).toContain(fragment);
        }
        for (const { roles, instructions } of acceptance.scope.exclusions) {
          if (roles.includes(role))
            for (const fragment of instructions)
              expect(ready.request.prompt).not.toContain(fragment);
        }
        for (const ignored of layout === "orders"
          ? acceptance.fixtures.orders.inapplicableSources
          : []) {
          expect(preview.sources.map(({ path }) => path)).not.toContain(
            ignored,
          );
        }
        expect(
          preview.sources.filter(
            ({ path }) => path === "rules/testing-setup.md",
          ),
        ).toHaveLength(layout === "wallet" && role !== "analyst" ? 1 : 0);
      }
    }
  },
);

it("selects directory overrides, follows nested source links once and narrows a review", () => {
  // given: separate Wallet scopes, a project rule with a package namesake and an inactive link
  const root = localGuidance("AGENTS.md", "Root guidance.", [
    { kind: "required", target: "rules/architecture.md#scope" },
    {
      kind: "conditional",
      condition: "maintained documents",
      target: "rules/docs.md",
    },
  ]);
  const distributionNamesake = localGuidance(
    "rules/architecture.md",
    "## Scope\nUse the project boundary.",
    [{ kind: "required", target: "./checks.md#setup", section: "scope" }],
  );
  const override = localGuidance(
    "src/main/java/desk/infrastructure/AGENTS.override.md",
    "Infrastructure preference.",
    [
      { kind: "required", target: "../../../../../rules/./checks.md#setup" },
      { kind: "requires", capability: "runner-java-check" },
    ],
  );
  const command = withProjectDocuments(
    localContextFixture("wallet"),
    root,
    distributionNamesake,
    override,
    localGuidance(
      "src/main/java/desk/infrastructure/AGENTS.md",
      "Shadowed instruction.",
    ),
    localGuidance("src/main/java/desk/domain/AGENTS.override.md", " \n"),
    localGuidance("src/main/java/desk/domain/AGENTS.md", "Domain fallback."),
    localGuidance("src/main/java/other/AGENTS.md", "Outside the Java scope.", [
      { kind: "requires", capability: "shell" },
    ]),
    localGuidance("rules/checks.md", "## Setup\nUse the project checks once."),
    localGuidance("rules/docs.md", "Project README guidance."),
  );
  // when: the union is preflighted and the reviewer receives a domain-only assignment
  const result = prepared(command);
  const planner = selected(result, "planner", []);
  const domainPaths = [
    "src/main/java/desk/domain/WalletService.java",
    "src/main/java/desk/domain/NewRule.java",
  ];
  const review = selected(result, "codeReviewer", domainPaths);
  // then: the full union has both active directory sources and the narrow scope keeps applicable guidance
  expect(planner.request.prompt).toContain("Infrastructure preference.");
  expect(planner.request.prompt).toContain("Domain fallback.");
  expect(planner.request.prompt).toContain("Project README guidance.");
  expect(planner.request.prompt).not.toContain("Shadowed instruction.");
  expect(planner.request.prompt).not.toContain("Outside the Java scope.");
  expect(
    planner.request.prompt.match(/Use the project checks once\./g),
  ).toHaveLength(1);
  expect(result.preview.roles.planner.requirements).toContainEqual({
    capability: "runner-java-check",
    owner: "runner",
  });
  expect(result.preview.roles.planner.sources).toContainEqual({
    root: "distribution",
    path: "rules/architecture.md",
    section: "application-and-component-architecture",
    reason: "role-guidance",
  });
  expect(result.preview.roles.planner.sources).toContainEqual({
    root: "project",
    sourceId: expect.stringMatching(/^source:sha256:/),
    sectionId: expect.stringMatching(/^section:sha256:/),
    reason: "required-link",
  });
  expect(planner.request.prompt).toContain("Use the project boundary.");
  expect(review.request.prompt).toContain("Domain fallback.");
  expect(review.request.prompt).not.toContain("Infrastructure preference.");
  expect(review.request.prompt).not.toContain("Project README guidance.");
  expect(review.request.prompt).not.toContain(
    "Commands, examples, and accuracy",
  );
  expect(review.request.prompt).not.toContain("Adapter integration tests");
  expect(review.projectionDigest).not.toBe(
    result.preview.roles.codeReviewer.projectionDigest,
  );
  expect(review.policyDigest).toBe(result.preview.policyDigest);
});

it.each([
  [
    "required link to a missing target",
    [{ kind: "required", target: "rules/missing.md" }],
    "missing-source",
  ],
  [
    "unknown map condition",
    [
      {
        kind: "conditional",
        condition: "choose-unknown",
        target: "rules/safe.md",
      },
    ],
    "unsupported-directive",
  ],
  [
    "unsupported directive syntax or version",
    [{ kind: "unsupported" }],
    "unsupported-directive",
  ],
  [
    "required shell",
    [{ kind: "requires", capability: "shell" }],
    "unsupported-capability",
  ],
  [
    "unknown capability",
    [{ kind: "requires", capability: "synthetic-unknown" }],
    "unsupported-capability",
  ],
  [
    "a path escaping the root",
    [{ kind: "required", target: "../rules/safe.md" }],
    "invalid-source",
  ],
  [
    "an absolute path",
    [{ kind: "required", target: "/rules/safe.md" }],
    "invalid-source",
  ],
  [
    "path encoding",
    [{ kind: "required", target: "rules/%73afe.md" }],
    "invalid-source",
  ],
  [
    "non-Markdown dependency",
    [{ kind: "required", target: "rules/script.sh" }],
    "invalid-source",
  ],
  [
    "a missing section",
    [{ kind: "required", target: "rules/safe.md#missing" }],
    "missing-section",
  ],
] as const)("returns one safe refusal for %s", (_case, directives, reason) => {
  // given: one invalid dependency at an otherwise valid project root
  const command = withProjectDocuments(
    localContextFixture(),
    localGuidance("AGENTS.md", "Root.", directives),
    localGuidance("rules/safe.md", "## Safe\nSafe."),
  );
  const digest = () => {
    throw Error("A rejected source must never reach the digest port");
  };
  // when: preflight is attempted
  const result = prepareLocalContext(command, digest);
  // then: no partial manifest or runnable projection is returned
  expect(result).toEqual({ kind: "rejected", reason });
});

it("rejects a cycle and incompatible content for a canonical source identity", () => {
  // given: required paths written two ways, first with a cycle and then with conflicting content
  const root = localGuidance("AGENTS.md", "Root.", [
    { kind: "required", target: "rules/a.md" },
  ]);
  const a = localGuidance("rules/a.md", "A.", [
    { kind: "required", target: "../rules/./a.md" },
  ]);
  // when: the dependency graph is preflighted
  const command = localContextFixture();
  const cycle = prepareLocalContext(
    withProjectDocuments(command, root, a),
    sha256,
  );
  const conflict = prepareLocalContext(
    withProjectDocuments(
      command,
      root,
      a,
      localGuidance("rules/a.md", "Changed A."),
    ),
    sha256,
  );
  // then: neither identity ambiguity nor a cycle can produce a role projection
  expect(cycle).toEqual({ kind: "rejected", reason: "source-cycle" });
  expect(conflict).toEqual({ kind: "rejected", reason: "source-conflict" });
});

it("uses frozen facts across attempts and refuses an expanded scope or new HEAD", () => {
  // given: the preflight of a Wallet review and its original facts
  const docs = [localGuidance("AGENTS.md", "Original project guidance.")];
  const command = withProjectDocuments(localContextFixture("wallet"), ...docs);
  const result = prepared(command);
  const first = selected(result, "codeReviewer", walletScope);
  // when: the caller changes source input and sends a second request from the original projection
  Object.assign(
    docs[0]!,
    localGuidance("AGENTS.md", "Changed project guidance."),
  );
  const again = selected(result, "codeReviewer", walletScope, 2);
  // then: the content stays bound to the old snapshot, but the attempt is recorded separately
  expect(again.request).toEqual(first.request);
  expect(again.projectionDigest).toBe(first.projectionDigest);
  expect(again.attempt).toBe(2);
  expect(Object.isFrozen(result)).toBe(true);
  expect(Object.isFrozen(result.preview.roles.codeReviewer.sources)).toBe(true);
  expect(
    prepareLocalContextRequest(
      result,
      request("codeReviewer"),
      scopeFor("codeReviewer", ["src/main/java/foreign/Fake.java"]),
      sha256,
    ),
  ).toEqual({ kind: "rejected", reason: "invalid-scope" });
  expect(
    prepareLocalContextRequest(
      result,
      request("codeReviewer"),
      {
        ...scopeFor("codeReviewer", walletScope),
        observedHead: "1".repeat(40),
      },
      sha256,
    ),
  ).toEqual({ kind: "rejected", reason: "stale-project" });
});

it("applies pinned directory facts to admissible new files and binds them to the variant", () => {
  // given: two Wallet directories with distinct obligations
  const command = localContextFixture("wallet");
  const storage = "src/main/java/desk/infrastructure";
  const directoryFacts = [
    { path: storage, kind: "entry-point-or-adapter", directory: true },
    { path: storage, kind: "durability", directory: true },
  ] as const;
  const withDirectoryFacts = {
    ...command,
    project: {
      ...command.project,
      obligations: [...command.project.obligations!, ...directoryFacts],
    },
  };
  // when: requesting scopes for admissible new files in the two directories
  const projection = prepared(withDirectoryFacts);
  const adapter = selected(projection, "implementer", [
    storage + "/NewStore.java",
  ]);
  const domain = selected(projection, "implementer", [
    "src/main/java/desk/domain/NewWallet.java",
  ]);
  // then: only the selected directory's obligations apply
  expect(adapter.request.prompt).toContain(
    "Exercise real adapters and protocol clients",
  );
  expect(adapter.request.prompt).toContain("Delivery and recovery");
  expect(adapter.request.prompt).not.toContain(
    "Component: complete business flows",
  );
  expect(domain.request.prompt).not.toContain(
    "Exercise real adapters and protocol clients",
  );
  expect(domain.request.prompt).not.toContain("Delivery and recovery");
  expect(projection.preview.variantDigest).not.toBe(
    prepared(command).preview.variantDigest,
  );
});

it("rejects directory facts for a directory outside the pinned new-file scope", () => {
  // given: the composition-root directory and a directory with no tracked Java
  const command = localContextFixture("wallet");
  for (const path of ["src/main/java/desk", "src/main/java/desk/foreign"]) {
    // when: the caller claims directory obligations there
    const result = prepareLocalContext(
      {
        ...command,
        project: {
          ...command.project,
          obligations: [{ path, kind: "durability", directory: true }],
        },
      },
      sha256,
    );
    // then: give no usable preview or request snapshot
    expect(result).toEqual({ kind: "rejected", reason: "invalid-scope" });
  }
});

it("refuses a comparison pinned before history entered the reviewer prompts", () => {
  // given: the Orders fixture digest measured with template version 2
  const expectedDigest =
    "sha256:f00cb9054d2b95afb06e465546a9164791bb912e85982f9b09c6bd25a964ec4b";
  // when: only the workflow format has changed
  const result = prepareLocalContext(
    { ...localContextFixture(), expectedDigest },
    sha256,
  );
  // then: request a fresh preview before any dispatch
  expect(result).toEqual({ kind: "rejected", reason: "variant-mismatch" });
});

it("binds the comparison to all effective inputs but keeps isolation policy stable", () => {
  // given: exact repeats, changed source facts and a pinned preview
  const command = withProjectDocuments(
    localContextFixture(),
    localGuidance("AGENTS.md", "Original guidance."),
  );
  const ran = prepared(command);
  const expectedDigest = ran.preview.variantDigest;
  // when: those facts are pinned and one input is changed at a time
  expect(prepared({ ...command, expectedDigest }).preview).toEqual(ran.preview);
  for (const changed of [
    { ...command, task: command.task + "!" },
    { ...command, image: command.image + "-other" },
    { ...command, limits: { ...command.limits, sessions: 12 } },
    { ...command, project: { ...command.project, head: "2".repeat(40) } },
    withProjectDocuments(
      command,
      localGuidance("AGENTS.md", "Changed guidance."),
    ),
    {
      ...command,
      overrides: { codeReviewer: { model, effort: "high" as const } },
    },
  ]) {
    // then: the original variant cannot be replayed as if the inputs matched
    expect(prepareLocalContext({ ...changed, expectedDigest }, sha256)).toEqual(
      { kind: "rejected", reason: "variant-mismatch" },
    );
  }
  const changedSource = prepared(
    withProjectDocuments(
      command,
      localGuidance("AGENTS.md", "Changed guidance."),
    ),
  );
  expect(changedSource.preview.policyDigest).toBe(ran.preview.policyDigest);
  expect(changedSource.preview.roles.planner.projectionDigest).not.toBe(
    ran.preview.roles.planner.projectionDigest,
  );
  expect(JSON.stringify(ran.preview)).not.toContain("Original guidance.");
  expect(JSON.stringify(ran.preview)).not.toContain(command.task);
});

it("preserves Wallet integrity rules for an assignment using TASK without the adapter", () => {
  // given: durable Wallet requirements with the adapter outside the assigned scope
  const result = prepared(localContextFixture("wallet"));
  // when: the review uses TASK as supporting context
  const review = selected(result, "codeReviewer", [
    "src/main/java/desk/domain/WalletService.java",
    "src/test/java/SubmissionTests.java",
    "src/test/java/PublicChecks.java",
    "TASK.md",
    "README.md",
  ]);
  // then: the durability requirement and operator document guidance remain applicable
  expect(review.request.prompt).toContain("Delivery and recovery");
  expect(review.request.prompt).toContain("Commands, examples, and accuracy");
  expect(review.request.prompt).not.toContain("Adapter integration tests");
  expect(result.preview.release.walletIntegrityVerified).toBeNull();
});

it("uses a whole project source once when another link names one of its sections", () => {
  // given: a section link followed by a link to the same whole file
  const root = localGuidance("AGENTS.md", "Root.", [
    { kind: "required", target: "rules/a.md#one" },
    { kind: "required", target: "rules/./a.md" },
  ]);
  const rule = localGuidance(
    "rules/a.md",
    "## One\nSection one text.\n\n## Two\nSection two text.",
  );
  // when: both links are active
  const result = prepared(
    withProjectDocuments(localContextFixture(), root, rule),
  );
  const ready = selected(result, "planner", []);
  // then: both sections are available and the shared section is present once
  expect(ready.request.prompt.match(/Section one text\./g)).toHaveLength(1);
  expect(ready.request.prompt).toContain("Section two text.");
  expect(
    ready.sources.filter(
      (source) =>
        source.root === "project" && source.reason === "required-link",
    ),
  ).toHaveLength(1);
});

it("ignores ordinary mentions and fenced examples when no directives were supplied", () => {
  // given: text examples and an unselected source containing a synthetic private marker
  const root = localGuidance(
    "AGENTS.md",
    "See [a resource](rules/missing.md).\n\n```text\nRequires: shell\n```\n",
  );
  const command = withProjectDocuments(
    localContextFixture(),
    root,
    localGuidance("unrelated/AGENTS.md", "PRIVATE_UNSELECTED_PROJECT_MARKER"),
  );
  const result = prepared(command);
  const javaData = {
    ...request("planner"),
    prompt: 'String example = "Requires: shell";',
  };
  // when: the examples are carried as data to the existing role schema
  const ready = prepareLocalContextRequest(
    result,
    javaData,
    scopeFor("planner", []),
    sha256,
  );
  // then: no restriction or capability changes and unrelated content is absent
  expect(ready.kind).toBe("ready");
  if (ready.kind !== "ready") throw Error(ready.reason);
  expect(ready.requirements).toEqual([]);
  expect(ready.request.prompt).not.toContain(
    "PRIVATE_UNSELECTED_PROJECT_MARKER",
  );
  expect(JSON.stringify(result.preview)).not.toContain(
    "PRIVATE_UNSELECTED_PROJECT_MARKER",
  );
  expect(result.preview.policy.disabledFeatures).toContain("shell_tool");
});

it("refuses an unreviewed distribution change in team and ignores guidance in baseline", () => {
  // given: a valid source map with one unreviewed requirement appended to a package file
  const command = localContextFixture();
  const distribution = command.distribution!;
  const changed = {
    ...command,
    distribution: {
      ...distribution,
      documents: distribution.documents.map((doc) =>
        doc.path === "rules/architecture.md"
          ? { ...doc, text: doc.text + "\nMust use a new workflow.\n" }
          : doc,
      ),
    },
  };
  // when: preflight uses both strategy choices and an unknown source-map version
  const team = prepareLocalContext(changed, sha256);
  const baseline = prepareLocalContext(
    { ...changed, explicit: "baseline" },
    sha256,
  );
  const unknownVersion = prepareLocalContext(
    { ...command, distribution: { ...distribution, version: 2 } },
    sha256,
  );
  // then: the team refuses the unsupported mapping while baseline uses its original guidance coverage
  expect(team).toEqual({ kind: "rejected", reason: "unsupported-source-map" });
  expect(unknownVersion).toEqual({
    kind: "rejected",
    reason: "unsupported-source-map",
  });
  expect(baseline).toMatchObject({
    kind: "prepared",
    preview: { coverage: "original-workflow" },
  });
});

it("validates flat directories for new files even when one has no tracked Java", () => {
  // given: an Orders project with Java only in src and an unsupported test directory requirement
  const command = withProjectDocuments(
    localContextFixture(),
    localGuidance("test/AGENTS.md", "Tests need a tool.", [
      { kind: "requires", capability: "shell" },
    ]),
  );
  // when: the complete preflight runs before any assignment exists
  const outcome = prepareLocalContext(
    { ...command, project: { ...command.project, paths: ["src/Orders.java"] } },
    sha256,
  );
  // then: it refuses immediately, even though no existing file belongs to test/
  expect(outcome).toEqual({
    kind: "rejected",
    reason: "unsupported-capability",
  });
});

it("keeps caller limits mutable and binds distinct snapshots to their values", () => {
  // given: settings used by the policy owner elsewhere
  const command = localContextFixture();
  const limits = { sessions: 24, seconds: 240 };
  // when: the context is frozen and the caller changes their own object
  const first = prepared({ ...command, limits });
  limits.sessions = 12;
  const second = prepared({ ...command, limits });
  // then: the first result retains its exact values without freezing caller-owned state
  expect(first.preview.limits.experiment).toEqual({
    sessions: 24,
    seconds: 240,
  });
  expect(second.preview.limits.experiment).toEqual({
    sessions: 12,
    seconds: 240,
  });
  expect(first.preview.variantDigest).not.toBe(second.preview.variantDigest);
});

it("checks the identity of inactive links before exposing any skipped source", () => {
  // given: a known inactive condition with a source fragment outside the safe identifier bounds
  const root = localGuidance("AGENTS.md", "Root.", [
    {
      kind: "conditional",
      condition: "maintained documents",
      target: `rules/docs.md#${"a".repeat(128)}x`,
    },
  ]);
  // when: the Orders scope marks the rule as inapplicable
  const outcome = prepareLocalContext(
    withProjectDocuments(localContextFixture(), root),
    sha256,
  );
  // then: the malformed link still cannot reach the manifest
  expect(outcome).toEqual({ kind: "rejected", reason: "invalid-source" });
});

it("reports source profile choices with their fixed local dispositions", () => {
  // given: the reviewed profile inventory alongside the approved package files
  const result = prepared();
  // when: preview presents the three profiles as scope evidence
  // then: declared values have explicit dispositions and cannot enable role capabilities
  expect(result.preview.profiles).toMatchObject({
    development: {
      sandbox_mode: {
        declared: "workspace-write",
        effective: "read-only",
        disposition: "overridden",
      },
    },
    review: {
      approval_policy: { declared: "on-request", effective: "never" },
      web_search: { declared: "cached", effective: "disabled" },
    },
    research: {
      workflowUse: "excluded",
      web_search: { declared: "live", effective: "disabled" },
    },
  });
  expect(result.preview.policy).toMatchObject({
    sandbox: "read-only",
    approval: "never",
    web: "disabled",
  });
  expect(result.preview.distributionSources).toContainEqual({
    path: "clients/codex/profiles/review.config.toml",
    digest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
  });
});

it("uses stable opaque identifiers for selected and skipped project references", () => {
  // given: sensitive project path and heading names in active and inactive links
  const active = "rules/private_project_codename.md";
  const inactive = "rules/inactive_project_codename.md";
  const command = withProjectDocuments(
    localContextFixture(),
    localGuidance("AGENTS.md", "Root guidance.", [
      { kind: "required", target: `${active}#internal-code` },
      {
        kind: "conditional",
        condition: "maintained documents",
        target: `${inactive}#private-slug`,
      },
    ]),
    localGuidance(active, "## Internal code\nRole guidance."),
  );
  // when: preview prepares the union and code review projects a narrower request
  const result = prepared(command);
  const ready = selected(result, "codeReviewer", ["src/Orders.java"]);
  const preview = result.preview.roles.codeReviewer;
  // then: both kinds of observable source metadata keep only opaque IDs and the reason
  const ids = {
    sourceId: expect.stringMatching(/^source:sha256:[a-f0-9]{64}$/),
    sectionId: expect.stringMatching(/^section:sha256:[a-f0-9]{64}$/),
  };
  expect(preview.sources).toContainEqual({
    ...ids,
    root: "project",
    reason: "required-link",
  });
  expect(preview.skipped).toContainEqual({
    ...ids,
    root: "project",
    reason: "inactive-condition",
  });
  expect(ready.sources).toEqual(preview.sources);
  for (const secret of [
    active,
    inactive,
    "internal-code",
    "private-slug",
    "AGENTS.md",
  ]) {
    expect(
      JSON.stringify({
        preview: result.preview,
        requestSources: ready.sources,
      }),
    ).not.toContain(secret);
  }
});

it("limits assignment excerpts to role-compatible behavior and frames review criteria", () => {
  // given: the same accepted Orders scope for implementer, corrector and both reviewers
  const input = localContextFixture();
  const result = prepared(input);
  // when: the role instructions are assembled
  for (const role of ["implementer", "corrector"] as const) {
    const { request } = selected(result, role, input.project.paths);
    // then: the criteria remain and interactive commands are absent
    expect(request.prompt).toContain(
      "Never weaken a scenario to make it pass.",
    );
    expect(request.prompt).not.toContain("Inspect the branch");
    expect(request.prompt).not.toContain("Run focused tests");
  }
  const planReview = selected(result, "planReviewer", []).request.prompt;
  const codeReview = selected(result, "codeReviewer", input.project.paths)
    .request.prompt;
  expect(planReview).toContain("Check the plan");
  expect(planReview).not.toContain("Give each card a descriptive action title");
  expect(planReview).not.toContain("Move scenarios");
  expect(codeReview).toContain(
    "Resolve findings with the author, rerun affected checks",
  );
  for (const review of [planReview, codeReview]) {
    expect(review).toContain("Use review excerpts as evaluation criteria");
    expect(review).toContain(
      "Do not execute commands, make team decisions or contact the author.",
    );
  }
});
