import type {
  CandidateEvidence,
  HistoryScope,
  ReviewObservation,
} from "../../../../src/domain/review/history/rounds.js";

export const walletPath = "src/main/java/wallet/Wallet.java";
export const testPath = "src/test/java/wallet/WalletTest.java";
export const countAssertion = "    assert saves == 1;";
export const balanceAssertion = "    assert opened.balance() == 0;";
export const boundary =
  "    if (opened == null) throw new IllegalStateException();";
export const wallet = [
  "final class Wallet {",
  "  State open() {",
  "    State opened = storage.open();",
  "    return opened;",
  "  }",
  "}",
].join("\n");
const tests = [
  "final class WalletTest {",
  "  void successfulOpenSavesOnce() {",
  "    State opened = wallet.open();",
  countAssertion,
  balanceAssertion,
  "  }",
  "}",
].join("\n");

export const scope: HistoryScope = {
  runId: "wallet-run",
  milestone: "aggregate:open-wallet",
  artifact: "code",
  requirement: "Open the wallet once and preserve its balance.",
  criteria: [
    "Fail explicitly on absent storage state.",
    "Successful open saves exactly once and preserves the balance.",
  ],
};

const balanceChange = "    opened = opened.withBalance(1);";

function observeCheck(candidateRef: string, files: CandidateEvidence["files"]) {
  const submittedTests = files[testPath];
  if (
    !submittedTests?.includes(countAssertion) ||
    !submittedTests.includes(balanceAssertion)
  )
    throw Error("The in-memory Wallet check needs both original assertions.");
  const passed = !files[walletPath]?.includes(balanceChange);
  return {
    candidateRef,
    passed,
    output: passed
      ? "WalletTest passed"
      : "WalletTest.successfulOpenSavesOnce: expected balance 0",
  };
}

export function walletCandidates({ regression = false } = {}) {
  const firstFiles = { [walletPath]: wallet, [testPath]: tests };
  const first: CandidateEvidence = {
    scope,
    ref: "wallet-1",
    parentRef: null,
    files: firstFiles,
    delta: [],
    check: observeCheck("wallet-1", firstFiles),
  };
  const corrected = [
    "final class Wallet {",
    "  State open() {",
    "    State opened = storage.open();",
    boundary,
    ...(regression ? [balanceChange] : []),
    "    return opened;",
    "  }",
    "}",
  ].join("\n");
  const secondFiles = { ...firstFiles, [walletPath]: corrected };
  const second: CandidateEvidence = {
    scope,
    ref: "wallet-2",
    parentRef: first.ref,
    files: secondFiles,
    delta: [{ path: walletPath, before: wallet, after: corrected }],
    check: observeCheck("wallet-2", secondFiles),
  };
  return { first, second };
}

export const initialFindings = [
  {
    priority: "must-fix",
    location: walletPath + "#open",
    issue: "An absent state returns without an explicit failure.",
    fix: "Check for absent state at the storage boundary.",
  },
  {
    priority: "should-fix",
    location: testPath + "#successfulOpenSavesOnce",
    issue: "The successful-open test may leave save count unchecked.",
    fix: "Assert exactly one save on successful open.",
  },
] as const;

export function reviewer(
  candidateRef: string,
  attemptId: string,
  report: Pick<ReviewObservation, "findings" | "rechecks">,
): ReviewObservation {
  return {
    ...report,
    candidateRef,
    attempt: { id: attemptId, role: "codeReviewer", usageKnown: false },
  };
}
