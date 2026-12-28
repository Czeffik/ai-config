import { describe, expect, it } from "vitest";
import {
  type DemonstrationDecision,
  deliverLocal,
  type Ports,
} from "../../src/domain/local.js";
import { reviewSubject } from "../../src/domain/local-review-history.js";
import { assessReview } from "../../src/domain/local-review-policy.js";
import {
  analysis,
  author,
  contract,
  cleanReview,
  draft as planTurn,
  failing,
  implementation,
  localFixture,
  newTest,
  source,
  plan,
  requirement,
  tests,
} from "./local-fixture.js";
import {
  confirmSaveCount,
  finding,
  integrity,
  reply,
  report,
  reviewed,
  saveCountCriteria,
  walletSource,
  walletStarter,
  walletTest,
} from "./local-review-fixture.js";

const draft = {
  ...plan,
  tasks: [
    {
      ...plan.tasks[0]!,
      files: [...plan.tasks[0]!.files, ...plan.tasks[1]!.files],
    },
  ],
};
const change = {
  ...implementation,
  edits: [...implementation.edits, ...tests.edits],
};
const review = cleanReview;

const firstPass = [
  "analyst",
  "planner",
  "planReviewer",
  "approve",
  "implementer",
  "apply",
  "check",
  "codeReviewer",
];

describe("independent local review policy", () => {
  it("leaves the first clean one-task candidate ready after five role starts", async () => {
    // given: one approved task and a passing check
    const fixture = localFixture([
      analysis,
      planTurn(draft),
      review,
      change,
      review,
    ]);

    // when: delivering the candidate through the local workflow
    const result = await deliverLocal(requirement, fixture.ports);

    // then: only the required ordering of work and review took place
    expect(fixture.effects).toEqual(firstPass);
    expect(result).toMatchObject({ kind: "ready", inspectionReady: true });
    expect(Object.isFrozen(result)).toBe(true);
  });

  it("retains failed mandatory check evidence despite an empty independent review", async () => {
    // given: the same candidate and reviewer, with a failing assertion
    const fixture = localFixture(
      [analysis, planTurn(draft), review, change, review],
      {
        checks: [failing],
      },
    );

    // when: neither the initial review nor a later author supplies evidence of repair
    const result = await deliverLocal(requirement, fixture.ports);

    // then: the checked failure precludes inspection readiness
    expect(result).toMatchObject({
      kind: "stopped",
      inspectionReady: false,
      checks: [failing],
    });
    expect(fixture.effects).toEqual([...firstPass, "corrector"]);
    expect(fixture.batches).toHaveLength(1);
  });
});

const started = [analysis, planTurn(draft), review];
const written = [...started, change];
const deferred = (id: string) => ({
  id,
  decision: "deferred",
  risk: "The improvement remains open.",
  trigger: "Review it when the storage API changes.",
});
const zeroEdit = (responses: readonly object[]) => ({
  ...author,
  summary: "Respond using the checked candidate.",
  edits: [],
  responses,
});
const editTurn = (
  responses: readonly object[],
  content = "class Orders { int lookup() { return 7; } }",
) => ({
  ...author,
  summary: "Correct the implementation.",
  edits: [{ path: source, content }],
  responses,
});

describe("classification and dispositions on the checked candidate", () => {
  it("keeps generic portability advisory even under a must-fix label", async () => {
    // given: no named supported environment or missing coverage
    const fixture = localFixture([
      ...written,
      report([{ ...finding, basis: "portability", priority: "must-fix" }]),
    ]);

    // when: evaluating the reviewer report
    const result = await deliverLocal(requirement, fixture.ports);

    // then: the original claim remains accessible and buys no correction
    expect(result.kind).toBe("ready");
    expect(result.codeComments[0]).toMatchObject({
      priority: "nice-to-have",
      status: "open",
      pending: expect.any(String),
    });
    expect(result.codeComments[0]?.reports[0]?.finding.priority).toBe(
      "must-fix",
    );
    expect(fixture.effects).toEqual(firstPass);
  });

  it("takes one bounded response for a supported portability gap and preserves the independent integrity risk", async () => {
    // given: one supported platform gap and an independent risk disguised as a nitpick
    const portable = {
      ...finding,
      id: "portability",
      duplicateKey: "recover-linux",
      basis: "portability",
      support: {
        environment: "Linux ext4",
        gap: "Recovery after partial staging.",
      },
    };
    const fixture = localFixture([
      ...written,
      report([portable, integrity], {
        risks: ["Storage might fail after staging."],
      }),
      editTurn([reply(portable.id), reply(integrity.id, "declined")]),
      report([], {
        rechecks: [reviewed(portable.id), reviewed(integrity.id, "disputed")],
      }),
    ]);

    // when: the independent recheck confirms the portability fix but disputes integrity
    const result = await deliverLocal(requirement, fixture.ports);

    // then: the dispute needs the owner and the previously recorded risks survive omission
    expect(result.kind).toBe("stopped");
    expect(result.codeComments).toMatchObject([
      { priority: "should-fix", status: "resolved" },
      { priority: "must-fix", status: "decision" },
    ]);
    expect(result.outstandingDecisions.map(({ id }) => id)).toEqual([
      integrity.id,
    ]);
    expect(result.remainingRisks).toContain(
      "Storage might fail after staging.",
    );
    expect(fixture.effects).toEqual([
      ...firstPass,
      "corrector",
      "apply",
      "check",
      "codeReviewer",
    ]);
  });

  it("promotes a reported supported-environment gap that matches an explicit requirement", async () => {
    // given: the review downplays a required supported-environment condition
    const rule = draft.objective.mandatoryConstraints[0]!;
    const portable = {
      ...finding,
      rule,
      basis: "portability",
      priority: "nice-to-have",
      support: {
        environment: "Linux ext4",
        gap: "The existing failure assertion no longer runs.",
      },
    };
    const fixture = localFixture([
      ...written,
      report([portable]),
      zeroEdit([
        {
          id: portable.id,
          decision: "decision-requested",
          question: "Can this supported environment change?",
          impact: "The prior assertion would no longer run.",
        },
      ]),
    ]);

    // when: the author requests a consequential requirement change
    const result = await deliverLocal(requirement, fixture.ports);

    // then: no additional edit or review establishes a different contract
    expect(result.kind).toBe("stopped");
    expect(result.outstandingDecisions).toMatchObject([
      { priority: "must-fix", id: portable.id },
    ]);
    expect(fixture.effects).toEqual([...firstPass, "corrector"]);
  });

  it("confirms the present save count without editing it and independently rechecks a real fix", async () => {
    // given: one disproved claim and a different actual integrity risk
    const countTest = {
      path: newTest,
      content:
        "class OrdersLookupTest { void check(int saveCount) { assert saveCount == 1; } }",
    };
    const implementation = {
      ...change,
      edits: [change.edits[0], countTest],
      criteria: saveCountCriteria(newTest),
    };
    const fixture = localFixture([
      ...started,
      implementation,
      report([finding, integrity], {
        confirmations: [confirmSaveCount],
        rechecks: [reviewed(finding.id)],
      }),
      editTurn([reply(integrity.id)]),
      report([], { rechecks: [reviewed(integrity.id)] }),
    ]);

    // when: delivering the exact checked snapshots with independent rechecks
    const result = await deliverLocal(requirement, fixture.ports);

    // then: only the missing recovery case receives a correction
    expect(result.kind).toBe("ready");
    expect(result.codeComments[0]).toMatchObject({
      status: "resolved",
      responses: [
        {
          response: { id: finding.id, decision: "declined" },
          criterion: {
            evidenceRefs: { [newTest]: expect.stringMatching(/^content:/) },
          },
        },
      ],
    });
    expect(result.codeComments[1]).toMatchObject({
      status: "resolved",
      rechecks: [{ result: { id: integrity.id, decision: "resolved" } }],
    });
    expect(result.history.at(-2)?.subject.candidateRef).not.toBe(
      result.currentCandidateRef,
    );
    expect(result.lastVerifiedCandidateRef).toBe(result.currentCandidateRef);
    expect(fixture.effects).toEqual([
      ...firstPass,
      "corrector",
      "apply",
      "check",
      "codeReviewer",
    ]);
    expect(fixture.batches.at(-1)?.map(({ path }) => path)).toEqual([source]);
  });

  it("answers a genuinely new bounded improvement without writing or obtaining a redundant review", async () => {
    // given: a passing candidate with a should-fix and an unmatched optional idea
    const optional = {
      ...finding,
      id: "other",
      duplicateKey: "other",
      basis: "optional-value",
      priority: "nice-to-have",
    };
    const fixture = localFixture([
      ...written,
      report([finding, optional]),
      zeroEdit([reply(finding.id, "declined"), deferred(optional.id)]),
    ]);

    // when: the existing corrector answers both comments without an edit
    const result = await deliverLocal(requirement, fixture.ports);

    // then: dispositions are attributable and no empty batch reaches the workspace
    expect(result.kind).toBe("ready");
    expect(result.codeComments.map(({ status }) => status)).toEqual([
      "resolved",
      "deferred",
    ]);
    expect(fixture.effects).toEqual([...firstPass, "corrector"]);
    expect(fixture.batches).toHaveLength(1);
  });

  it("records explicit cosmetic criteria and leaves unmatched advice pending without a second call", async () => {
    // given: fresh independent confirmation of the author’s applicable cosmetic criterion
    const cosmetic = {
      ...finding,
      id: "rename",
      duplicateKey: "rename",
      location: source,
      basis: "cosmetic",
      priority: "must-fix",
    };
    const optional = {
      ...finding,
      id: "extra",
      duplicateKey: "extra",
      basis: "optional-value",
      priority: "nice-to-have",
    };
    const fixture = localFixture([
      ...written,
      report([cosmetic, optional], {
        confirmations: [
          {
            id: cosmetic.id,
            criterionId: "later-style",
            authorAttemptId: "implementer.lookup",
            evidence: "This is an isolated cosmetic rename in the source.",
          },
        ],
      }),
    ]);

    // when: evaluating the findings
    const result = await deliverLocal(requirement, fixture.ports);

    // then: the matched deferral is attributable and the unmatched idea stays visible
    expect(result.kind).toBe("ready");
    expect(result.codeComments).toMatchObject([
      {
        status: "deferred",
        responses: [
          {
            criterion: { value: { id: "later-style" } },
            response: { trigger: expect.any(String) },
          },
        ],
      },
      { status: "open", pending: expect.any(String), responses: [] },
    ]);
    expect(fixture.effects).toEqual(firstPass);
  });

  it.each([
    ["partial", []],
    ["duplicate", [reply(integrity.id), reply(integrity.id)]],
    ["foreign", [reply(integrity.id), reply("unknown")]],
  ] as const)(
    "rejects a %s response batch before edits",
    async (description, responses) => {
      // given: an integrity risk and optional advice are both outstanding
      const optional = { ...finding, basis: "optional-value" };
      const fixture = localFixture([
        ...written,
        report([integrity, optional]),
        editTurn(responses),
      ]);

      // when: the author fails to answer exactly those canonical IDs
      const result = await deliverLocal(requirement, fixture.ports);

      // then: the initial candidate remains the only written batch
      expect(result.summary, description).toContain(
        "invalid review responses or criteria",
      );
      expect(fixture.effects).toEqual([...firstPass, "corrector"]);
      expect(fixture.batches).toHaveLength(1);
    },
  );

  it("requests an independent recheck of a zero-edit material claim on the same candidate", async () => {
    // given: the author disputes a material finding using contrary evidence
    const fixture = localFixture([
      ...written,
      report([integrity]),
      zeroEdit([reply(integrity.id, "declined")]),
      report([], { rechecks: [reviewed(integrity.id)] }),
    ]);

    // when: a different role independently resolves the material claim on that candidate
    const result = await deliverLocal(requirement, fixture.ports);

    // then: the exact checked candidate is reused without an empty write or duplicated check
    expect(result.kind).toBe("ready");
    expect(fixture.effects).toEqual([
      ...firstPass,
      "corrector",
      "codeReviewer",
    ]);
    expect(
      result.history.slice(-2).map(({ subject }) => subject.candidateRef),
    ).toEqual([result.currentCandidateRef, result.currentCandidateRef]);
    expect(result.codeComments[0]?.status).toBe("resolved");
  });

  it("merges a repeated alias and keeps the material obligation open without a fresh recheck", async () => {
    // given: a decline and a repeated finding under a new ID with an omitted recheck
    const fixture = localFixture([
      ...written,
      report([integrity]),
      zeroEdit([reply(integrity.id, "declined")]),
      report([{ ...integrity, id: "same-risk" }]),
    ]);

    // when: the independent recheck supplies no evidence of improvement
    const result = await deliverLocal(requirement, fixture.ports);

    // then: an empty review never closes the original obligation or resets its ID
    expect(result.kind).toBe("stopped");
    expect(result.codeComments[0]).toMatchObject({
      id: integrity.id,
      aliases: [integrity.id, "same-risk"],
      status: "open",
    });
    expect(result.codeComments[0]?.reports).toHaveLength(2);
    expect(result.codeComments[0]?.responses).toHaveLength(1);
    expect(result.budget?.unchanged).toEqual([integrity.id]);
    expect(result.history.at(-2)?.comments[0]?.aliases).toEqual([integrity.id]);
    expect(fixture.effects.at(-1)).toBe("codeReviewer");
  });

  it.each([
    "reshaped identity",
    "incompatible rule",
    "blank evidence",
    "missing evidence",
    "self-review",
  ])("fails safely on %s", async (problem) => {
    // given: a reviewer supplies ambiguous, structurally invalid or unsubstantiated evidence
    const invalid =
      problem === "reshaped identity"
        ? report([
            integrity,
            { ...integrity, id: "alias", rule: "A different rule." },
          ])
        : problem === "incompatible rule"
          ? report([
              integrity,
              {
                ...integrity,
                id: "alias",
                priority: "should-fix",
                basis: "bounded-harm",
              },
            ])
          : problem === "blank evidence"
            ? report([{ ...integrity, evidence: " " }])
            : problem === "missing evidence"
              ? report([{ ...integrity, evidence: null }])
              : report([{ ...finding, location: newTest }], {
                  confirmations: [
                    {
                      ...confirmSaveCount,
                      authorAttemptId: "codeReviewer.candidate-1",
                    },
                  ],
                });
    const fixture = localFixture([
      ...started,
      { ...change, criteria: saveCountCriteria(newTest) },
      invalid,
    ]);

    // when: evaluating the checked candidate
    const result = await deliverLocal(requirement, fixture.ports);

    // then: no unsupported closure or additional model work results
    expect(result.kind).toBe("stopped");
    expect(result.inspectionReady).toBe(false);
    expect(fixture.effects).toEqual(firstPass);
    if (problem === "missing evidence")
      expect(result.outstandingDecisions[0]?.pending).toContain(
        "Evidence is missing",
      );
  });
});

describe("author provenance and current review evidence", () => {
  it.each(["new writer", "changed dependency", "conflicting criteria"])(
    "rejects stale authorship after %s",
    async (scenario) => {
      // given: both tasks can change the test or its evidence contract
      const laterPath = scenario === "changed dependency" ? contract : newTest;
      const tasks = [
        draft.tasks[0]!,
        {
          ...draft.tasks[0]!,
          id: "later",
          files: [laterPath],
          contextFiles: [],
          dependsOn: ["lookup"],
        },
      ];
      const known = saveCountCriteria(newTest, [newTest, contract]);
      const conflicting = { ...known.at(-1)!, id: "other-criterion" };
      const initial = {
        ...change,
        criteria:
          scenario === "conflicting criteria" ? [...known, conflicting] : known,
      };
      const later = {
        ...author,
        summary: "Change the evidence subject",
        edits: [{ path: laterPath, content: "class Changed {}" }],
      };
      const fixture = localFixture([
        analysis,
        planTurn({
          ...draft,
          tasks:
            scenario === "conflicting criteria" ? tasks.slice(0, 1) : tasks,
        }),
        review,
        initial,
        ...(scenario === "conflicting criteria" ? [] : [later]),
        report([finding], { confirmations: [confirmSaveCount] }),
      ]);

      // when: independence is claimed for a criterion that no longer uniquely applies
      const result = await deliverLocal(requirement, fixture.ports);

      // then: history cannot use the claimed confirmation to close the comment
      expect(result.summary).toContain("inconsistent and needs clarification");
      expect(result.kind).toBe("stopped");
      expect(fixture.effects.at(-1)).toBe("codeReviewer");
    },
  );

  it.each([false, true])(
    "rechecks an already resolved material ID on a changed candidate (regression %s)",
    async (regression) => {
      // given: the first correction addresses one of two material issues
      const other = {
        ...integrity,
        id: "other",
        duplicateKey: "other",
        location: source,
      };
      const firstImprovement = "class Orders { int lookup() { return 7; } }";
      const fixture = localFixture([
        ...written,
        report([integrity, other]),
        editTurn(
          [reply(integrity.id), reply(other.id, "declined")],
          firstImprovement,
        ),
        report([], {
          rechecks: [
            reviewed(integrity.id),
            { ...reviewed(other.id, "open"), verification: firstImprovement },
          ],
        }),
        editTurn(
          [reply(other.id)],
          "class Orders { int lookup() { return 8; } }",
        ),
        report([], {
          rechecks: [
            reviewed(integrity.id, regression ? "regressed" : "resolved"),
            reviewed(other.id),
          ],
        }),
      ]);

      // when: a new candidate receives fresh verification of both obligations
      const result = await deliverLocal(requirement, fixture.ports);

      // then: a regression reopens its stable ID and successful fresh evidence keeps it closed
      expect(result.kind).toBe(regression ? "stopped" : "ready");
      expect(result.codeComments.map(({ status }) => status)).toEqual([
        regression ? "open" : "resolved",
        "resolved",
      ]);
      expect(result.codeComments[0]?.rechecks).toHaveLength(2);
      if (regression)
        expect(result.budget).toMatchObject({
          regressions: [integrity.id],
          reasons: expect.arrayContaining(["regression", "code-limit"]),
        });
    },
  );
});

describe("Wallet plan milestones", () => {
  const replay = {
    ...integrity,
    id: "replay",
    duplicateKey: "reuse-request",
    milestone: "plan",
    location: walletTest,
    issue: "The plan misses the replay case after a lost response.",
  };
  const refund = {
    ...integrity,
    id: "refund",
    duplicateKey: "opening-credit",
    milestone: "plan",
    location: walletSource,
    issue: "An impossible refund can over-credit the Wallet.",
  };
  const release = {
    ...finding,
    id: "release",
    duplicateKey: "release-audit",
    basis: "requirement",
    milestone: "release",
    rule: "Production rollout requires an audit trace.",
    milestoneReason: "The audit trace is required for release.",
  };
  const declaration = {
    duplicateKey: release.duplicateKey,
    rule: release.rule,
    reason: release.milestoneReason,
  };
  const demo = "Demonstrate offline replay in a disposable Wallet.";
  const wallet = {
    ...draft,
    tasks: [
      {
        ...draft.tasks[0]!,
        files: [walletSource, walletTest],
        contextFiles: ["TASK.md"],
      },
    ],
  };

  it("keeps a new impossible-refund finding open after independently resolving replay", async () => {
    // given: the real starter and supplied findings from two independent plan rounds
    const files = walletStarter();
    const revised = {
      ...wallet,
      tests: [
        ...wallet.tests,
        "Verify retry after a lost response saves only once.",
      ],
    };
    const fixture = localFixture(
      [
        analysis,
        planTurn(wallet),
        report([replay]),
        planTurn(revised, { responses: [reply(replay.id)] }),
        report([refund], { rechecks: [reviewed(replay.id)] }),
      ],
      { files },
    );

    // when: the only authorized plan revision has been independently reviewed
    const result = await deliverLocal(files["TASK.md"]!, fixture.ports);

    // then: replay is resolved, the later risk blocks approval and nothing is edited
    expect(result.kind).toBe("stopped");
    expect(result.planComments).toMatchObject([
      { id: replay.id, status: "resolved" },
      { id: refund.id, status: "open" },
    ]);
    expect(fixture.effects).toEqual([
      "analyst",
      "planner",
      "planReviewer",
      "planner",
      "planReviewer",
    ]);
    expect(fixture.requests.at(-1)?.prompt).toContain("class WalletService");
  });

  it.each([
    "ordinary",
    "demonstration",
    "record failure",
    "unsafe demonstration",
    "late condition",
  ])("binds Wallet release exclusions to %s", async (choice) => {
    // given: a proposed offline demonstration with an explicitly reviewed release-only gap
    const files = walletStarter();
    const conditional = {
      ...wallet,
      releaseOnly: [declaration],
      demonstration: demo,
    };
    const code = {
      ...author,
      summary: "Synthetic candidate",
      edits: [
        {
          path: walletSource,
          content: `${files[walletSource]}\n// synthetic candidate`,
        },
        { path: walletTest, content: "class SubmissionTests {}" },
      ],
    };
    const late = {
      ...release,
      id: "late",
      duplicateKey: "additional-release-rule",
      rule: "A later mandatory requirement.",
    };
    const fixture = localFixture(
      [
        analysis,
        planTurn(conditional),
        report(
          choice === "unsafe demonstration" ? [release, refund] : [release],
        ),
        ...(choice === "unsafe demonstration"
          ? [
              planTurn(conditional, {
                responses: [deferred(release.id), reply(refund.id, "declined")],
              }),
              report([refund]),
            ]
          : []),
        code,
        choice === "late condition" ? report([late]) : review,
        ...(choice === "late condition"
          ? [
              zeroEdit([
                {
                  id: late.id,
                  decision: "decision-requested",
                  question: "Is the new condition authorized?",
                  impact: "Release scope would change.",
                },
              ]),
            ]
          : []),
      ],
      { files },
    );
    const records: DemonstrationDecision[] = [];
    const approve: Ports["approve"] = async (plan, presentation) => {
      await fixture.ports.approve(plan);
      if (choice === "ordinary") return true;
      return {
        choice: "demonstration",
        planRef: presentation.planRef,
        baselineRef: presentation.baselineRef,
        exclusions: presentation.releaseOnly,
        responses: [],
      };
    };

    // when: the simulated approval port returns a selection
    const result = await deliverLocal(files["TASK.md"]!, {
      ...fixture.ports,
      approve,
      recordDemonstration: (decision) => {
        fixture.effects.push("record");
        if (choice === "record failure")
          throw Error("Synthetic record failure.");
        records.push(decision);
      },
    });

    // then: only a recorded, safe, exact selection reaches implementation
    expect(result.kind).toBe(choice === "demonstration" ? "ready" : "stopped");
    expect(result.releaseRequirements.status).toBe("blocked");
    expect(records).toHaveLength(
      choice === "demonstration" || choice === "late condition" ? 1 : 0,
    );
    if (records[0]) {
      expect(records[0]).toMatchObject({
        scope: demo,
        exclusions: [declaration],
        plan: conditional,
      });
      expect(fixture.effects.indexOf("record")).toBeLessThan(
        fixture.effects.indexOf("apply"),
      );
    } else {
      expect(fixture.batches).toEqual([]);
    }
    if (choice === "unsafe demonstration")
      expect(fixture.effects).not.toContain("approve");
  });

  it.each([false, true])(
    "awaits private demonstration decision persistence before writes (rejects %s)",
    async (rejects) => {
      // given: a reviewed demonstration and a recorder that has not finished
      const files = walletStarter();
      const conditional = {
        ...wallet,
        releaseOnly: [declaration],
        demonstration: demo,
      };
      const implementation = {
        ...author,
        summary: "Synthetic implementation",
        edits: [
          { path: walletSource, content: `${files[walletSource]}\n// changed` },
          { path: walletTest, content: "class SubmissionTests {}" },
        ],
      };
      const fixture = localFixture(
        [
          analysis,
          planTurn(conditional),
          report([release]),
          implementation,
          review,
        ],
        { files },
      );
      let entered!: () => void;
      let complete!: () => void;
      let fail!: (error: Error) => void;
      const recording = new Promise<void>((resolve, reject) => {
        complete = resolve;
        fail = reject;
      });
      const began = new Promise<void>((resolve) => {
        entered = resolve;
      });

      // when: the operator selects the exact reviewed scope and recording remains pending
      const running = deliverLocal(files["TASK.md"]!, {
        ...fixture.ports,
        approve: async (plan, presentation) => {
          await fixture.ports.approve(plan);
          return {
            choice: "demonstration",
            planRef: presentation.planRef,
            baselineRef: presentation.baselineRef,
            exclusions: presentation.releaseOnly,
            responses: [],
          };
        },
        recordDemonstration: async () => {
          fixture.effects.push("record started");
          entered();
          await recording;
          fixture.effects.push("record completed");
        },
      });
      await began;
      const effectsWhilePending = [...fixture.effects];
      if (rejects) fail(Error("Synthetic save rejection."));
      else complete();
      const result = await running;

      // then: implementation starts only once the decision is saved and receives the permitted obligations
      expect(effectsWhilePending).toEqual([
        "analyst",
        "planner",
        "planReviewer",
        "approve",
        "record started",
      ]);
      expect(result.kind).toBe(rejects ? "stopped" : "ready");
      expect(fixture.effects).toEqual(
        rejects
          ? effectsWhilePending
          : [
              ...effectsWhilePending,
              "record completed",
              "implementer",
              "apply",
              "check",
              "codeReviewer",
            ],
      );
      if (!rejects) {
        const request = fixture.requests.find(
          ({ role }) => role === "implementer",
        )!;
        const inputs = JSON.parse(
          request.prompt.slice(request.prompt.indexOf("\n\n") + 2),
        );
        expect(inputs).toMatchObject({
          authorizedDemonstration: { scope: demo, exclusions: [declaration] },
          planObligations: [{ id: release.id }],
          readOnlyFiles: { "TASK.md": files["TASK.md"] },
        });
        expect(Object.keys(inputs.readOnlyFiles)).toEqual(["TASK.md"]);
      }
    },
  );
});

describe("plan and verification handoff", () => {
  it("retains an unchanged plan after the planner answers its only bounded improvement", async () => {
    // given: a reviewed plan with a concrete advisory concern
    const fixture = localFixture(
      [
        analysis,
        planTurn(draft),
        report([finding]),
        planTurn(draft, { responses: [reply(finding.id, "declined")] }),
      ],
      { approve: false },
    );

    // when: the planner answers using the exact reviewed plan
    const result = await deliverLocal(requirement, fixture.ports);

    // then: review and approval each apply to the existing plan snapshot
    expect(result.summary).toBe("The reviewed plan was declined.");
    expect(result.planComments).toMatchObject([
      { responses: [{ response: { decision: "declined" } }] },
    ]);
    expect(fixture.effects).toEqual([
      "analyst",
      "planner",
      "planReviewer",
      "planner",
      "approve",
    ]);
  });

  it("preserves prepared author evidence after an uncertain correction write", async () => {
    // given: a verified, passing candidate and a bounded improvement under consideration
    const fixture = localFixture([
      ...written,
      report([finding]),
      editTurn([reply(finding.id)]),
    ]);

    // when: the workspace adapter interrupts the second write
    const result = await deliverLocal(requirement, {
      ...fixture.ports,
      apply: (edits) => {
        if (fixture.batches.length) throw Error("Synthetic interrupted write.");
        fixture.ports.apply(edits);
      },
    });

    // then: history preserves the last verified snapshot and unconfirmed response
    expect(result).toMatchObject({
      kind: "stopped",
      currentCandidateRef: null,
      lastVerifiedCandidateRef: expect.stringMatching(/^candidate:/),
      codeComments: [
        {
          responses: [{ candidateRef: null, response: { decision: "fixed" } }],
        },
      ],
    });
    expect(fixture.effects).toEqual([...firstPass, "corrector"]);
  });

  it("reports explicit check evidence separately from readiness and release", async () => {
    // given: the check port supplies exact flow evidence and review reports a material risk
    const demonstrated = {
      goal: draft.objective.observableSuccess,
      evidence: "Observed the order returned in the synthetic check.",
    };
    const fixture = localFixture(
      [...written, report([{ ...integrity, evidence: null }])],
      { checks: [{ passed: true, output: "Passed.", demonstrated }] },
    );

    // when: determining readiness from both sources
    const result = await deliverLocal(requirement, fixture.ports);

    // then: the independent material decision blocks readiness even with flow evidence
    expect(result).toMatchObject({
      kind: "stopped",
      inspectionReady: false,
      demonstratedFlow: {
        evidence: demonstrated.evidence,
        candidateRef: result.currentCandidateRef,
      },
      releaseRequirements: { status: "unverified" },
    });
    expect(fixture.effects).toEqual(firstPass);
  });
});

describe("supplied in-memory review history", () => {
  it("rejects missing rounds, omitted obligations and a self-review while accepting an exact snapshot", async () => {
    // given: an initial planning review with a material finding
    const fixture = localFixture([
      analysis,
      planTurn(draft),
      report([integrity]),
    ]);
    const result = await deliverLocal(requirement, fixture.ports);
    const round = result.history[0]!;
    const subject = await reviewSubject(
      "plan",
      2,
      round.subject.baselineRef,
      round.subject.candidateRef,
      null,
      {
        attemptId: "planReviewer.plan-2",
        role: "planReviewer",
        status: "completed",
        usageKnown: null,
      },
    );
    const facts = {
      subject,
      prior: structuredClone(round.comments),
      history: [round],
      review,
      authors: [],
      currentEvidence: {},
      mandatoryRules: [],
    };

    // when: supplying alternative histories for the next exact reviewed draft
    const accepted = assessReview(facts);

    // then: valid history keeps the unresolved ID and incomplete or contradictory history fails closed
    expect(accepted?.comments[0]).toMatchObject({
      id: integrity.id,
      status: "open",
    });
    for (const alteration of [
      { status: "resolved", pending: null },
      { material: false, priority: "nitpick" },
      {
        responses: [
          {
            author: "operator",
            candidateRef: subject.candidateRef,
            response: reply(integrity.id, "declined"),
          },
        ],
      },
    ]) {
      const invalid = [
        { ...round.comments[0]!, ...alteration },
      ] as typeof facts.prior;
      expect(assessReview({ ...facts, prior: invalid })).toBeNull();
    }
    expect(assessReview({ ...facts, prior: [] })).toBeNull();
    expect(assessReview({ ...facts, history: [] })).toBeNull();
    expect(
      assessReview({
        ...facts,
        subject: {
          ...subject,
          attempt: { ...subject.attempt, role: "planner" },
        },
      }),
    ).toBeNull();
  });
});

describe("correction evidence custody", () => {
  it.each([
    ["diff", false],
    ["files", false],
    ["diff", true],
    ["files", true],
  ] as const)(
    "stops on %s drift when a corrector returns (edits %s)",
    async (drift, writes) => {
      // given: an independently verified candidate with a bounded improvement
      const demonstrated = {
        goal: draft.objective.observableSuccess,
        evidence: "Observed the order in the synthetic check.",
      };
      const correction = writes
        ? editTurn([reply(finding.id)])
        : zeroEdit([reply(finding.id, "declined")]);
      const fixture = localFixture(
        [...written, report([finding]), correction],
        { checks: [{ passed: true, output: "Passed.", demonstrated }] },
      );
      let changed = false;

      // when: the checked files or Git diff change during the correction call
      const result = await deliverLocal(requirement, {
        ...fixture.ports,
        ask: async (request) => {
          const answer = await fixture.ports.ask(request);
          if (request.role === "corrector") changed = true;
          return answer;
        },
        read: () =>
          changed && drift === "files"
            ? { ...fixture.ports.read(), [source]: "class ExternalChange {}" }
            : fixture.ports.read(),
        diff: () =>
          changed && drift === "diff"
            ? `${fixture.ports.diff()}\nExternal diff change`
            : fixture.ports.diff(),
      });

      // then: earlier verified evidence is retained as history and this candidate is no longer current
      expect(result).toMatchObject({
        kind: "stopped",
        inspectionReady: false,
        currentCandidateRef: null,
        demonstratedFlow: null,
        lastVerifiedCandidateRef: expect.stringMatching(/^candidate:/),
      });
      expect(fixture.effects).toEqual([...firstPass, "corrector"]);
      expect(fixture.batches).toHaveLength(1);
    },
  );

  it.each([
    ["assertion", false],
    ["dependency", false],
    ["assertion", true],
  ] as const)(
    "asks the corrector about stale save-count evidence after the %s changes (reported regression %s)",
    async (changedFile, regressed) => {
      // given: an author-owned save assertion, a cited dependency and a separate integrity obligation
      const scoped = {
        ...draft,
        tasks: [
          {
            ...draft.tasks[0]!,
            files: [...draft.tasks[0]!.files, contract],
            contextFiles: ["README.md"],
          },
        ],
      };
      const countTest = {
        path: newTest,
        content:
          "class OrdersLookupTest { void check(int saveCount) { assert saveCount == 1; } }",
      };
      const dependencies = [newTest, contract];
      const implement = {
        ...change,
        edits: [change.edits[0], countTest],
        criteria: saveCountCriteria(newTest, dependencies),
      };
      const correction = editTurn([reply(integrity.id)]);
      const fixture = localFixture([
        analysis,
        planTurn(scoped),
        review,
        implement,
        report([finding, integrity], {
          confirmations: [confirmSaveCount],
          rechecks: [reviewed(finding.id)],
        }),
        {
          ...correction,
          edits: [
            ...correction.edits,
            {
              path: changedFile === "assertion" ? newTest : contract,
              content: "class Replacement {}",
            },
          ],
        },
        report(
          regressed
            ? [
                {
                  ...finding,
                  evidence: "The new test no longer checks saveCount==1.",
                },
              ]
            : [],
          {
            rechecks: regressed
              ? [reviewed(integrity.id), reviewed(finding.id, "regressed")]
              : [reviewed(integrity.id)],
          },
        ),
        zeroEdit([deferred(finding.id)]),
      ]);

      // when: the correction invalidates the first response and the corrector answers the reopened issue
      const result = await deliverLocal(requirement, fixture.ports);

      // then: the original response remains tied to its candidate and one available correction gives the current disposition
      const before = result.history.at(-2)!;
      const after = result.history.at(-1)!;
      expect(before.comments[0]).toMatchObject({ status: "resolved" });
      expect(after.comments[0]).toMatchObject({
        status: "open",
        awaitingAuthorResponse: true,
        pending: regressed
          ? expect.any(String)
          : expect.stringMatching(/criterion/i),
        responses: [{ candidateRef: before.subject.candidateRef }],
      });
      expect(result.kind).toBe("ready");
      expect(result.codeComments[0]).toMatchObject({
        status: "deferred",
        awaitingAuthorResponse: false,
        responses: [
          { candidateRef: before.subject.candidateRef },
          {
            candidateRef: after.subject.candidateRef,
            response: { decision: "deferred" },
          },
        ],
      });
      expect(result.codeComments[1]).toMatchObject({ status: "resolved" });
      expect(fixture.effects).toEqual([
        ...firstPass,
        "corrector",
        "apply",
        "check",
        "codeReviewer",
        "corrector",
      ]);
    },
  );

  it("keeps the existing answer when a review repeats the same bounded evidence", async () => {
    // given: an author makes an edit and answers a bounded finding
    const fixture = localFixture([
      ...written,
      report([finding]),
      editTurn([reply(finding.id)]),
      report([{ ...finding, id: "save-count-alias" }]),
    ]);

    // when: the next review repeats the same evidence under a new ID
    const result = await deliverLocal(requirement, fixture.ports);

    // then: the canonical finding keeps its response and no additional corrector starts
    expect(result.kind).toBe("ready");
    expect(result.codeComments[0]).toMatchObject({
      aliases: [finding.id, "save-count-alias"],
      responses: [{ candidateRef: result.currentCandidateRef }],
    });
    expect(fixture.effects).toEqual([
      ...firstPass,
      "corrector",
      "apply",
      "check",
      "codeReviewer",
    ]);
  });

  it.each(["fixed", "declined"])(
    "stops on a failing check after every material claim is %s and independently closed",
    async (decision) => {
      // given: every reported issue gets a response and a fresh independent recheck while the mandatory check fails
      const other = {
        ...integrity,
        id: "other-integrity",
        duplicateKey: "other-integrity",
      };
      const replies = [
        reply(integrity.id, decision),
        reply(other.id, decision),
      ];
      const wrote = decision === "fixed";
      const fixture = localFixture(
        [
          ...written,
          report([integrity, other]),
          wrote ? editTurn(replies) : zeroEdit(replies),
          report([], {
            rechecks: [reviewed(integrity.id), reviewed(other.id)],
          }),
        ],
        { checks: [failing, failing] },
      );

      // when: neither the author nor the reviewer changes the failed check observation
      const result = await deliverLocal(requirement, fixture.ports);

      // then: all findings can be closed while the check still prevents readiness
      expect(result).toMatchObject({
        kind: "stopped",
        inspectionReady: false,
        checks: wrote ? [failing, failing] : [failing],
      });
      expect(result.summary).toContain("The required check failed");
      expect(result.codeComments.map(({ status }) => status)).toEqual([
        "resolved",
        "resolved",
      ]);
      expect(fixture.effects).toEqual([
        ...firstPass,
        "corrector",
        ...(wrote ? ["apply", "check"] : []),
        "codeReviewer",
      ]);
    },
  );
});

it("uses the same priority and evidence definitions for every author and reviewer", async () => {
  // given: a bounded improvement that reaches the corrector
  const fixture = localFixture([
    ...written,
    report([finding]),
    zeroEdit([reply(finding.id, "declined")]),
  ]);

  // when: collecting the supplied role instructions
  await deliverLocal(requirement, fixture.ports);

  // then: all relevant roles use the same definitions without needing external context
  const requests = fixture.requests.filter(({ role }) => role !== "analyst");
  expect(requests.map(({ role }) => role)).toEqual([
    "planner",
    "planReviewer",
    "implementer",
    "codeReviewer",
    "corrector",
  ]);
  for (const request of requests) {
    expect(request.prompt, request.role).toContain(
      "should-fix for concrete value with bounded harm",
    );
    expect(request.prompt, request.role).toContain(
      "observed failure, credible risk, or question",
    );
  }
});
