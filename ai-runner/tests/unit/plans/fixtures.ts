export function planningQuestion() {
  const state = {
    runId: "run",
    repository: "/repo",
    head: "a".repeat(40),
    owner: "owner",
    revision: 0,
    history: [],
    questions: [],
  };
  return {
    action: "ask",
    command: {
      state,
      operator: "owner",
      at: "2026-01-01T00:00:00Z",
      digest: () => "a".repeat(64),
      questionId: "q",
      consequence: "scope",
      recommendation: "A",
    },
    expectedStateVersion: 0,
    eventId: "event",
    authority: { actor: "owner", proofId: "session" },
  };
}
