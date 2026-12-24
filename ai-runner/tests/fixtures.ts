export function validProfile() {
  return {
    version: 1,
    policyVersion: "1",
    runtimeVersion: "1",
    id: "profile-1",
    target: {
      repository: "/fixture/repo",
      branch: "task",
      mainTip: "a".repeat(40),
    },
    identity: {
      operator: "operator-1",
      gitName: "Fixture",
      gitEmail: "fixture@example.test",
    },
    roles: {
      implementer: {
        provider: "openai",
        client: "codex",
        model: "fixture",
        effort: "high",
      },
      reviewer: {
        provider: "openai",
        client: "codex",
        model: "fixture",
        effort: "high",
      },
    },
    limits: {
      sessions: 7,
      corrections: 1,
      notificationAttempts: 2,
      conflictAttempts: 1,
      timeoutSeconds: 30,
      outputBytes: 1024,
      processes: 2,
      budgetUsd: "5",
    },
    consumers: { candidate: 1, usage: 0, review: 1, worktree: 0 },
    allowedFiles: ["src/**"],
    checker: {
      digest: "sha256:" + "a".repeat(64),
      imageId: "sha256:" + "b".repeat(64),
    },
    cards: [{ id: "card-1", allowedFiles: ["src/**"] }],
    checks: [
      {
        name: "npm-test",
        argv: ["npm", "test"],
        assertions: [
          "exit-zero",
          {
            kind: "file-sha256",
            path: "result.txt",
            digest: "sha256:" + "c".repeat(64),
          },
        ],
        recipeId: "card-check",
        scope: "card",
        cardId: "card-1",
      },
      {
        name: "npm-test",
        argv: ["npm", "test"],
        assertions: [
          "exit-zero",
          {
            kind: "file-sha256",
            path: "result.txt",
            digest: "sha256:" + "c".repeat(64),
          },
        ],
        recipeId: "stage-check",
        scope: "stage",
      },
    ],
    sync: { policy: "merge-pinned-main", conflictRole: "implementer" },
  };
}
