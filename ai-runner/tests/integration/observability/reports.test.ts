import { expect, it } from "vitest";
import {
  privateReport,
  serializePrivateReport,
  type ReportSnapshot,
} from "../../../src/interfaces/reports/private-report.js";
import {
  identity,
  observation,
  record,
  reportKey,
} from "../../fixtures/observability/accounting.js";

const sessionId = "private-session";
const correction = {
  ...identity,
  assignmentId: "private-correction",
  attemptId: "private-follow-up",
  segmentId: "private-follow-up-segment",
  role: "correction" as const,
};
const review = {
  firstPass: "blocked",
  corrections: 1,
  confirmed: ["private-finding"],
  rejected: [],
  escaped: [{ id: "private-unconfirmed", independentlyObserved: false }],
  roleUsage: [],
  prevention: [
    {
      findingId: "private-finding",
      scenario: "private-scenario-body",
      before: "private-failing-proof",
      after: "private-passing-proof",
      kind: "defect",
    },
    {
      findingId: "private-unconfirmed",
      scenario: "private-unsupported-claim",
      before: "unchecked",
      after: "unchecked",
      kind: "risk",
    },
  ],
};
const snapshot: ReportSnapshot = {
  expected: [
    { identity, sessionId },
    { identity: correction, sessionId: "private-second-session" },
  ],
  observations: [
    {
      ...observation,
      unexpected: { text: "private-token-body" },
    } as typeof observation,
    observation,
  ],
  records: [
    {
      ...record,
      durations: {
        ...record.durations,
        description: "private-fake-measurement",
      },
    } as typeof record,
  ],
  attempts: [
    { identity, result: "completed", retry: false, followUpTo: null },
    {
      identity: correction,
      result: "failed",
      retry: true,
      followUpTo: identity.attemptId,
    },
  ],
  reviews: [{ identity, facts: review }],
  historical: [
    {
      identity,
      trace: {
        model: "gpt-6.2-sol",
        turns: 1,
        delegated: false,
        input: 100,
        cachedInput: 20,
        output: 10,
        cacheWriteInput: 0,
      },
    },
  ],
};

it("exports selected private session, card, role and run evidence while preserving coverage and uncertainty", async () => {
  // given: a replayed receipt and a known correction with missing usage
  const reader = { read: async () => snapshot };
  // when: the private report is projected across overlapping selections
  const session = await privateReport(
    { kind: "session", runId: identity.runId, sessionId },
    reader,
    reportKey,
  );
  const card = await privateReport(
    { kind: "card", runId: identity.runId, cardId: identity.scopeId },
    reader,
    reportKey,
  );
  const role = await privateReport(
    { kind: "role", runId: identity.runId, role: "implementer" },
    reader,
    reportKey,
  );
  const run = await privateReport(
    { kind: "run", runId: identity.runId },
    reader,
    reportKey,
  );
  const inventory = await privateReport(
    { kind: "inventory", runIds: [identity.runId, "missing-run"] },
    reader,
    reportKey,
  );

  // then: exact charges, known partial charges and historical estimates remain distinct
  expect(session).toMatchObject({
    kind: "reported",
    version: 1,
    totals: {
      chargeUsd: "3",
      contextHighWater: null,
      input: 100,
      queue: 10,
      model: 90,
      operatorEffort: null,
      historicalEstimates: [{ knownUsd: "0.000262", asOf: "2026-12-13" }],
    },
    coverage: { expectedSegments: 1, observedSegments: 1 },
  });
  expect(role).toMatchObject({ totals: { chargeUsd: "3" } });
  expect(card).toMatchObject({
    totals: { chargeUsd: null, knownChargeUsd: "3" },
    coverage: { expectedSegments: 2, observedSegments: 1 },
    outcomes: { failed: 1, retries: 1, corrections: 1 },
    attempts: expect.arrayContaining([
      expect.objectContaining({
        result: "failed",
        followUpTo: expect.stringMatching(/^[a-f0-9]{32}$/),
      }),
    ]),
    reviews: [
      expect.objectContaining({
        firstPass: "blocked",
        confirmed: [expect.stringMatching(/^[a-f0-9]{32}$/)],
        escaped: [],
        prevented: [
          expect.objectContaining({
            kind: "defect",
            evidence: [
              expect.objectContaining({
                before: expect.stringMatching(/^[a-f0-9]{32}$/),
                after: expect.stringMatching(/^[a-f0-9]{32}$/),
              }),
            ],
          }),
        ],
      }),
    ],
  });
  expect(run).toMatchObject({ totals: { chargeUsd: null } });
  expect(inventory).toMatchObject({
    comparison: { status: "inconclusive" },
    coverage: { missingRuns: 1 },
    totals: { chargeUsd: null, knownChargeUsd: "3" },
  });
  expect(serializePrivateReport(card)).not.toMatch(
    /private-|unchecked|prompt|rawDiff/,
  );

  // and: fabricated invalid counts or comparison authority do not produce a charge
  expect(
    await privateReport(
      { kind: "run", runId: identity.runId },
      {
        read: async () => ({
          ...snapshot,
          observations: [observation, { ...observation, chargeUsd: "9" }],
        }),
      },
      reportKey,
    ),
  ).toMatchObject({ kind: "rejected" });
});

it("reports and exports independently reconciled team billing and deduplicated review observations", async () => {
  // given: one independently projected team reconciliation and a replayed review
  const snapshotWithTeam = {
    ...snapshot,
    reviews: [...snapshot.reviews, ...snapshot.reviews],
    team: [
      {
        runId: identity.runId,
        summary: {
          kind: "reported" as const,
          allInUsd: "5",
          planningUsd: "2",
          executionUsd: "3",
          knownExecutionUsd: "3",
          coordinationUsd: "0",
          setupUsd: "0",
          manualUsd: "0",
          approvalToAcceptanceUsd: "3",
          raw: "PRIVATE_TEAM_SOURCE",
        },
      },
    ],
  };

  // when: the owner reads the run and separately reads the implementer role
  const reader = { read: async () => snapshotWithTeam };
  const run = await privateReport(
    { kind: "run", runId: identity.runId },
    reader,
    reportKey,
  );
  const roleReport = await privateReport(
    { kind: "role", runId: identity.runId, role: "implementer" },
    reader,
    reportKey,
  );

  // then: the full run includes the team subtotal once, with only allowlisted fields
  expect(run).toMatchObject({
    team: [
      {
        runId: expect.stringMatching(/^[a-f0-9]{32}$/),
        allInUsd: "5",
        planningUsd: "2",
        executionUsd: "3",
        knownExecutionUsd: "3",
      },
    ],
  });
  expect(run).toHaveProperty("reviews", [
    expect.objectContaining({ firstPass: "blocked" }),
  ]);
  expect(roleReport).toHaveProperty("team", []);
  expect(serializePrivateReport(run)).not.toContain("PRIVATE_TEAM_SOURCE");
});

it("bases comparable inventory results on independently verified acceptance, charge and gate evidence", async () => {
  // given: a declared accepted run and its independently verifiable price and gates
  const proof = {
    command: {
      expectedRunIds: [identity.runId],
      runs: [
        {
          id: identity.runId,
          status: "accepted" as const,
          chargeUsd: "3",
          receiptId: "private-charge",
          acceptedHead: "private-head",
          verified: true,
          ownerAccepted: true,
        },
      ],
      equalGates: true,
    },
    evidence: {
      acceptance: () => true,
      charge: () => true,
      comparableGates: () => true,
    },
  };
  const selection = { kind: "inventory", runIds: [identity.runId] };

  // when: the same accounting snapshot has or lacks verified comparable gates
  const comparable = await privateReport(
    selection,
    { read: async () => ({ ...snapshot, comparison: proof }) },
    reportKey,
  );
  const incomparable = await privateReport(
    selection,
    {
      read: async () => ({
        ...snapshot,
        comparison: {
          ...proof,
          evidence: { ...proof.evidence, comparableGates: () => false },
        },
      }),
    },
    reportKey,
  );

  // then: the acceptance cost is separate from the comparable-gate conclusion
  expect(comparable).toMatchObject({
    comparison: {
      status: "comparable",
      chargeUsd: "3",
      accepted: 1,
      costPerAcceptanceUsd: "3",
    },
  });
  expect(incomparable).toMatchObject({
    comparison: { status: "inconclusive", chargeUsd: "3" },
  });
  expect(serializePrivateReport(comparable)).not.toMatch(
    /private-head|private-charge/,
  );
});

it("retains a failed unmetered attempt and its retry link alongside observed usage", async () => {
  // given: a failed attempt with no usage identity and a reported retry on the same card
  const { segmentId: _segment, ...first } = {
    ...identity,
    attemptId: "unmetered",
    assignmentId: "unmetered-assignment",
  };
  const failed = {
    identity: first,
    result: "failed" as const,
    retry: false,
    followUpTo: null,
  };
  const retry = {
    identity,
    result: "completed" as const,
    retry: true,
    followUpTo: first.attemptId,
  };
  const report = await privateReport(
    { kind: "card", runId: identity.runId, cardId: identity.scopeId },
    {
      read: async () => ({
        ...snapshot,
        expected: [{ identity, sessionId }],
        attempts: [failed, retry],
      }),
    },
    reportKey,
  );

  // then: the independent roster keeps the failure, link and coverage gap with the known USD 3
  expect(report).toMatchObject({
    coverage: { attemptsWithoutSegments: 1 },
    outcomes: { failed: 1, retries: 1 },
    totals: { chargeUsd: null, knownChargeUsd: "3" },
    roles: [expect.objectContaining({ chargeUsd: null, knownChargeUsd: "3" })],
    attempts: [
      expect.objectContaining({
        result: "failed",
        identity: expect.objectContaining({
          attemptId: expect.stringMatching(/^[a-f0-9]{32}$/),
        }),
      }),
      expect.objectContaining({
        result: "completed",
        followUpTo: expect.stringMatching(/^[a-f0-9]{32}$/),
      }),
    ],
  });
  if (report.kind !== "reported") throw Error("Expected an authorized report");
  const failedRecord = report.attempts.find(
    ({ result }) => result === "failed",
  );
  expect(report.attempts.find(({ retry }) => retry)?.followUpTo).toBe(
    failedRecord?.identity.attemptId,
  );
});

it("rejects malformed roster enumerations before projecting any content", async () => {
  // given: an unmetered attempt carrying secret text in each public enum
  const invalidAttempt = {
    identity: {
      ...identity,
      scope: "SECRET_SCOPE",
      role: "SECRET_ROLE",
      attemptId: "unmetered",
    },
    result: "failed" as const,
    retry: false,
    followUpTo: null,
  };

  // when: the private reader receives malformed facts for the requested run
  const result = await privateReport(
    { kind: "run", runId: identity.runId },
    {
      read: async () =>
        ({
          ...snapshot,
          attempts: [...snapshot.attempts, invalidAttempt],
        }) as unknown as ReportSnapshot,
    },
    reportKey,
  );

  // then: there is no report body containing those strings
  expect(result).toEqual({ version: 1, kind: "rejected" });
});

it("rejects a review whose attempted join points to another role or card", async () => {
  // given: a trustworthy roster and a review that reuses its attempt identifiers from elsewhere
  for (const edit of [
    { scopeId: "different-card" },
    { role: "reviewer" as const },
  ]) {
    const reviews = [{ identity: { ...identity, ...edit }, facts: review }];
    // when and then: the selected card cannot export the foreign review
    const result = await privateReport(
      { kind: "card", runId: identity.runId, cardId: identity.scopeId },
      { read: async () => ({ ...snapshot, reviews }) },
      reportKey,
    );
    expect(result).toEqual({ version: 1, kind: "rejected" });
  }
});

it("detects copied receipt ownership before each report narrows its segment selection", async () => {
  // given: two independently expected sessions on different cards with a copied receipt
  const other = {
    ...identity,
    scopeId: "other-card",
    role: "reviewer" as const,
    assignmentId: "other-assignment",
    attemptId: "other-attempt",
    segmentId: "other-segment",
  };
  const expected = [
    ...snapshot.expected,
    { identity: other, sessionId: "other-session" },
  ];
  const selections = [
    { kind: "run", runId: identity.runId },
    { kind: "inventory", runIds: [identity.runId] },
    { kind: "card", runId: identity.runId, cardId: identity.scopeId },
    { kind: "card", runId: identity.runId, cardId: other.scopeId },
    { kind: "session", runId: identity.runId, sessionId },
    { kind: "session", runId: identity.runId, sessionId: "other-session" },
    { kind: "role", runId: identity.runId, role: identity.role },
    { kind: "role", runId: identity.runId, role: other.role },
  ];

  // when: both stored orders are read at every supported scope
  const copied = { ...observation, identity: other };
  const outcomes = await Promise.all(
    [
      [observation, copied],
      [copied, observation],
    ].flatMap((observations) =>
      selections.map((selection) =>
        privateReport(
          selection,
          { read: async () => ({ ...snapshot, expected, observations }) },
          reportKey,
        ),
      ),
    ),
  );

  // then: no scope can claim the conflicted charge or expose the other identity
  expect(outcomes).toEqual(
    selections.concat(selections).map(() => ({ version: 1, kind: "rejected" })),
  );
});

it("keeps a selected charge independent of unrelated receipt conflicts and undeclared copies", async () => {
  // given: three declared cards, two share a different disputed receipt, and a copy has no trusted segment inventory
  const foreign = {
    ...identity,
    scopeId: "foreign-card",
    assignmentId: "foreign-assignment",
    attemptId: "foreign-attempt",
    segmentId: "foreign-segment",
  };
  const disputed = {
    ...foreign,
    scopeId: "disputed-card",
    assignmentId: "disputed-assignment",
    attemptId: "disputed-attempt",
    segmentId: "disputed-segment",
  };
  const unbound = {
    ...foreign,
    scopeId: "unbound-card",
    assignmentId: "unbound-assignment",
    attemptId: "unbound-attempt",
    segmentId: "unbound-segment",
  };
  const expected = [
    { identity, sessionId },
    { identity: foreign, sessionId: "foreign-session" },
    { identity: foreign, sessionId: "unrelated-contested-session" },
    { identity: disputed, sessionId: "disputed-session" },
  ];
  const observations = [
    observation,
    { ...observation, chargeUsd: "3.000" },
    { ...observation, identity: unbound },
    { ...observation, identity: foreign, receiptId: "other-receipt" },
    { ...observation, identity: disputed, receiptId: "other-receipt" },
  ];

  // when: the owner reads the selected card
  const result = await privateReport(
    { kind: "card", runId: identity.runId, cardId: identity.scopeId },
    {
      read: async () => ({
        ...snapshot,
        expected,
        observations,
        attempts: [snapshot.attempts[0]!],
      }),
    },
    reportKey,
  );

  // then: the selected charge and scope remain independent
  expect(result).toMatchObject({
    kind: "reported",
    totals: { chargeUsd: "3", knownChargeUsd: "3" },
  });
  expect(serializePrivateReport(result)).not.toMatch(
    /unbound|foreign|disputed|other-receipt/,
  );
});

it("retains card and role rollups for independently recorded attempts without usage segments", async () => {
  // given: a failure for another card and role with no expected metering segment
  const { segmentId: _segment, ...failed } = {
    ...identity,
    scopeId: "unmetered-card",
    role: "reviewer" as const,
    attemptId: "unmetered-attempt",
    assignmentId: "unmetered-assignment",
  };
  const expected = [{ identity, sessionId }];
  const attempts = [
    ...snapshot.attempts,
    {
      identity: failed,
      result: "failed" as const,
      retry: false,
      followUpTo: null,
    },
  ];
  const reader = { read: async () => ({ ...snapshot, expected, attempts }) };

  // when: the owner reads the full run and the unmetered role
  const run = await privateReport(
    { kind: "run", runId: identity.runId },
    reader,
    reportKey,
  );
  const reviewer = await privateReport(
    { kind: "role", runId: identity.runId, role: "reviewer" },
    reader,
    reportKey,
  );

  // then: the independent roster contributes groups with unknown usage
  expect(run).toMatchObject({
    scopes: expect.arrayContaining([
      expect.objectContaining({
        key: expect.stringContaining("card"),
        chargeUsd: null,
        knownChargeUsd: null,
      }),
    ]),
    roles: expect.arrayContaining([
      expect.objectContaining({
        key: expect.stringContaining("reviewer"),
        chargeUsd: null,
        knownChargeUsd: null,
      }),
    ]),
  });
  expect(reviewer).toMatchObject({
    roles: [expect.objectContaining({ chargeUsd: null, input: null })],
    outcomes: { failed: 1 },
    coverage: { attemptsWithoutSegments: 1 },
  });
});

it("resolves one session owner per segment before producing session or wider totals", async () => {
  // given: two session declarations claim the same exact segment and receipt
  const alternate = "alternate-session";
  const expected = [
    { identity, sessionId },
    { identity, sessionId: alternate },
  ];
  const reading = {
    ...snapshot,
    expected,
    observations: [observation],
    attempts: [],
  };
  const selections = [
    { kind: "run", runId: identity.runId },
    { kind: "session", runId: identity.runId, sessionId },
    { kind: "session", runId: identity.runId, sessionId: alternate },
    { kind: "card", runId: identity.runId, cardId: identity.scopeId },
    { kind: "role", runId: identity.runId, role: identity.role },
  ];

  // when and then: the colliding declaration fails closed in every affected cut
  for (const selection of selections) {
    expect(
      await privateReport(selection, { read: async () => reading }, reportKey),
    ).toEqual({ version: 1, kind: "rejected" });
  }

  // and: replaying the identical declaration and receipt is idempotent
  const identical = {
    ...reading,
    expected: [expected[0]!, expected[0]!],
    observations: [observation, observation],
  };
  expect(
    await privateReport(
      selections[0],
      { read: async () => identical },
      reportKey,
    ),
  ).toMatchObject({
    kind: "reported",
    totals: { chargeUsd: "3" },
    coverage: { expectedSegments: 1, observedSegments: 1 },
  });
});

it("validates roster session links against all declared segments of the selected attempt", async () => {
  // given: one attempt uses two distinct sessions and independently reports its status through the second
  const sessionB = "session-b";
  const second = { ...identity, segmentId: "second-segment" };
  const expected = [
    { identity, sessionId },
    { identity: second, sessionId: sessionB },
  ];
  const observations = [
    observation,
    {
      ...observation,
      identity: second,
      receiptId: "second-receipt",
      chargeUsd: "2",
    },
  ];
  const attempts = [
    {
      identity,
      sessionId: sessionB,
      result: "failed" as const,
      retry: false,
      followUpTo: null,
    },
  ];
  const joined = { ...snapshot, expected, observations, attempts };
  const session = (value: string) => ({
    kind: "session",
    runId: identity.runId,
    sessionId: value,
  });

  // when and then: each session shows its own charge and the attempt outcome
  for (const [selection, chargeUsd] of [
    [session(sessionId), "3"],
    [session(sessionB), "2"],
    [{ kind: "run", runId: identity.runId }, "5"],
  ] as const) {
    expect(
      await privateReport(selection, { read: async () => joined }, reportKey),
    ).toMatchObject({
      kind: "reported",
      totals: { chargeUsd },
      outcomes: { failed: 1 },
    });
  }

  // and: the same roster pointer is ambiguous once its claimed session has no declaration
  const contradicting = {
    ...joined,
    expected: [expected[0]!],
    observations: [observation],
  };
  for (const selection of [
    session(sessionId),
    session(sessionB),
    { kind: "run", runId: identity.runId },
  ]) {
    expect(
      await privateReport(
        selection,
        { read: async () => contradicting },
        reportKey,
      ),
    ).toEqual({ version: 1, kind: "rejected" });
  }
});
