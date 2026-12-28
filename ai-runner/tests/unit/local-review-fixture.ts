import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanReview, criteria } from "./local-fixture.js";

export const finding = {
  id: "save-count",
  duplicateKey: "once",
  priority: "should-fix",
  location: "test/OrdersLookupTest.java",
  issue: "Count calls to storage after retry.",
  fix: "Assert that the retry saved exactly once.",
  rule: "Keep the retry evidence easy to inspect.",
  trigger: "Retry the same request after the first response is lost.",
  consequence: "The evidence is harder to inspect without a save count.",
  evidence: "The supplied review expects a count assertion.",
  verification: "Inspect the assertion and run the test main.",
  kind: "observed-failure",
  severity: "minor",
  basis: "bounded-harm",
  support: null,
  milestone: "inspection",
  milestoneReason: "The operator needs clear retry evidence before inspection.",
};

export const integrity = {
  ...finding,
  id: "atomic-write",
  duplicateKey: "atomicity",
  priority: "nitpick",
  issue: "Failure after staging can still write a debit.",
  fix: "Keep the published balance intact when storage rejects staging.",
  rule: "A failed debit must leave the balance and journal intact.",
  evidence:
    "The write path mutates the balance before publishing the replacement.",
  trigger: "The temporary artifact cannot be committed after staging.",
  consequence: "An operator can pay twice on retry.",
  kind: "credible-risk",
  severity: "major",
  basis: "integrity",
};

export const confirmSaveCount = {
  id: "save-count",
  authorAttemptId: "implementer.lookup",
  criterionId: "already-counted",
  evidence: "Checked the supplied saveCount == 1 assertion on this candidate.",
};

export const saveCountCriteria = (
  location: string,
  evidencePaths = [location],
) => [
  ...criteria,
  {
    id: "already-counted",
    duplicateKey: "once",
    location,
    priority: "should-fix",
    decision: "declined",
    evidence: "The test asserts saveCount == 1.",
    verification: "Inspect the retry test's save counter.",
    evidencePaths,
  },
];

export const reply = (id: string, decision = "fixed") => ({
  id,
  decision,
  evidence: `Examined current evidence for ${id}.`,
  verification: "Compare the test and behavior on the current candidate.",
});

export const reviewed = (id: string, decision = "resolved") => ({
  id,
  decision,
  evidence: `The checked candidate has independent evidence for ${id}.`,
  verification: "Inspected the supplied check and corresponding change.",
});

export const report = (findings: readonly object[], details: object = {}) => ({
  ...cleanReview,
  findings,
  ...details,
});

export const walletSource = "src/main/java/desk/domain/WalletService.java";
export const walletTest = "src/test/java/SubmissionTests.java";
export const walletStarter = () => {
  const root = fileURLToPath(
    new URL(
      "../../../tests/evals/cases/projects/java/project/",
      import.meta.url,
    ),
  );
  return Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const target = join(entry.parentPath, entry.name);
        return [relative(root, target), readFileSync(target, "utf8")];
      }),
  );
};
