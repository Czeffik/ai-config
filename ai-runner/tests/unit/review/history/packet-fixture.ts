import { readdirSync, readFileSync } from "node:fs";
import type {
  HistoryPacketInput,
  HistoryPacketPorts,
} from "../../../../src/domain/review/history/packets.js";
import {
  prepareReview,
  recordReview,
} from "../../../../src/domain/review/history/rounds.js";
import type { SnapshotFile } from "../../../../src/domain/review/history/snapshots.js";
import { file, pin, sha256, snapshot } from "./snapshot-fixture.js";
import { reviewer, scope } from "./wallet-fixture.js";

const walletRoot = new URL(
  "../../../../../tests/evals/cases/projects/java/project/",
  import.meta.url,
);
export const service = "src/main/java/desk/domain/WalletService.java";
export const walletPort = "src/main/java/desk/domain/WalletPort.java";
export const publicChecks = "src/test/java/PublicChecks.java";
const submission = "src/test/java/SubmissionTests.java";
const requirement = "Open only for positive amounts. Save once.";
export const missingBoundary = "Zero is treated as positive.";
export const existingCount = "Missing count assertion.";
const assertion = "assert port.saves == 1;";
export const recipe =
  "Compile Java offline. Run PublicChecks and SubmissionTests with assertions enabled.";
export const countReply = `Contest count gap. See ${submission} main: ${assertion}`;
const submissionSource = `import desk.domain.*;
import java.util.Optional;
public class SubmissionTests implements WalletPort {
    int saves;
    public Optional<Wallet> load() { return Optional.empty(); }
    public void save(Wallet wallet) { saves++; }
    public static void main(String[] args) {
        var port = new SubmissionTests();
        var service = new WalletService(port);
        assert service.handle(new Command.Open(37)) instanceof Event.Opened;
        ${assertion}
    }
}
`;
const diff: HistoryPacketPorts["diff"] = ({ before, after }) => {
  let first = 0;
  let beforeEnd = before.length;
  let afterEnd = after.length;
  while (
    first < beforeEnd &&
    first < afterEnd &&
    before[first] === after[first]
  )
    first++;
  while (
    beforeEnd > first &&
    afterEnd > first &&
    before[beforeEnd - 1] === after[afterEnd - 1]
  ) {
    beforeEnd--;
    afterEnd--;
  }
  return { beforeStart: first, beforeEnd, afterStart: first, afterEnd };
};
export const ports = { sha256, diff };

export function walletInput(
  regression = false,
  existingFiles: readonly SnapshotFile[] = [],
): HistoryPacketInput {
  const walletScope = { ...scope, requirement, criteria: [requirement] };
  const walletFiles = readdirSync(walletRoot, {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const path = entry.parentPath.slice(walletRoot.pathname.length);
      const relative = path ? path + "/" + entry.name : entry.name;
      return file(
        relative,
        readFileSync(new URL(relative, walletRoot), "utf8"),
      );
    });
  const files = [...walletFiles, ...existingFiles];
  const original = files.find(({ path }) => path === service)?.content;
  if (!original) throw Error("Missing Wallet fixture.");
  const baseline = snapshot({ scope: walletScope, files, recipe });
  const candidate = original.replace("cents <= 0", "cents < 0");
  const withService = (text: string) => [
    ...files.filter(({ path }) => path !== service),
    file(service, text),
    file(submission, submissionSource, false),
  ];
  const first = snapshot({
    scope: walletScope,
    files: withService(candidate),
    baselineRef: baseline.ref,
    recipe,
  });
  const firstCheck = {
    candidateRef: first.ref,
    passed: false,
    output: "AssertionError: expected zero to fail. CHECKS 1 2",
  };
  const prepared = prepareReview(
    {
      scope: walletScope,
      rounds: [],
      candidate: {
        scope: walletScope,
        ref: first.ref,
        parentRef: null,
        files: Object.fromEntries(
          first.files.map(({ path, content }) => [path, content]),
        ),
        delta: [],
        check: firstCheck,
      },
    },
    sha256,
  );
  if (prepared.kind !== "prepared") throw Error(prepared.reason);
  const review = recordReview(
    prepared,
    reviewer(first.ref, "review-1", {
      findings: [
        {
          priority: "must-fix",
          location: service,
          issue: missingBoundary,
          fix: "Exclude zero.",
        },
        {
          priority: "should-fix",
          location: submission,
          issue: existingCount,
          fix: "Assert the count.",
        },
      ],
      rechecks: [],
    }),
  );
  if (review.kind !== "recorded") throw Error(review.reason);
  const corrected = candidate.replace(
    "cents < 0",
    regression ? "cents <= 1" : "cents < 1",
  );
  const current = snapshot({
    scope: walletScope,
    files: withService(corrected),
    baselineRef: baseline.ref,
    parentRef: first.ref,
    recipe,
  });
  return {
    baseline,
    previous: first,
    current,
    rounds: [review.round],
    authority: {
      scope: walletScope,
      pin,
      baselineRef: baseline.ref,
      previousRef: first.ref,
      approvedPlanRef: first.approvedPlanRef,
      recipe,
      editablePaths: [service, submission],
      contractPaths: [walletPort],
      checkPaths: [publicChecks],
    },
    check: {
      candidateRef: current.ref,
      passed: !regression,
      output: regression ? "AssertionError: open 1. CHECKS 1 2" : "CHECKS 2 2",
    },
    author: {
      candidateRef: current.ref,
      attempt: { id: "author-2", role: "corrector", usageKnown: false },
      summary: "Exclude zero. " + countReply,
      responses: [
        {
          id: review.round.findings[1]!.id,
          decision: "declined",
          disputed: true,
          evidence: countReply,
        },
      ],
    },
    role: "codeReviewer",
    instructions: "Review the candidate independently and return JSON.",
    schema: {
      type: "object",
      properties: { findings: { type: "array" }, risks: { type: "array" } },
    },
  };
}

export function flatInput({
  suffix = "",
  previousPredicate = "n >= 0",
  correct = (text: string) => text.replace("n >= 0", "n > 0"),
} = {}): HistoryPacketInput {
  const path = "src/Counter.java";
  const fixture = (predicate: string) =>
    `class Counter { int value() { return 2; } int positive(int n) { return ${predicate} ? 1 : 0; } ${suffix} }\n`;
  const flatScope = {
    ...scope,
    requirement: "Return two and recognize all strictly positive numbers.",
    criteria: ["Return two and recognize all strictly positive numbers."],
  };
  const baseline = snapshot({
    scope: flatScope,
    files: [file(path, fixture("n >= 1").replace("return 2;", "return 1;"))],
  });
  const source = fixture(previousPredicate);
  const previous = snapshot({
    ...baseline,
    baselineRef: baseline.ref,
    files: [file(path, source)],
  });
  const checked = {
    candidateRef: previous.ref,
    passed: false,
    output: "AssertionError",
  };
  const reviewed = prepareReview(
    {
      scope: flatScope,
      rounds: [],
      candidate: {
        scope: flatScope,
        ref: previous.ref,
        parentRef: null,
        files: { [path]: source },
        delta: [],
        check: checked,
      },
    },
    sha256,
  );
  if (reviewed.kind !== "prepared") throw Error(reviewed.reason);
  const review = recordReview(
    reviewed,
    reviewer(previous.ref, "flat-review-1", {
      findings: [
        {
          priority: "must-fix",
          location: path,
          issue: "Zero is positive.",
          fix: "Return zero on zero.",
        },
      ],
      rechecks: [],
    }),
  );
  if (review.kind !== "recorded") throw Error(review.reason);
  const current = snapshot({
    ...previous,
    parentRef: previous.ref,
    files: [file(path, correct(source))],
  });
  return {
    baseline,
    current,
    previous,
    rounds: [review.round],
    authority: {
      scope: flatScope,
      pin,
      baselineRef: baseline.ref,
      previousRef: previous.ref,
      approvedPlanRef: baseline.approvedPlanRef,
      recipe: baseline.recipe,
      editablePaths: [path],
      contractPaths: [],
      checkPaths: [],
    },
    check: {
      candidateRef: current.ref,
      passed: true,
      output: "Both assertions passed.",
    },
    role: "codeReviewer",
    instructions: "Review the candidate independently.",
    schema: {
      type: "object",
      properties: { findings: { type: "array" }, risks: { type: "array" } },
    },
  };
}
