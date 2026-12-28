import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Plan, Request } from "../../../src/domain/local.js";
import { localSettings } from "../../../src/infrastructure/config/local-settings.js";
import { localWorkspace } from "../../../src/infrastructure/config/local-workspace.js";
import { systemGit } from "../../../src/infrastructure/config/system-git.js";
import { createWorkspace } from "../workspace.js";

export const ledger = "src/RetryLedger.java";
const baselineTest = "test/RetryLedgerTest.java";
export const retryTest = "test/LostResponseTest.java";
export const walletService = "src/main/java/desk/domain/WalletService.java";
export const walletTest = "src/test/java/SubmissionTests.java";
const walletStarter = new URL(
  "../../../../tests/evals/cases/projects/java/project/",
  import.meta.url,
);

const starter = `class RetryLedger {
  private int balance = 10;
  private int saves;
  int charge(String key, int cents) {
    saves++;
    return balance -= cents;
  }
  int saveCount() { return saves; }
}
`;
const walletProbe = `import desk.domain.Command;
import desk.domain.Wallet;
import desk.domain.WalletPort;
import desk.domain.WalletService;
import java.util.Optional;

class SubmissionTests {
  private static final class CountingWallet implements WalletPort {
    private Wallet wallet;
    private int saves;
    public Optional<Wallet> load() { return Optional.ofNullable(wallet); }
    public void save(Wallet value) {
      wallet = value;
      saves++;
    }
  }

  public static void main(String[] args) {
    var storage = new CountingWallet();
    var service = new WalletService(storage);
    service.handle(new Command.Open(37));
    service.handle(new Command.Open(37));
    assert storage.saves == 1 : "Wallet opening retry saved more than once";

    PublicChecks.run(desk -> {
      desk.expect("opened", "open 37");
      desk.expect("already-open", "open 37");
      desk.expect("37", "balance");
    });
    System.out.println("Wallet opening retry preserved the original balance");
  }
}
`;

export function localPolicyRepository(
  image: string,
  layout: "flat" | "wallet",
) {
  return createWorkspace("runner-local-policy-", (root) => {
    const repository = join(root, "repo");
    const directory = join(root, "report");
    mkdirSync(directory, { mode: 0o700 });
    if (layout === "wallet")
      cpSync(walletStarter, repository, { recursive: true });
    else {
      mkdirSync(join(repository, "src"), { recursive: true });
      mkdirSync(join(repository, "test"));
      writeFileSync(join(repository, ledger), starter);
      writeFileSync(
        join(repository, baselineTest),
        `class RetryLedgerTest {
  public static void main(String[] args) {
    var ledger = new RetryLedger();
    assert ledger.charge("purchase-1", 3) == 7;
  }
}
`,
      );
    }
    const git = (...args: string[]) =>
      execFileSync(systemGit(), args, {
        cwd: repository,
        encoding: "utf8",
        env: {
          HOME: root,
          PATH: "/usr/bin:/bin",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
        },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 2_000,
      });
    git("init", "--initial-branch=main");
    git("config", "user.name", "Local Policy Fixture");
    git("config", "user.email", "policy@example.test");
    git("add", ".");
    git("commit", "-m", "Fixture baseline");
    const workspace = localWorkspace(repository, image);
    return {
      workspace,
      git,
      originalIndex: readFileSync(join(repository, ".git/index")),
      context: {
        repository,
        directory,
        image,
        team: localSettings(),
        started: performance.now(),
        start: new Date().toISOString(),
      },
    };
  });
}

export const policies = {
  criteria: [
    {
      id: "keep-scope",
      priority: "nice-to-have",
      duplicateKey: null,
      location: null,
      decision: "deferred",
      evidence: "Keep the approved single flow.",
      evidencePaths: [],
      risk: "Follow-up improvements stay open.",
      trigger: "Revisit when the flow is extended.",
    },
    {
      id: "keep-names",
      priority: "nitpick",
      duplicateKey: null,
      location: null,
      decision: "deferred",
      evidence: "Keep the existing method names.",
      evidencePaths: [],
      risk: "A minor naming inconsistency remains.",
      trigger: "Revisit when the named methods change.",
    },
  ],
  responses: [],
};
export const cleanReview = {
  findings: [],
  risks: [],
  rechecks: [],
  confirmations: [],
};

export const optionalFinding = {
  id: "test-name",
  duplicateKey: "test-name",
  priority: "nitpick",
  kind: "observed-failure",
  severity: "minor",
  basis: "cosmetic",
  support: null,
  rule: "Name tests for the scenario.",
  trigger: "Reading the retry test.",
  consequence: "The test name could be more descriptive.",
  evidence: "The draft specifies a small retry probe.",
  verification: "Inspect the proposed test name.",
  milestone: "plan",
  milestoneReason: "Naming is a planning suggestion.",
  location: retryTest,
  issue: "Consider a longer test name.\u001b[2J\u202e",
  fix: "Name the lost response in the test.",
};
export const optionalResponse = {
  id: optionalFinding.id,
  decision: "deferred",
  risk: "The shorter name leaves out retry details.",
  trigger: "Revisit when another retry test is added.",
} as const;

export const releaseFinding = {
  ...optionalFinding,
  id: "release-audit",
  duplicateKey: "release-audit",
  priority: "must-fix",
  basis: "requirement",
  severity: "major",
  rule: "Audit persistent storage before release.",
  trigger: "Release for persistent usage.",
  consequence: "Storage retention may be unverified.",
  evidence: "The draft explicitly defers the storage audit.",
  verification: "Complete the separately approved storage audit.",
  milestone: "release",
  milestoneReason: "The audit is required for release after the offline demo.",
  issue: "The persistent storage audit is outstanding.",
  fix: "Complete the storage audit before release.",
};
export const exclusion = {
  duplicateKey: releaseFinding.duplicateKey,
  rule: releaseFinding.rule,
  reason: releaseFinding.milestoneReason,
};
export const lateFinding = {
  ...releaseFinding,
  id: "late-migration",
  duplicateKey: "late-migration",
  rule: "Verify migration of older data before release.",
  trigger: "Open the candidate with older storage data.",
  consequence: "The release could strand existing records.",
  evidence: "The new requirement is outside the checked test scope.",
  milestoneReason: "The migration needs a separate owner decision.",
  issue: "An additional release condition requires clarification.",
  fix: "Clarify the required data migration.",
};

export function localPolicyPlan(layout: "flat" | "wallet", demo = false): Plan {
  const wallet = layout === "wallet";
  const goal = wallet
    ? "Opening retry preserves the original Wallet balance."
    : "Retry the same purchase without saving twice.";
  const requiredCheck = wallet
    ? "Run PublicChecks and SubmissionTests."
    : "Run RetryLedgerTest and LostResponseTest.";
  return {
    goal,
    acceptanceCriteria: [goal],
    solution: "Preserve the starting behavior and exercise a lost response.",
    tasks: [
      {
        id: "retry",
        summary: "Implement and check the agreed retry flow",
        files: wallet ? [walletService, walletTest] : [ledger, retryTest],
        contextFiles: [],
        dependsOn: [],
      },
    ],
    tests: [requiredCheck],
    objective: {
      user: "Counter clerk",
      hypothesis: "Retrying the opening or charge preserves the prior result.",
      observableSuccess: goal,
      failureCost: "The clerk could pay or save twice.",
      minimumEvidence: requiredCheck,
      mandatoryConstraints: ["Preserve the existing test assertions."],
      authorizedMilestone: "Inspection",
    },
    releaseOnly: demo ? [exclusion] : [],
    demonstration: demo ? "Inspect the retry probe in offline Docker." : null,
  };
}

export function flatImplementation(fail = false) {
  const assertion = fail ? 2 : 1;
  return {
    ...policies,
    summary: "Added a retry guard and a save-count probe.",
    edits: [
      {
        path: ledger,
        content: starter
          .replace(
            "  private int saves;",
            "  private int saves;\n  private final java.util.Set<String> charges = new java.util.HashSet<>();",
          )
          .replace(
            "    saves++;",
            "    if (!charges.add(key)) return balance;\n    saves++;",
          ),
      },
      {
        path: retryTest,
        content: `class LostResponseTest {
  public static void main(String[] args) {
    var ledger = new RetryLedger();
    ledger.charge("purchase-1", 3);
    assert ledger.charge("purchase-1", 3) == 7 : "retry changed the balance";
    assert ledger.saveCount() == ${assertion} : "unexpected save count";
    System.out.println("Retry passed with one save and balance 7");
  }
}
`,
      },
    ],
  };
}

export function walletImplementation(service: string) {
  return {
    ...policies,
    summary:
      "Kept the opening guards together and added a Wallet opening retry probe.",
    edits: [
      {
        path: walletService,
        content: service.replace(
          "        wallets.save(new Wallet(cents));",
          "        Wallet opening = new Wallet(cents);\n        wallets.save(opening);",
        ),
      },
      { path: walletTest, content: walletProbe },
    ],
  };
}

export function scriptedLocalRoles(
  steps: readonly (readonly [Request["role"], unknown])[],
) {
  const roles: Request["role"][] = [];
  return {
    roles,
    ask: async (request: Request) => {
      const expected = steps[roles.length];
      roles.push(request.role);
      if (request.role !== expected?.[0])
        throw Error("Unexpected synthetic role.");
      if (typeof expected[1] === "function") return expected[1](request);
      return expected[1];
    },
  };
}
