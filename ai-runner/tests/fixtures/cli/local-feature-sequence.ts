import { cpSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "vitest";
import type {
  Edit,
  Plan,
  Request,
  Review,
} from "../../../src/domain/local-feature-delivery.js";
import { counterFeature } from "./local-feature.js";
import { cliWorkspace } from "./workspace.js";

const walletProject = new URL(
  "../../../../tests/evals/cases/projects/java/project/",
  import.meta.url,
);

export const cleanReview: Review = { findings: [], risks: [] };

type Increment = Readonly<{
  id: string;
  summary: string;
  edits: readonly Edit[];
  checkOutput: string;
}>;

function sequence(first: Increment, second: Increment, plan: Plan) {
  return {
    increments: [first, second] as const,
    plan: {
      ...plan,
      tasks: [first, second].map(({ id, summary, edits }, index) => ({
        id,
        summary,
        files: edits.map(({ path }) => path),
        contextFiles: [],
        dependsOn: index === 0 ? [] : [first.id],
      })),
    } satisfies Plan,
  };
}

function observe(f: ReturnType<typeof cliWorkspace>) {
  const read = (file: string) => readFileSync(join(f.repository, file));
  return {
    primary: () => ({
      head: f.git("rev-parse", "HEAD"),
      main: f.git("rev-parse", "main"),
      branch: f.git("symbolic-ref", "HEAD"),
      index: read(".git/index"),
      files: Object.fromEntries(
        f
          .git("ls-files", "-z")
          .split("\0")
          .filter(Boolean)
          .map((path) => [path, read(path)]),
      ),
      extras: f.git("ls-files", "--others"),
    }),
    worktree: (ref: string) => {
      const match = f
        .git("worktree", "list", "--porcelain")
        .split("\n\n")
        .map((entry) => entry.split("\n"))
        .find((lines) => lines.includes("branch " + ref));
      if (!match) throw Error("No worktree for " + ref);
      return match[0]!.slice("worktree ".length);
    },
  };
}

export function counterSequence(context: TestContext) {
  const f = counterFeature(context);
  const first: Increment = {
    id: "amount",
    summary: f.plan.tasks[0]!.summary,
    edits: f.edits,
    checkOutput: "Running CounterTest",
  };
  const second: Increment = {
    id: "minimum",
    summary: "Compare the increased count with a minimum",
    edits: [
      {
        path: "src/Minimum.java",
        content:
          "class Minimum { boolean met(Counter counter, int amount, int minimum) { return counter.add(amount) >= minimum; } }\n",
      },
      {
        path: "test/MinimumTest.java",
        content: `class MinimumTest {
  public static void main(String[] args) {
    var minimum = new Minimum();
    assert minimum.met(new Counter(), 3, 4);
    assert !minimum.met(new Counter(), 3, 5);
  }
}
`,
      },
    ],
    checkOutput: "Running MinimumTest",
  };
  return {
    ...f,
    ...observe(f),
    ...sequence(first, second, {
      ...f.plan,
      goal: "Compare an increased count with a minimum",
      acceptanceCriteria: [
        "Add the supplied amount",
        "Accept equality with the minimum",
      ],
      tests: ["Run CounterTest", "Run MinimumTest"],
    }),
  };
}

export function walletSequence(context: TestContext) {
  const f = cliWorkspace();
  context.onTestFinished(f.dispose);
  cpSync(walletProject, f.repository, { recursive: true });
  f.git("add", ".");
  f.git("commit", "-m", "Set up the Wallet project and public checks");

  const wallet = "src/main/java/desk/domain/Wallet.java";
  const submission = "src/test/java/SubmissionTests.java";
  const source = readFileSync(join(f.repository, wallet), "utf8");
  const submissionMain = (assertions: string, marker: string) =>
    `import desk.domain.*;

public class SubmissionTests {
    public static void main(String[] args) {
        ${assertions}
        System.out.println("${marker}");
    }
}
`;
  const credit = "assert new Wallet(37).credited(5).cents() == 42;";
  const first: Increment = {
    id: "credit",
    summary: "Add immutable wallet credit arithmetic",
    edits: [
      {
        path: wallet,
        content: source.replace(
          "    public Wallet {",
          `    public Wallet credited(int amount) {
        return new Wallet(Math.addExact(cents, amount));
    }

    public Wallet {`,
        ),
      },
      {
        path: submission,
        content: submissionMain(credit, "Wallet credit assertions passed"),
      },
    ],
    checkOutput: "Wallet credit assertions passed",
  };
  const second: Increment = {
    id: "minimum",
    summary: "Compare the credited wallet with a minimum balance",
    edits: [
      {
        path: "src/main/java/desk/domain/Minimum.java",
        content: `package desk.domain;

public final class Minimum {
    public static boolean met(Wallet wallet, int credit, int minimum) {
        return wallet.credited(credit).cents() >= minimum;
    }
}
`,
      },
      {
        path: submission,
        content: submissionMain(
          `${credit}
        assert Minimum.met(new Wallet(37), 5, 42);
        assert !Minimum.met(new Wallet(37), 5, 43);`,
          "Wallet minimum assertions passed",
        ),
      },
    ],
    checkOutput: "Wallet minimum assertions passed",
  };
  return {
    ...f,
    ...observe(f),
    input: {
      gitAuthorized: true,
      home: f.store,
      repository: f.repository,
      task: "Support credit and minimum balance calculations",
      image: process.env.AI_RUNNER_LOCAL_JDK ?? "sha256:" + "a".repeat(64),
      type: "feature",
      description: "compare-credited-balance",
    },
    ...sequence(first, second, {
      goal: "Compare the credited wallet with a minimum balance",
      solution:
        "Add credit calculation and use the new method in the comparison",
      acceptanceCriteria: [
        "Keep existing public behavior",
        "Accept equality with the minimum",
      ],
      tasks: [],
      tests: ["Run PublicChecks and SubmissionTests"],
    }),
  };
}

export function independentCounter(f: ReturnType<typeof counterSequence>) {
  const task = {
    id: "subtract",
    summary: "Subtract an amount from the current count",
    files: f.plan.tasks[0]!.files,
    contextFiles: [],
    dependsOn: [],
  };
  const read = (path: string) => readFileSync(join(f.repository, path), "utf8");
  const [source, test] = task.files;
  const increment: Increment = {
    id: task.id,
    summary: task.summary,
    edits: [
      {
        path: source!,
        content: read(source!).replace(
          "class Counter {",
          "class Counter { int subtract(int amount) { return value()-amount; }",
        ),
      },
      {
        path: test!,
        content: read(test!).replace(
          "==1;",
          "==1; assert new Counter().subtract(1)==0;",
        ),
      },
    ],
    checkOutput: "Running CounterTest",
  };
  const home = join(dirname(f.store), "second", "v2");
  mkdirSync(dirname(home), { mode: 0o700 });
  return {
    input: { ...f.input, task: task.summary, home },
    plan: {
      goal: "Subtract an amount from the count",
      solution: "Add subtraction to Counter",
      acceptanceCriteria: ["Subtract the supplied amount"],
      tasks: [task],
      tests: ["Run CounterTest"],
    } satisfies Plan,
    increment,
  };
}

export function answerFeature(plan: Plan, increments: readonly Increment[]) {
  return async ({ role, taskId }: Request) => {
    switch (role) {
      case "analyst":
        return { summary: "Java sources and executable test mains" };
      case "planner":
        return plan;
      case "planReviewer":
      case "codeReviewer":
        return cleanReview;
      case "implementer": {
        const step = increments.find(({ id }) => id === taskId);
        if (!step) throw Error("Unexpected assignment " + taskId);
        return { summary: step.summary, edits: step.edits };
      }
      case "corrector":
        throw Error("Unexpected correction");
    }
  };
}
