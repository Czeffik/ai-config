import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cliWorkspace } from "./workspace.js";
import type {
  Plan,
  Request,
} from "../../../src/domain/local-feature-delivery.js";
import type { TestContext } from "vitest";

const paths = ["src/Counter.java", "test/CounterTest.java"];
export function counterFeature({ onTestFinished }: TestContext) {
  const f = cliWorkspace();
  onTestFinished(f.dispose);
  for (const dir of ["src", "test"]) mkdirSync(join(f.repository, dir));
  const source = "class Counter { int value() { return 1; } }\n";
  const test =
    "class CounterTest { public static void main(String[] args) { assert new Counter().value()==1; } }\n";
  writeFileSync(join(f.repository, paths[0]!), source);
  writeFileSync(join(f.repository, paths[1]!), test);
  f.git("add", "src", "test");
  f.git("commit", "-m", "Exercise a counter and its assertion main");
  const plan: Plan = {
    goal: "Support amounts",
    solution: "Add the supplied amount",
    acceptanceCriteria: ["Add positive amounts"],
    tasks: [
      {
        id: "amount",
        summary: "Add an amount to support larger count changes",
        files: paths,
        contextFiles: [],
        dependsOn: [],
      },
    ],
    tests: ["Run CounterTest"],
  };
  const edits = [
    {
      path: paths[0]!,
      content: source.replace(
        "class Counter {",
        "class Counter { int add(int n) { return value()+n; }",
      ),
    },
    {
      path: paths[1]!,
      content: test.replace("==1;", "==1; assert new Counter().add(3)==4;"),
    },
  ];
  const responses = {
    analyst: { summary: "Counter and CounterTest" },
    planner: plan,
    planReviewer: { findings: [], risks: [] },
    implementer: { summary: "Added an amount and checked the result", edits },
    codeReviewer: { findings: [], risks: [] },
    corrector: null,
  };
  const read = (file: string) => readFileSync(join(f.repository, file));
  const primary = () => ({
    head: f.git("rev-parse", "HEAD"),
    main: f.git("rev-parse", "main"),
    ref: f.git("symbolic-ref", "HEAD"),
    index: read(".git/index"),
    files: [...paths, "README.md"].map(read),
    extras: f.git("ls-files", "--others"),
  });
  const input = {
    gitAuthorized: true,
    home: f.store,
    repository: f.repository,
    task: "Support adding an amount",
    image: process.env.AI_RUNNER_LOCAL_JDK ?? "sha256:" + "a".repeat(64),
    type: "feature",
    description: "add-amount",
  };
  return {
    ...f,
    input,
    primary,
    plan,
    edits,
    ask: async ({ role }: Request) => responses[role],
  };
}
