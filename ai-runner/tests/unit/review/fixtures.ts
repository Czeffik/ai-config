export function finding(overrides: Record<string, unknown> = {}) {
  return {
    id: "f1",
    duplicateKey: "same issue",
    origin: "first",
    scope: "card",
    location: "file:1",
    severity: "major",
    priority: "must-fix",
    rule: "rule",
    trigger: "trigger",
    impact: "impact",
    evidence: "evidence",
    reproduction: "steps",
    resolution: "fix",
    ...overrides,
  };
}
export function review(findings: unknown[]) {
  return {
    reviewId: "r1",
    reviewer: "reviewer",
    ref: "ref",
    tree: "tree",
    findings,
  };
}
export function port(overrides: Record<string, unknown> = {}) {
  const state = {
    assignment: {
      worker: "worker",
      reviewer: "reviewer",
      ref: "ref",
      tree: "tree",
      scope: "card",
    },
    recorded: false,
    correction: {
      worker: "worker",
      reviewer: "other",
      originalTree: "old",
      newTree: "new",
      requiredIds: ["f1"],
    },
    correctionRecorded: false,
    requirementChanged: false,
    boundReview: true,
    boundCorrection: true,
    ...overrides,
  };
  return {
    reviewSubmissionBound: () => state.boundReview as boolean,
    correctionSubmissionBound: () => state.boundCorrection as boolean,
    reviewAssignment: () =>
      state.assignment as {
        worker: string;
        reviewer: string;
        ref: string;
        tree: string;
        scope: string;
      } | null,
    reviewRecorded: () => state.recorded as boolean,
    correctionAssignment: () =>
      state.correction as {
        worker: string;
        reviewer: string;
        originalTree: string;
        newTree: string;
        requiredIds: string[];
      } | null,
    correctionRecorded: () => state.correctionRecorded as boolean,
    requirementChanged: () => state.requirementChanged as boolean,
  };
}

export function correction() {
  return {
    correctionId: "c1",
    worker: "worker",
    tree: "new",
    responses: [{ id: "f1", decision: "fixed", evidence: "patch" }],
    recheck: {
      reviewer: "other",
      tree: "new",
      findings: [{ id: "f1", decision: "resolved", evidence: "verified" }],
    },
  };
}
export function dispute() {
  return {
    correctionId: "c1",
    worker: "worker",
    tree: "old",
    responses: [{ id: "f1", decision: "disputed", evidence: "reason" }],
  };
}
