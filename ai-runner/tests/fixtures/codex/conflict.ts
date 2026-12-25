// A distinct test schema makes sure the SDK uses the application-provided schema.
export const conflictSchema = {
  title: "Synthetic conflict wire contract",
  type: "object",
  properties: { result: { type: "object" } },
  required: ["result"],
  additionalProperties: false,
};

export function conflictResult(
  kind: "proposal" | "question",
  binding: {
    planRef: string;
    previewId: string;
    assignmentId: string;
    attemptId: string;
    taskHead: string;
  },
) {
  const common = {
    version: 1,
    source: "resolve-conflict",
    binding: { ...binding, base: "b".repeat(40), mainTip: "c".repeat(40) },
    rationale: "Synthetic conflict context",
    mainCommits: ["c".repeat(40)],
  };
  return kind === "proposal"
    ? {
        ...common,
        kind,
        compatibility: "compatible",
        edits: [
          { path: "scope.txt", operation: "replace", content: "proposed edit" },
        ],
      }
    : {
        ...common,
        kind,
        reason: "insufficient-evidence",
        question: "Which behavior should win?",
        consequence: "The result changes.",
        recommendation: "Retain the task behavior.",
      };
}
