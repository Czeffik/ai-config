import {
  startTask,
  validateProject,
  type ProjectTask,
} from "../../src/domain/project-task.js";
const exampleStep = {
  id: "A",
  title: "Handle input",
  files: ["input.ts"],
  dependsOn: [],
  approach: "Decode conservatively",
  tests: "Check valid and invalid input",
};
export const exampleDraft = {
  summary: "Decode input",
  criteria: ["Keep valid input"],
  questions: [],
  steps: [exampleStep],
};
export const step = {
  ...exampleStep,
  scope: [{ files: exampleStep.files, subjects: ["code" as const] }],
};
export const draft = { ...exampleDraft, steps: [step] };
export const review = {
  summary: "Considered edge cases",
  blocking: [],
  risks: [],
};
export const edit = {
  guidanceIssue: null,
  summary: "Changed input",
  checks: ["test"],
};
export const choice = { model: "test", effort: "high" } as const;
export const team = {
  planner: choice,
  implementer: choice,
  planReviewer: choice,
  codeReviewer: choice,
  corrector: choice,
  detailPlanner: choice,
  finalReviewer: choice,
  testDrafter: choice,
  subjectDrafter: choice,
};
export const environment = {
  image:
    "sha256:29c7aa180e2d0ab6a8ef00deb96ecd625ba76b061016b5bb52e314e60b72906a",
  suites: [
    {
      id: "test",
      probe: ["/usr/local/bin/node", "-e", "process.stdout.write('ok')"],
      input: "",
      commandDigest:
        "sha256:2689367b205c16ce32ed4200942b8b8b1e262dfc70d9bc9fbc77c49699a4f1df",
      expectedDigest:
        "sha256:2689367b205c16ce32ed4200942b8b8b1e262dfc70d9bc9fbc77c49699a4f1df",
    },
  ],
};
export function plannedTask(overrides: Partial<ProjectTask> = {}): ProjectTask {
  const project = validateProject({ environment, checks: [["npm", "test"]] })!;
  const task = startTask({
    launcher: {
      revision: "c".repeat(40),
      digest: "sha256:" + "d".repeat(64),
      path: "config/models.json",
    },
    id: "a".repeat(12),
    repo: "/repo",
    base: "b".repeat(40),
    request: "Decode",
    team,
    project,
    created: 1,
  });
  return {
    ...task,
    phase: "reviewed",
    guidanceDigest: "instructions",
    ref: "ref",
    plan: draft,
    review,
    ...overrides,
  };
}
