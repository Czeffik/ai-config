import { stoppedConflictReader } from "../../../src/infrastructure/sqlite/conflict-evidence.js";
import type { ThreadBinding } from "../../../src/infrastructure/codex/adapter.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import {
  localCheckpoint,
  withLocalRun,
} from "../../../src/infrastructure/processes/local-supervisor.js";
import { currentRun } from "../../../src/infrastructure/sqlite/ledger.js";
import type { EffectSlot } from "../../../src/domain/coordination/effects.js";
import { runInNewContext } from "node:vm";
import { createHash, createHmac } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { approve } from "../../fixtures/delivery/approved.js";
import { joinCleanup } from "../../fixtures/cli/children.js";
import { refundWorkspace } from "../../fixtures/delivery/refund.js";

const image = process.env.AI_RUNNER_CHECKS_IMAGE;

function planningInvoice(
  fixture: ReturnType<typeof refundWorkspace>,
  ref: string,
  accepted: boolean,
  revision = "1",
) {
  const now = Date.now();
  const start = new Date(accepted ? now : now - 3_600_000).toISOString();
  const end = new Date(accepted ? now + 60_000 : now - 3_540_000).toISOString();
  const observedAt = new Date(accepted ? now + 60_000 : now).toISOString();
  const charge = {
    runId: "task",
    approvedRef: ref,
    planningRevision: revision,
    start,
    end,
    observedAt,
    pricingSource: "synthetic-invoice",
  };
  const external = [
    {
      category: "planning",
      chargeUsd: "2",
      sessionId: "planner",
      segmentId: "plan",
      assignmentId: "plan-assignment",
      attemptId: "plan-attempt",
    },
    {
      category: "plan-review",
      chargeUsd: "0",
      sessionId: "plan-reviewer",
      segmentId: "plan-review",
      assignmentId: "review-assignment",
      attemptId: "review-attempt",
    },
  ].map((segment) => ({
    ...segment,
    sessionId: `${segment.sessionId}-${revision}`,
    segmentId: `${segment.segmentId}-${revision}`,
    assignmentId: `${segment.assignmentId}-${revision}`,
    attemptId: `${segment.attemptId}-${revision}`,
  }));
  const source = {
    kind: "provider-export",
    id: `approved-invoice-${revision}`,
  };
  const input = join(fixture.root, `usage-${revision}.json`);
  const binding = join(fixture.root, `usage-binding-${revision}.json`);
  const bill = JSON.stringify({
    version: 1,
    source,
    totalUsd: "2",
    rows: external.map(
      ({ chargeUsd, sessionId, segmentId, assignmentId, attemptId }) => ({
        ...charge,
        chargeUsd,
        sessionId,
        segmentId,
        assignmentId,
        attemptId,
      }),
    ),
  });
  writeFileSync(input, bill, { mode: 0o600 });
  const digest = createHash("sha256").update(bill).digest("hex");
  writeFileSync(
    binding,
    JSON.stringify({
      version: 1,
      runId: "task",
      planRef: ref,
      source: { ...source, digest },
      roster: {
        planning: "present",
        "plan-review": "present",
        coordination: "absent",
        manual: "absent",
        setup: "absent",
      },
      segments: external.map(
        ({ category, sessionId, segmentId, assignmentId, attemptId }) => ({
          category,
          sessionId,
          segmentId,
          assignmentId,
          attemptId,
          start,
          end,
          pricingSource: charge.pricingSource,
        }),
      ),
    }),
    { mode: 0o600 },
  );
  const imports = [
    "import-usage",
    "task",
    "--ref",
    ref,
    "--file",
    input,
    "--binding",
    binding,
    "--source",
    source.id,
    "--digest",
    digest,
    "--authorize",
  ];
  return { imports, binding };
}

function assertPlanningUsage(
  fixture: ReturnType<typeof refundWorkspace>,
  ref: string,
  accepted = false,
) {
  expect(fixture.cli(["report", "task"]).data).toMatchObject({
    teamTotalUsd: null,
    planningSpendUsd: null,
    executionSpendUsd: "3",
  });
  const { imports, binding } = planningInvoice(fixture, ref, accepted);
  for (const [option, wrong] of [
    ["--ref", "different-plan"],
    ["--source", "different-source"],
    ["--digest", "f".repeat(64)],
  ]) {
    const altered = [...imports];
    altered[altered.indexOf(option!) + 1] = wrong!;
    expect(fixture.cli(altered).code).toBe(1);
  }
  const originalBinding = JSON.parse(readFileSync(binding, "utf8"));
  for (const patch of [
    { runId: "different-run" },
    { planRef: "different-plan" },
  ]) {
    writeFileSync(binding, JSON.stringify({ ...originalBinding, ...patch }));
    expect(fixture.cli(imports).code).toBe(1);
  }
  writeFileSync(binding, JSON.stringify(originalBinding));
  expect(fixture.cli(["report", "task"]).data.teamTotalUsd).toBeNull();
  const beforeImport = fixture.cli(["status", "task"]).data;
  const beforeRef = fixture.git("show-ref");
  for (const status of ["recorded", "duplicate"]) {
    const imported = fixture.cli(imports);
    expect(imported.code, imported.stderr).toBe(0);
    expect(imported.data).toMatchObject({
      kind: "imported",
      status,
      segments: 2,
    });
    expect(fixture.cli(["report", "task"]).data).toMatchObject({
      teamTotalUsd: "5",
      planningSpendUsd: "2",
      executionSpendUsd: "3",
      detail: {
        team: [
          expect.objectContaining({
            approvalToAcceptanceUsd: accepted ? "3" : null,
          }),
        ],
      },
    });
  }
  expect(fixture.cli(["status", "task"]).data).toEqual(beforeImport);
  expect(fixture.git("show-ref")).toBe(beforeRef);
  return { beforeImport, imports };
}

it.skipIf(!image)(
  "continues C while A needs an answer and leaves the exact C, A, B revision to the owner",
  async () => {
    // given: an approved isolated refund repository, reviewed Docker harness and scripted local SDK executable
    const fixture = refundWorkspace({
      image: image!,
      docker:
        process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ??
        "/usr/local/bin/docker",
      socket:
        process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock",
    });
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const live = ["execute", "task", "--ref", ref, "--live", "--authorize"];
      const first = fixture.invoke(live);
      // then: C can complete while the owner question prevents A and B from proceeding
      expect(first.code, first.stderr).toBe(0);
      expect(fixture.turns().map(({ card }: { card: string }) => card)).toEqual(
        ["A", "C", "C"],
      );
      expect(fixture.cli(["status", "task"]).data.questions).toMatchObject([
        { id: "deduction", generation: 1 },
      ]);
      {
        using ledger = openStorage(fixture.store, "read-only");
        expect(
          ledger.read((tx) => tx.get("schedule", ["task", ref])),
        ).toMatchObject({
          checkedCardId: null,
          blockedCards: ["A"],
        });
      }
      const previousForeground = localCheckpoint(fixture.store, "task");
      expect(fixture.invoke(live).stderr).toContain("--resume");
      expect(localCheckpoint(fixture.store, "task")).toEqual(
        previousForeground,
      );
      for (let restart = 0; restart < 2; restart++)
        expect(fixture.invoke([...live, "--resume"]).code).toBe(0);
      expect(fixture.turns()).toHaveLength(3);
      const answer = fixture.cli([
        "resolve-question",
        "task",
        "deduction",
        "--generation",
        "1",
        "--kind",
        "clarification",
        "--answer",
        "Use the 2500 cent deduction",
        "--ref",
        ref,
        "--authorize",
      ]);
      expect(answer.code, answer.stderr).toBe(0);
      // when: the owner explicitly resumes with a recorded clarification
      const resumed = fixture.invoke([...live, "--resume"]);
      // then: A's commit releases B, and one independent stage review leaves a human checkpoint
      expect(resumed.code, resumed.stderr).toBe(0);
      expect(
        fixture.turns().map(({ card }: { card: string }) => card),
        JSON.stringify(resumed.data),
      ).toEqual(["A", "C", "C", "A", "A", "B", "B", null]);
      const status = fixture.cli(["status", "task"]).data;
      expect(status).toMatchObject({
        phase: "ready",
        sessionsStarted: 8,
        head: fixture.git("rev-parse", "codex/cli-fixture"),
      });
      expect(
        fixture.git(
          "log",
          "--reverse",
          "--format=%s",
          `${fixture.mainTip}..codex/cli-fixture`,
        ),
      ).toBe("Implement C\nImplement A\nImplement B");
      const subtract = runInNewContext(
        fixture.git("show", "codex/cli-fixture:refund.cjs"),
        { module: { exports: {} } },
      ) as (amounts: {
        originalCents: number;
        deductionCents: number;
      }) => number;
      expect(subtract({ originalCents: 12500, deductionCents: 2500 })).toBe(
        10000,
      );
      expect(fixture.git("rev-parse", "main")).toBe(fixture.mainTip);
      expect(fixture.turns()[5].task.prerequisites).toMatchObject([
        { cardId: "A", commit: expect.any(String) },
      ]);
      const { beforeImport } = assertPlanningUsage(fixture, ref);
      expect(fixture.turns()).toHaveLength(8);
      const target = join(fixture.root, "private-report.json");
      expect(
        fixture.cli(["export", "task", "--to", target, "--authorize"]).code,
      ).toBe(0);
      expect(
        fixture.cli(["export", "task", "--to", target, "--authorize"]).code,
      ).toBe(1);
      const accepted = fixture.invoke([
        "accept",
        "task",
        "--ref",
        ref,
        "--receipt",
        beforeImport.readyReceipt,
        "--authorize",
      ]);
      expect(accepted.code, accepted.stderr).toBe(0);
      expect(fixture.cli(["status", "task"]).data).toMatchObject({
        phase: "accepted",
        head: beforeImport.head,
        sessionsStarted: 8,
      });
      expect(fixture.turns()).toHaveLength(8);
    } finally {
      fixture.dispose();
    }
  },
  150_000,
);

it.skipIf(!image).each([
  { scenario: "forged", count: 4, commits: 1, phase: "ready" },
  { scenario: "should-fix", count: 5, commits: 1, phase: "ready" },
  { scenario: "must-fix", count: 5, commits: 1, phase: "ready" },
  { scenario: "nice-to-have", count: 3, commits: 1, phase: "ready" },
  { scenario: "stage", count: 3, commits: 1, phase: "paused" },
])(
  "handles $scenario through real checks and independent review",
  ({ scenario, count, commits, phase }) => {
    // given: an approved one-card run with a controlled role outcome
    const fixture = refundWorkspace({
      image: image!,
      docker:
        process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ??
        "/usr/local/bin/docker",
      socket:
        process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock",
      scenario,
    });
    try {
      const ref = approve(fixture, "task", fixture.draft);
      // when: the owner initiates work through the actual CLI
      const automatic = fixture.invoke([
        "execute",
        "task",
        "--ref",
        ref,
        "--live",
        "--authorize",
      ]);
      // then: only verified evidence advances the card and the stage remains subject to review
      expect(automatic.code, automatic.stderr).toBe(0);
      expect(fixture.turns()).toHaveLength(count);
      expect(fixture.cli(["status", "task"]).data).toMatchObject({ phase });
      expect(
        fixture.git(
          "rev-list",
          "--count",
          `${fixture.mainTip}..codex/cli-fixture`,
        ),
      ).toBe(String(commits));
    } finally {
      fixture.dispose();
    }
  },
  150_000,
);

it.skipIf(!image)(
  "shares manual evidence gates and rejects human acceptance on a changed HEAD",
  () => {
    // given: an approved one-card run with isolated SDK and real Git and Docker
    const fixture = refundWorkspace({
      image: image!,
      docker:
        process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ??
        "/usr/local/bin/docker",
      socket:
        process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock",
      scenario: "manual",
      chargeUsd: "1",
    });
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const step = (operation: string, ...flags: string[]) =>
        fixture.invoke([
          operation,
          "task",
          "--ref",
          ref,
          "--authorize",
          ...flags,
        ]);
      expect(step("record").code).toBe(1);
      expect(step("assign", "--live").code).toBe(0);
      expect(step("review", "--live").code).toBe(1);
      expect(
        step("review", "--receipt", "handwritten", "--live").stderr,
      ).toContain("[untrusted-evidence]");
      expect(step("check", "--live").code).toBe(0);
      expect(step("review", "--live").code).toBe(0);
      expect(step("record").code).toBe(0);
      expect(step("execute", "--live").code).toBe(1);
      // when: the owner finishes verification with the same trusted operations
      for (const command of ["check", "review", "verify"])
        expect(step(command, "--live").code, command).toBe(0);
      expect(step("ready").code).toBe(0);
      const checkpoint = fixture.cli(["status", "task"]).data;
      expect(checkpoint).toMatchObject({
        phase: "ready",
        sessionsStarted: 3,
        readyReceipt: expect.any(String),
      });
      assertPlanningUsage(fixture, ref);
      expect(step("accept", "--receipt", "fabricated").code).toBe(1);
      // then: a changed physical HEAD cannot be accepted by supplying the formerly valid receipt
      const task = "refs/heads/codex/cli-fixture";
      fixture.git("update-ref", task, fixture.mainTip, checkpoint.head);
      expect(
        step("accept", "--receipt", checkpoint.readyReceipt).stderr,
      ).toContain("[git-state]");
      expect(fixture.cli(["status", "task"]).data.phase).toBe("ready");
      expect(fixture.turns()).toHaveLength(3);
    } finally {
      fixture.dispose();
    }
  },
  150_000,
);

it.skipIf(!image)(
  "restores a stopped two-parent ref update after an approved local main advance",
  () => {
    // given: a verified card and a forward local main update in the disposable repository
    const fixture = refundWorkspace({
      image: image!,
      docker:
        process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ??
        "/usr/local/bin/docker",
      socket:
        process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock",
      scenario: "sync-clean",
    });
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const step = (operation: string, ...flags: string[]) =>
        fixture.invoke([
          operation,
          "task",
          "--ref",
          ref,
          "--authorize",
          ...flags,
        ]);
      for (const action of ["assign", "check", "review"]) {
        const result = step(action, "--live");
        expect(result.code, result.stderr).toBe(0);
      }
      const card = step("record");
      expect(card.code, card.stderr).toBe(0);
      const parent = fixture.git("rev-parse", "codex/cli-fixture");
      const firstVerification = step("execute", "--resume", "--live");
      expect(firstVerification.code, firstVerification.stderr).toBe(0);
      const old = fixture.cli(["status", "task"]).data;
      expect(old).toMatchObject({
        phase: "ready",
        readyReceipt: expect.any(String),
        sessionsStarted: 3,
      });
      writeFileSync(
        join(fixture.repository, "main.txt"),
        "Local main advanced.\n",
      );
      fixture.git("add", "main.txt");
      fixture.git("commit", "-m", "Independent main update");
      const main = fixture.git("rev-parse", "main");
      expect(step("accept", "--receipt", old.readyReceipt).code).toBe(1);
      expect(fixture.turns()).toHaveLength(3);
      // when: the foreground stops after recording that the exact ref writer returned
      const interrupted = fixture.invoke(
        ["execute", "task", "--ref", ref, "--authorize", "--resume", "--live"],
        "sync-writer-exited",
      );
      expect(interrupted.signal, interrupted.stderr).toBe("SIGKILL");
      expect(fixture.turns()).toHaveLength(4);
      const syncedHead = fixture.git("rev-parse", "codex/cli-fixture");
      expect(syncedHead).not.toBe(parent);
      const resumed = step("execute", "--resume", "--live");
      expect(resumed.code, resumed.stderr).toBe(0);
      // then: only the task has an exact two-parent update and a verified handoff
      const current = fixture.cli(["status", "task"]).data;
      expect(current.phase).toBe("ready");
      expect(current.head).toBe(syncedHead);
      expect(current.readyReceipt).not.toBe(old.readyReceipt);
      expect(
        fixture.git("show", "-s", "--format=%P", "codex/cli-fixture"),
      ).toBe(`${parent} ${main}`);
      expect(fixture.git("rev-parse", "main")).toBe(main);
      expect(fixture.turns().map(({ role }: { role: string }) => role)).toEqual(
        ["implementer", "reviewer", "reviewer", "reviewer", "reviewer"],
      );
      // and: each sync review reports only its own observed checks
      const reviews = (() => {
        using db = openStorage(fixture.store, "read-only");
        return db.read((tx) =>
          tx.all<
            import("../../../src/domain/conflicts/sync.js").SyncReviewRecord
          >("sync-review"),
        );
      })();
      expect(reviews.map(({ approval }) => approval.purpose).sort()).toEqual([
        "post-sync",
        "pre-sync",
      ]);
      const reportedChecks = (session: string) => {
        const { code, stderr, data } = fixture.cli([
          "report",
          "task",
          "--session",
          session,
        ]);
        expect(code, stderr).toBe(0);
        const segments = data.detail.segments;
        expect(segments).toHaveLength(1);
        return segments[0].usage.check;
      };
      const measurements = reviews.map(({ approval }) => {
        expect(approval.checkRecords).toHaveLength(1);
        const session = approval.assignment.sessionId;
        const observed = reportedChecks(session);
        expect(observed).toBeGreaterThan(0);
        const { attempt, execution } = approval.checkRecords[0]!;
        const key = ["task", ref, attempt.id];
        using db = openStorage(fixture.store, "read-only");
        expect(db.read((tx) => tx.get("checker-measurement", key))).toEqual({
          receiptId: execution.receipt.id,
          durationMs: observed,
        });
        return { key, session };
      });

      // when: one measurement is absent and the other refers to a different receipt
      const [absent, stale] = measurements;
      {
        using db = openStorage(fixture.store, "existing");
        expect(
          db.write((tx) => {
            tx.delete("checker-measurement", absent!.key);
            tx.put("checker-measurement", stale!.key, {
              receiptId: "unrelated-receipt",
              durationMs: 42,
            });
          }),
        ).toBe("recorded");
      }
      // then: elapsed time is unknown for both reviews
      expect(reportedChecks(absent!.session)).toBeNull();
      expect(reportedChecks(stale!.session)).toBeNull();
    } finally {
      fixture.dispose();
    }
  },
  150_000,
);

it.skipIf(!image)(
  "restores a stopped resolver wire and records a task-only hold without a replacement model",
  async () => {
    // given: an approved integration whose task and local main edit the same refund rule
    const fixture = refundWorkspace({
      image: image!,
      docker:
        process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ??
        "/usr/local/bin/docker",
      socket:
        process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock",
      scenario: "sync-conflict",
      pricingFailure: "conflict-timeout",
    });
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const step = (operation: string, ...flags: string[]) =>
        fixture.invoke([
          operation,
          "task",
          "--ref",
          ref,
          "--authorize",
          ...flags,
        ]);
      for (const action of ["assign", "check", "review"]) {
        const result = step(action, "--live");
        expect(result.code, result.stderr).toBe(0);
      }
      const card = step("record");
      expect(card.code, card.stderr).toBe(0);
      const task = fixture.git("rev-parse", "codex/cli-fixture");
      writeFileSync(
        join(fixture.repository, "refund.cjs"),
        "module.exports = ({ originalCents }) => originalCents * 2;\n",
      );
      fixture.git("add", "refund.cjs");
      fixture.git("commit", "-m", "Independent main refund rule");
      const main = fixture.git("rev-parse", "main");
      const resume = [
        "execute",
        "task",
        "--ref",
        ref,
        "--authorize",
        "--resume",
        "--live",
      ];
      // when: the foreground is killed directly after the authenticated stop is committed
      const interrupted = fixture.invoke(resume, "conflict-stop");
      expect(interrupted.signal, interrupted.stderr).toBe("SIGKILL");
      expect(fixture.turns().map(({ role }: { role: string }) => role)).toEqual(
        ["implementer", "reviewer", "conflict-resolution"],
      );
      // and: a copied ledger with a substituted thread cannot authenticate the original wire
      expect(
        fixture.cli(["backup", "--to", fixture.backup, "--authorize"]).code,
      ).toBe(0);
      {
        using copied = openStorage(fixture.backup);
        const binding = copied
          .read((tx) => tx.all<ThreadBinding>("codex-thread", ["task"]))
          .find(({ role }) => role === "conflict-resolution")!;
        const read = stoppedConflictReader(copied, {
          runId: "task",
          planRef: ref,
          repository: fixture.repository,
        });
        expect(await read(binding.reservationId)).toMatchObject({
          kind: "completed",
          exit: "stopped",
        });
        expect(
          copied.write((tx) => {
            tx.put("codex-thread", ["task", binding.reservationId], {
              ...binding,
              assignmentId: "unrelated-assignment",
            });
          }),
        ).toBe("recorded");
        expect(await read(binding.reservationId)).toBeNull();
      }
      // then: a successor authenticates the same stopped result before pausing this task
      const restored = fixture.invoke(resume);
      expect(restored.code, restored.stderr).toBe(0);
      const status = fixture.cli(["status", "task"]).data;
      expect(
        readFileSync(join(fixture.root, "pricing-abort.log"), "utf8"),
      ).toBe("aborted\n");
      expect(status.spentUsd).toBeNull();
      expect(status).toMatchObject({
        phase: "paused",
        taskHold: {
          reason: "resolver-question",
          binding: { taskHead: task, mainTip: main },
          question: { text: "Which refund rule applies?" },
          stop: { attemptId: expect.any(String) },
        },
        questions: [],
      });
      const repeated = fixture.invoke(resume);
      expect(repeated.code, repeated.stderr).toBe(0);
      expect(fixture.turns()).toHaveLength(3);
      expect(fixture.git("rev-parse", "main")).toBe(main);
      expect(fixture.git("rev-parse", "codex/cli-fixture")).toBe(task);
    } finally {
      fixture.dispose();
    }
  },
  150_000,
);

it.skipIf(!image)(
  "reopens planning for a changed requirement and blocks the old execution approval",
  () => {
    // given: A's unresolved question and the previously completed independent C
    const fixture = refundWorkspace({
      image: image!,
      docker:
        process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ??
        "/usr/local/bin/docker",
      socket:
        process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock",
    });
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const live = ["execute", "task", "--ref", ref, "--live", "--authorize"];
      const first = fixture.invoke(live);
      expect(first.code, first.stderr).toBe(0);
      // when: the owner changes the approved requirement for the exact generation
      const decision = fixture.cli([
        "resolve-question",
        "task",
        "deduction",
        "--generation",
        "1",
        "--kind",
        "requirement-change",
        "--answer",
        "Replace the deduction rule",
        "--ref",
        ref,
        "--authorize",
      ]);
      expect(decision.code, decision.stderr).toBe(0);
      // then: old approval cannot launch another role or release the dependent card
      expect(fixture.cli(["status", "task"]).data).toMatchObject({
        phase: "planning",
        planStatus: "invalidated",
      });
      expect(fixture.invoke([...live, "--resume"]).code).toBe(1);
      expect(fixture.turns()).toHaveLength(3);
      expect(
        fixture.git(
          "rev-list",
          "--count",
          `${fixture.mainTip}..codex/cli-fixture`,
        ),
      ).toBe("1");
    } finally {
      fixture.dispose();
    }
  },
  150_000,
);

it.skipIf(!image)(
  "continues with unavailable diagnostics and returns foreground custody",
  () => {
    // given: an approved one-card run whose diagnostic workers fail during setup
    const fixture = refundWorkspace({
      image: image!,
      docker:
        process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ??
        "/usr/local/bin/docker",
      socket:
        process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock",
      scenario: "manual",
    });
    try {
      const ref = approve(fixture, "task", fixture.draft);
      // when: the owner assigns a card through the real SDK boundary
      const assigned = fixture.invoke(
        ["assign", "task", "--ref", ref, "--live", "--authorize"],
        "telemetry",
      );
      // then: optional diagnostics neither block the role nor strand the supervisor
      expect(assigned.code, assigned.stderr).toBe(0);
      expect(fixture.turns()).toHaveLength(1);
      expect(fixture.cli(["status", "task"]).data.activeSupervisor).toBe(false);
      expect(
        fixture.invoke(["check", "task", "--ref", ref, "--live", "--authorize"])
          .code,
      ).toBe(0);
    } finally {
      fixture.dispose();
    }
  },
  60_000,
);

it.skipIf(!image)(
  "keeps concurrent runs in one Git repository under separate local custody",
  async (context) => {
    using cleanup = joinCleanup(context);
    // given: two independently approved plans and task refs in one repository
    const fixture = refundWorkspace({
      image: image!,
      docker:
        process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ??
        "/usr/local/bin/docker",
      socket:
        process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock",
      scenario: "manual",
      holdIndependentCard: true,
    });
    try {
      const draft = JSON.parse(fixture.draft);
      const first = approve(fixture, "first", fixture.draft);
      draft.profile.target.branch = "codex/other-task";
      const second = approve(fixture, "second", JSON.stringify(draft));
      // when: both owners' foreground admissions and model turns overlap
      await using children = fixture.foregrounds(
        context.signal,
        135_000,
        cleanup.deadline,
      );
      const execute = (id: string, ref: string) =>
        children.run(["execute", id, "--ref", ref, "--live", "--authorize"]);
      const runs = [execute("first", first), execute("second", second)];
      expect(first).not.toBe(second);
      await children.waitForCards(first, second);
      fixture.releaseIndependentCard();
      const outcomes = await Promise.all(runs);
      // then: each run has its own verified attempt roster, receipts, commit and task ref
      for (const result of outcomes) expect(result.code, result.stderr).toBe(0);
      const firstState = fixture.cli(["status", "first"]).data;
      const secondState = fixture.cli(["status", "second"]).data;
      expect(firstState).toMatchObject({
        phase: "ready",
        planRef: first,
        sessionsStarted: 3,
        head: fixture.git("rev-parse", "codex/cli-fixture"),
      });
      expect(secondState).toMatchObject({
        phase: "ready",
        planRef: second,
        sessionsStarted: 3,
        head: fixture.git("rev-parse", "codex/other-task"),
      });
      expect(firstState.readyReceipt).not.toBe(secondState.readyReceipt);
      expect(fixture.git("rev-parse", "main")).toBe(fixture.mainTip);
      expect(fixture.turns()).toHaveLength(6);
      expect(
        new Set(fixture.turns().map(({ task }) => task.assignment.sessionId))
          .size,
      ).toBe(6);
    } finally {
      fixture.dispose();
    }
  },
  150_000,
);

it.skipIf(!image).each(["tracing", "unavailable sink"] as const)(
  "rechecks both refund behaviors after a conflict proposal with %s",
  (diagnostics) => {
    // given: the task subtracts the deduction and main separately requires a nonnegative refund
    const fixture = refundWorkspace({
      image: image!,
      docker:
        process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ??
        "/usr/local/bin/docker",
      socket:
        process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock",
      scenario: "sync-resolve",
    });
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const step = (operation: string, ...flags: string[]) =>
        fixture.invoke([
          operation,
          "task",
          "--ref",
          ref,
          "--authorize",
          ...flags,
        ]);
      for (const action of ["assign", "check", "review"]) {
        const result = step(action, "--live");
        expect(result.code, result.stderr).toBe(0);
      }
      const card = step("record");
      expect(card.code, card.stderr).toBe(0);
      const task = fixture.git("rev-parse", "codex/cli-fixture");
      writeFileSync(
        join(fixture.repository, "refund.cjs"),
        "module.exports = ({originalCents}) => Math.max(0,originalCents);\n",
      );
      const probe = join(fixture.repository, "probe.cjs");
      writeFileSync(
        probe,
        readFileSync(probe, "utf8") +
          "if (refund({originalCents:100,deductionCents:200}) !== 0) process.exit(7);\n",
      );
      fixture.git("add", "refund.cjs", "probe.cjs");
      fixture.git("commit", "-m", "Keep refund amounts nonnegative");
      const main = fixture.git("rev-parse", "main");
      // when: one reserved read-only resolver offers an exact edit for the approved conflict
      if (diagnostics === "unavailable sink")
        for (const signal of ["log", "metric", "span"]) {
          const sink = join(fixture.store, `foreground-task.${signal}.jsonl`);
          rmSync(sink, { force: true });
          mkdirSync(sink, { mode: 0o700 });
        }
      const resumed = step("execute", "--resume", "--live");
      expect(resumed.code, resumed.stderr).toBe(0);
      // then: fresh checks of both behaviors and independent reviews authorize the task-only sync
      expect(fixture.cli(["status", "task"]).data).toMatchObject({
        phase: "ready",
        sessionsStarted: 5,
      });
      expect(
        fixture.git("show", "-s", "--format=%P", "codex/cli-fixture"),
      ).toBe(`${task} ${main}`);
      expect(fixture.git("rev-parse", "main")).toBe(main);
      expect(fixture.turns().map(({ role }: { role: string }) => role)).toEqual(
        [
          "implementer",
          "reviewer",
          "conflict-resolution",
          "reviewer",
          "reviewer",
        ],
      );
      if (diagnostics === "tracing") {
        assertSyncSpans(fixture);
        const findings = fixture.cli(["status", "task"]).data.findings;
        expect(findings).toEqual([
          expect.objectContaining({
            priority: "nice-to-have",
            location: "refund.cjs:1",
            receiptId: expect.any(String),
          }),
        ]);
        const review = fixture.cli(["evidence", "task", findings[0].receiptId]);
        expect(review.code, review.stderr).toBe(0);
        expect(review.data).toMatchObject({ kind: "sync-review", findings });

        const accepted = step("accept", "--receipt", resumed.data.readyReceipt);
        expect(accepted.code, accepted.stderr).toBe(0);
        const status = fixture.cli(["status", "task"]).data;
        expect(status.phase).toBe("accepted");
        using db = openStorage(fixture.store, "read-only");
        const attestation = db.read((tx) =>
          tx.get<{ id: string }>("accepted", ["task", ref]),
        )!;
        expect(
          db.read((tx) => tx.get("acceptance-time", [attestation.id])),
        ).toMatchObject({ attestation, at: expect.stringMatching(/^\d{4}-/) });
      }
      expect(fixture.cli(["status", "task"]).data.activeSupervisor).toBe(false);
    } finally {
      fixture.dispose();
    }
  },
  150_000,
);

it.skipIf(!image)(
  "restores a captured worker candidate after a foreground crash without relaunching the worker",
  () => {
    // given: a one-card approved run whose worker can finish its private correction
    const fixture = refundWorkspace({
      image: image!,
      docker:
        process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ??
        "/usr/local/bin/docker",
      socket:
        process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock",
      scenario: "manual",
    });
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const live = ["execute", "task", "--ref", ref, "--live", "--authorize"];
      // when: the foreground stops after capturing the candidate and before recording completion
      const stopped = fixture.invoke(live, "candidate-captured");
      expect(stopped.signal, stopped.stderr).toBe("SIGKILL");
      expect(fixture.turns()).toHaveLength(1);
      expect(fixture.git("rev-parse", "codex/cli-fixture")).toBe(
        fixture.mainTip,
      );
      const resumed = fixture.invoke([...live, "--resume"]);
      // then: the original result yields one commit and the remaining independent reviews
      expect(resumed.code, resumed.stderr).toBe(0);
      expect(fixture.turns().map(({ role }: { role: string }) => role)).toEqual(
        ["implementer", "reviewer", "reviewer"],
      );
      const ready = fixture.cli(["status", "task"]).data;
      expect(ready).toMatchObject({
        phase: "ready",
        sessionsStarted: 3,
        readyReceipt: expect.any(String),
      });
      expect(
        fixture.git(
          "rev-list",
          "--count",
          `${fixture.mainTip}..codex/cli-fixture`,
        ),
      ).toBe("1");
      const accepted = fixture.invoke([
        "accept",
        "task",
        "--ref",
        ref,
        "--receipt",
        ready.readyReceipt,
        "--authorize",
      ]);
      expect(accepted.code, accepted.stderr).toBe(0);
      expect(fixture.cli(["status", "task"]).data).toMatchObject({
        phase: "accepted",
        head: ready.head,
        sessionsStarted: 3,
      });
      expect(fixture.turns()).toHaveLength(3);
    } finally {
      fixture.dispose();
    }
  },
  150_000,
);

it.skipIf(!image).each([
  {
    consumer: "candidate",
    turns: 1,
    phase: "implementing",
    reason: "candidate-subscriber-pending",
  },
  {
    consumer: "review",
    turns: 2,
    phase: "checked",
    reason: "review-subscriber-pending",
  },
  { consumer: "usage", turns: 3, phase: "ready", reason: "human-acceptance" },
] as const)(
  "keeps $consumer deliveries observable and releases only their independent dependents",
  ({ consumer, turns, phase, reason }) => {
    // given: one approved subscriber group paused while all other groups can acknowledge work
    const fixture = refundWorkspace({
      image: image!,
      docker:
        process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ??
        "/usr/local/bin/docker",
      socket:
        process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock",
      scenario: "manual",
      pausedConsumer: consumer,
    });
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const live = ["execute", "task", "--ref", ref, "--live", "--authorize"];
      // when: the foreground reaches the disabled group and explicitly restarts
      for (const flags of [[], ["--resume"]]) {
        const result = fixture.invoke([...live, ...flags]);
        expect(result.code, result.stderr).toBe(0);
        expect(result.data).toMatchObject({
          delivery:
            consumer === "usage" && flags.length === 0
              ? { kind: "ready" }
              : { kind: "wait", reason },
          phase,
          sessionsStarted: turns,
          deliveries: expect.arrayContaining([
            expect.objectContaining({
              consumer,
              status: "pending",
              enabled: false,
            }),
          ]),
        });
        expect(fixture.turns()).toHaveLength(turns);
      }
      // then: only verified acknowledgements release checks and reviews
      const status = fixture.cli(["status", "task"]).data;
      expect(status.deliveries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            consumer: consumer === "usage" ? "candidate" : "usage",
            status: "acknowledged",
            enabled: true,
          }),
        ]),
      );
      const manual = (operation: "check" | "review") =>
        fixture.invoke([
          operation,
          "task",
          "--ref",
          ref,
          "--live",
          "--authorize",
        ]);
      if (consumer === "candidate") {
        expect(manual("check").data).toEqual({ kind: "wait", reason });
        expect(manual("review").code).toBe(1);
      }
      if (consumer === "review")
        expect(manual("review").data).toEqual({ kind: "wait", reason });
      expect(fixture.turns()).toHaveLength(turns);
      expect(
        fixture.git("rev-parse", "codex/cli-fixture") === fixture.mainTip,
      ).toBe(consumer !== "usage");
    } finally {
      fixture.dispose();
    }
  },
  150_000,
);

it.skipIf(!image).each([
  {
    limit: "session count",
    limits: { sessions: 1 },
    chargeUsd: "1",
    reason: "invalid-state",
    budget: "available",
  },
  {
    limit: "known cost",
    limits: { budgetUsd: "1" },
    chargeUsd: "1",
    reason: "budget-exhausted",
    budget: "exhausted",
  },
  {
    limit: "unknown cost",
    limits: { budgetUsd: "5" },
    chargeUsd: null,
    reason: "budget-unknown",
    budget: "unknown",
  },
] as const)(
  "preserves the approved $limit boundary across automatic and manual restarts",
  ({ limits, chargeUsd, reason, budget }) => {
    // given: an approved one-card run whose first session reaches a launch limit
    const fixture = refundWorkspace({
      image: image!,
      docker:
        process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ??
        "/usr/local/bin/docker",
      socket:
        process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock",
      scenario: "manual",
      chargeUsd,
      limits,
    });
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const live = ["execute", "task", "--ref", ref, "--live", "--authorize"];
      // when: the owner starts, explicitly resumes and individually requests review
      for (const flags of [[], ["--resume"]]) {
        const run = fixture.invoke([...live, ...flags]);
        expect(run.code, run.stderr).toBe(0);
        expect(run.data).toMatchObject({
          delivery: { kind: "wait", reason },
          executionLimits: { budget },
          phase: "checked",
          sessionsStarted: 1,
          spentUsd: chargeUsd,
        });
      }
      const manual = fixture.invoke(["review", ...live.slice(1)]);
      expect(manual.code, manual.stderr).toBe(0);
      expect(manual.data).toEqual({ kind: "wait", reason });
      // then: a limit prevents another model start or any incorporation
      expect(fixture.turns()).toHaveLength(1);
      expect(fixture.git("rev-parse", "codex/cli-fixture")).toBe(
        fixture.mainTip,
      );
    } finally {
      fixture.dispose();
    }
  },
  150_000,
);

function reviewWorkspace(scenario?: string, chargeUsd?: string) {
  return refundWorkspace({
    ...(scenario ? { scenario } : {}),
    ...(chargeUsd ? { chargeUsd } : {}),
    image: image!,
    docker:
      process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ?? "/usr/local/bin/docker",
    socket:
      process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock",
  });
}

function stepArgs(operation: string, ref: string, ...args: string[]) {
  return [operation, "task", "--ref", ref, "--authorize", ...args];
}

function advanceFixtureMain(fixture: ReturnType<typeof refundWorkspace>) {
  writeFileSync(
    join(fixture.repository, "main.txt"),
    "Independent main update\n",
  );
  fixture.git("add", "main.txt");
  fixture.git("commit", "-m", "Independent main update");
  return fixture.git("rev-parse", "main");
}

it.skipIf(!image).each(["merge-pinned-main", "none"] as const)(
  "applies the approved %s policy to clarification after local main advances",
  (policy) => {
    const fixture = reviewWorkspace();
    try {
      const draft = JSON.parse(fixture.draft);
      draft.profile.sync.policy = policy;
      const ref = approve(fixture, "task", JSON.stringify(draft));
      const first = fixture.invoke(stepArgs("execute", ref, "--live"));
      expect(first.code, first.stderr).toBe(0);
      expect(fixture.turns().map(({ card }) => card)).toEqual(["A", "C", "C"]);
      const task = fixture.git("rev-parse", "codex/cli-fixture");
      const main = advanceFixtureMain(fixture);
      const answer = (generation: string) =>
        fixture.cli([
          "resolve-question",
          "task",
          "deduction",
          "--generation",
          generation,
          "--kind",
          "clarification",
          "--answer",
          "Use 2500 cents",
          "--ref",
          ref,
          "--authorize",
        ]);
      expect(answer("2").code).toBe(1);
      const result = answer("1");
      if (policy === "merge-pinned-main") {
        expect(result.code, result.stderr).toBe(0);
        expect(fixture.cli(["status", "task"]).data.questions).toEqual([]);
      } else {
        expect(result.stderr).toContain("[git-state]");
        expect(fixture.cli(["status", "task"]).data.questions).toMatchObject([
          { id: "deduction", generation: 1 },
        ]);
      }
      expect(fixture.turns()).toHaveLength(3);
      expect(fixture.git("rev-parse", "codex/cli-fixture")).toBe(task);
      expect(fixture.git("rev-parse", "main")).toBe(main);
    } finally {
      fixture.dispose();
    }
  },
  120_000,
);

it.skipIf(!image).each(["pre-sync-review", "post-sync-review"] as const)(
  "reuses the exact stopped %s after its durable receipt and a foreground crash",
  (point) => {
    const fixture = reviewWorkspace("sync-clean");
    try {
      const ref = approve(fixture, "task", fixture.draft);
      for (const action of ["assign", "check", "review", "record"]) {
        const completed = fixture.invoke(
          stepArgs(action, ref, ...(action === "record" ? [] : ["--live"])),
        );
        expect(completed.code, completed.stderr).toBe(0);
      }
      const task = fixture.git("rev-parse", "codex/cli-fixture");
      const main = advanceFixtureMain(fixture);
      const resume = stepArgs("execute", ref, "--live", "--resume");
      const interrupted = fixture.invoke(resume, point);
      expect(interrupted.signal, interrupted.stderr).toBe("SIGKILL");
      expect(fixture.cli(["status", "task"]).data.phase).toBe("reviewed");
      expect(fixture.turns()).toHaveLength(point === "pre-sync-review" ? 3 : 4);
      const crashedHead = fixture.git("rev-parse", "codex/cli-fixture");
      if (point === "pre-sync-review") expect(crashedHead).toBe(task);
      else expect(crashedHead).not.toBe(task);
      const restored = fixture.invoke(resume);
      expect(restored.code, restored.stderr).toBe(0);
      expect(restored.data).toMatchObject({
        phase: "ready",
        sessionsStarted: 4,
      });
      expect(fixture.turns()).toHaveLength(4);
      expect(
        fixture.git("show", "-s", "--format=%P", "codex/cli-fixture"),
      ).toBe(`${task} ${main}`);
      if (point === "post-sync-review")
        expect(fixture.git("rev-parse", "codex/cli-fixture")).toBe(crashedHead);
      using db = openStorage(fixture.store, "read-only");
      const reviews = db.read((tx) =>
        tx.all<{ approval: { purpose: string } }>("sync-review"),
      );
      expect(reviews.map(({ approval }) => approval.purpose).sort()).toEqual([
        "post-sync",
        "pre-sync",
      ]);
    } finally {
      fixture.dispose();
    }
  },
  120_000,
);

it.skipIf(!image).each(["card-receipt", "card-ref-observed"] as const)(
  "retires the exact safe worker after interruption at %s",
  (point) => {
    const fixture = reviewWorkspace("manual");
    try {
      const ref = approve(fixture, "task", fixture.draft);
      for (const action of ["assign", "check", "review"]) {
        const completed = fixture.invoke(stepArgs(action, ref, "--live"));
        expect(completed.code, completed.stderr).toBe(0);
      }
      const worker = (() => {
        using db = openStorage(fixture.store, "read-only");
        const [candidate] = db.read((tx) =>
          tx.all<{ worktree: { path: string; id: string } }>(
            "delivery-candidate",
            ["task", ref],
          ),
        );
        return candidate!.worktree;
      })();
      const interrupted = fixture.invoke(stepArgs("record", ref), point);
      if (point === "card-receipt")
        expect(interrupted.signal, interrupted.stderr).toBe("SIGKILL");
      else {
        expect(interrupted.code, interrupted.stderr).toBe(1);
        const status = fixture.cli(["status", "task"]).data;
        expect(status.activeSupervisor).toBe(false);
        const effect = status.effects.find(
          ({ target }: { target: string }) => target === "commit",
        );
        expect(effect).toMatchObject({ state: "observed" });
        {
          using db = openStorage(fixture.store, "read-only");
          expect(
            db.read((tx) => tx.get("integrated-card", ["task", ref, "C"])),
          ).toBeNull();
        }
        const reconcile = [
          "reconcile",
          "task",
          "--ref",
          ref,
          "--effect",
          effect.id,
        ];
        const inspection = fixture.cli([...reconcile, "--inspect"]);
        expect(inspection.code, inspection.stderr).toBe(0);
        const recovered = fixture.cli([
          ...reconcile,
          "--observation",
          inspection.data.observation,
          "--authorize",
        ]);
        expect(recovered.code, recovered.stderr).toBe(0);
        expect(recovered.data.kind).toBe("recorded");
      }
      const commit = fixture.git("rev-parse", "codex/cli-fixture");
      {
        using db = openStorage(fixture.store, "read-only");
        const id = db.read((tx) =>
          tx.get<string>("integrated-card", ["task", ref, "C"]),
        )!;
        expect(id).toBeTruthy();
        expect(db.read((tx) => tx.get("git-integration", [id]))).toBeNull();
        expect(
          db.read((tx) => tx.get("worktree-release", [worker.id])),
        ).toBeTruthy();
        expect(existsSync(worker.path)).toBe(true);
      }
      const restored = fixture.invoke(
        stepArgs("execute", ref, "--live", "--resume"),
      );
      expect(restored.code, restored.stderr).toBe(0);
      expect(restored.data).toMatchObject({
        phase: "ready",
        sessionsStarted: 3,
        head: commit,
      });
      expect(fixture.turns()).toHaveLength(3);
      expect(existsSync(worker.path)).toBe(false);
    } finally {
      fixture.dispose();
    }
  },
  120_000,
);

it.skipIf(!image)(
  "accepts trusted late reporting evidence without reopening execution or displaying a ready prompt",
  () => {
    const fixture = reviewWorkspace("manual", "1");
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const executed = fixture.invoke(stepArgs("execute", ref, "--live"));
      expect(executed.code, executed.stderr).toBe(0);
      expect(
        fixture.cli(["status", "task"], undefined, false).stdout,
      ).toContain("Awaiting human acceptance");
      const accepted = fixture.invoke(
        stepArgs("accept", ref, "--receipt", executed.data.readyReceipt),
      );
      expect(accepted.code, accepted.stderr).toBe(0);
      const final = fixture.cli(["status", "task"]).data;
      expect(final).toMatchObject({ phase: "accepted", sessionsStarted: 3 });
      expect
        .soft(fixture.cli(["status", "task"], undefined, false).stdout)
        .not.toContain("Awaiting human acceptance");
      const { imports } = assertPlanningUsage(fixture, ref, true);
      const backup = fixture.cli([
        "backup",
        "--to",
        fixture.backup,
        "--authorize",
      ]);
      expect(backup.code, backup.stderr).toBe(0);
      {
        using db = openStorage(fixture.backup);
        const scope = ["task", ref];
        const historical = db.read((tx) =>
          tx.get<{ id: string }>("accepted", scope),
        )!;
        expect(
          db.write((tx) => tx.delete("acceptance-time", [historical.id])),
        ).toBe("recorded");
        expect(
          fixture.cli(["report", "task"], undefined, true, fixture.backup).data,
        ).toMatchObject({
          teamTotalUsd: "5",
          detail: {
            team: [expect.objectContaining({ approvalToAcceptanceUsd: null })],
          },
        });
        const accepted = db.read((tx) =>
          tx.get<Record<string, unknown>>("accepted", scope),
        )!;
        expect(
          db.write((tx) =>
            tx.put("accepted", scope, {
              ...accepted,
              verificationReceiptId: "unrelated-receipt",
            }),
          ),
        ).toBe("recorded");
      }
      const forged = fixture.cli(imports, undefined, true, fixture.backup);
      expect(forged.code).toBe(1);
      expect(forged.stderr).toContain("[untrusted-evidence]");
      expect(
        fixture.invoke(stepArgs("execute", ref, "--live", "--resume")).code,
      ).toBe(1);
      expect(fixture.invoke(stepArgs("review", ref, "--live")).code).toBe(1);
      expect(fixture.cli(["status", "task"]).data).toEqual(final);
      expect(fixture.turns()).toHaveLength(3);
    } finally {
      fixture.dispose();
    }
  },
  120_000,
);

function assertSyncSpans(fixture: ReturnType<typeof refundWorkspace>) {
  using db = openStorage(fixture.store, "read-only");
  const { proof, checks, models, writers } = db.read((tx) => {
    const run = currentRun(tx, "task")!;
    const slots = tx.all<EffectSlot>("effect");
    return {
      proof: run.state.history.at(-1)!.approval!.proofId,
      checks: tx
        .all<{ attempt: { id: string } }>("sync-check")
        .map(({ attempt }) => attempt.id),
      models: slots.flatMap(({ reservation: { target } }) =>
        target.kind === "model" && (target.sync || target.stageReview)
          ? [target.assignment.attemptId]
          : [],
      ),
      writers: slots
        .filter(({ reservation }) => reservation.target.kind === "sync")
        .map(({ reservation }) => reservation.id),
    };
  });
  const spans = readFileSync(
    join(fixture.store, "foreground-task.span.jsonl"),
    "utf8",
  )
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter(({ attributes }) => attributes?.category === "sync");
  const key = createHash("sha256").update(proof).digest();
  for (const [boundary, ids, count] of [
    ["check", checks, 2],
    ["model", models, 3],
    ["git", writers, 1],
  ] as const) {
    expect(ids).toHaveLength(count);
    for (const id of ids) {
      const attempt = createHmac("sha256", key)
        .update("attempt\0")
        .update(id)
        .digest("hex")
        .slice(0, 32);
      expect(spans).toContainEqual(
        expect.objectContaining({
          name: `runner.${boundary}`,
          attributes: expect.objectContaining({ category: "sync", attempt }),
          parentSpanId: expect.any(String),
        }),
      );
    }
  }
}

async function approveSuccessor(
  fixture: ReturnType<typeof refundWorkspace>,
  previous: string,
  cards: readonly string[],
) {
  const draft = JSON.parse(fixture.draft);
  draft.plan.goal += " under the new requirement";
  draft.plan.cards = draft.plan.cards
    .filter(({ id }: { id: string }) => cards.includes(id))
    .map((card: object) => ({ ...card, dependsOn: [] }));
  draft.plan.cards.sort((a: { id: string }, b: { id: string }) =>
    b.id.localeCompare(a.id),
  );
  draft.profile.cards = draft.profile.cards.filter(({ id }: { id: string }) =>
    cards.includes(id),
  );
  draft.profile.checks = draft.profile.checks.filter(
    ({ scope, cardId }: { scope: string; cardId?: string }) =>
      scope === "stage" || (cardId !== undefined && cards.includes(cardId)),
  );
  const revised = fixture.cli(
    stepArgs("save-plan", previous),
    JSON.stringify(draft),
  );
  expect(revised.code, revised.stderr).toBe(0);
  const ref = revised.data.planRef as string;
  const receipt = "independent-successor-review";
  const review = await withLocalRun(fixture.store, "task", (ports) =>
    ports.recordPlanReview({
      id: receipt,
      runId: "task",
      planRef: ref,
      author: fixture.operator,
      reviewer: "fixture-successor-reviewer",
      passed: true,
    }),
  );
  expect(review).toEqual({ kind: "completed", value: "recorded" });
  expect(
    fixture.cli(stepArgs("plan-review", ref, "--receipt", receipt)).code,
  ).toBe(0);
  expect(fixture.cli(stepArgs("approve", ref)).code).toBe(0);
  return ref;
}

it.skipIf(!image)(
  "imports exact usage for an earlier approval after accepting the replacement",
  async () => {
    const fixture = reviewWorkspace("manual", "0.5000");
    try {
      const first = approve(fixture, "task", fixture.draft);
      expect(
        fixture.cli(
          stepArgs("replan", first, "--reason", "Update the requirement"),
        ).code,
      ).toBe(0);
      const second = await approveSuccessor(fixture, first, ["C"]);
      const executed = fixture.invoke(stepArgs("execute", second, "--live"));
      expect(executed.code, executed.stderr).toBe(0);
      const accepted = fixture.invoke(
        stepArgs("accept", second, "--receipt", executed.data.readyReceipt),
      );
      expect(accepted.code, accepted.stderr).toBe(0);
      const stopped = fixture.cli(["status", "task"]).data;
      expect(stopped).toMatchObject({ phase: "accepted", sessionsStarted: 3 });
      const refs = fixture.git("show-ref");
      const turns = fixture.turns();
      const original = planningInvoice(fixture, first, true, "1");
      const replacement = planningInvoice(fixture, second, true, "2");
      for (const invoice of [replacement, original]) {
        const imported = fixture.cli(invoice.imports);
        expect(imported.code, imported.stderr).toBe(0);
        expect(imported.data.status).toBe("recorded");
      }
      for (const invoice of [original, replacement]) {
        expect(fixture.cli(invoice.imports).data.status).toBe("duplicate");
      }
      expect(fixture.cli(["report", "task"]).data).toMatchObject({
        teamTotalUsd: "5.5",
        planningSpendUsd: "4",
        executionSpendUsd: "1.5",
        knownExecutionSpendUsd: "1.5",
        detail: {
          team: [expect.objectContaining({ approvalToAcceptanceUsd: "1.5" })],
        },
      });
      expect(fixture.cli(["status", "task"]).data).toEqual(stopped);
      expect(fixture.git("show-ref")).toBe(refs);
      expect(fixture.turns()).toEqual(turns);
    } finally {
      fixture.dispose();
    }
  },
  120_000,
);

it.skipIf(!image).each([false, true])(
  "uses exact retained execution for a successor with prior sessions %s",
  async (prior) => {
    const fixture = reviewWorkspace();
    try {
      const original = approve(fixture, "task", fixture.draft);
      const checkoutFor = (planRef: string) => {
        using db = openStorage(fixture.store, "read-only");
        return db.read((tx) =>
          tx
            .all<{ planRef: string; path: string; ref: string; id: string }>(
              "worktree",
            )
            .find(
              (w) =>
                w.planRef === planRef &&
                w.ref === "refs/heads/codex/cli-fixture",
            ),
        );
      };
      if (prior) {
        const first = fixture.invoke(stepArgs("execute", original, "--live"));
        expect(first.code, first.stderr).toBe(0);
        expect(fixture.turns()).toHaveLength(3);
      }
      const previous = checkoutFor(original);
      const invalidated = fixture.cli(
        stepArgs("replan", original, "--reason", "Update the requirement"),
      );
      expect(invalidated.code, invalidated.stderr).toBe(0);
      const ref = await approveSuccessor(
        fixture,
        original,
        prior ? ["B"] : ["B", "C"],
      );
      const execute = stepArgs("execute", ref, "--live");
      if (prior) {
        const held = fixture.invoke(execute);
        expect(held.code, held.stderr).toBe(0);
        expect(held.data.delivery).toMatchObject({
          kind: "wait",
          reason: "baseline-approval-required",
        });
        expect(fixture.turns()).toHaveLength(3);
        const decision = (card: string) =>
          stepArgs("approve-baseline", ref, "--completed", card);
        expect(
          fixture.cli(decision("C").filter((arg) => arg !== "--authorize"))
            .code,
        ).toBe(1);
        expect(fixture.cli(decision("foreign")).code).toBe(1);
        const before = fixture.cli(["status", "task"]).data;
        const refs = fixture.git("show-ref");
        const approved = fixture.cli(decision("C"));
        expect(approved.code, approved.stderr).toBe(0);
        expect(approved.data).toMatchObject({
          kind: "baseline-approved",
          completedCards: ["C"],
        });
        expect(fixture.cli(decision("C")).code).toBe(1);
        expect(fixture.cli(["status", "task"]).data).toMatchObject({
          head: before.head,
          spentUsd: "1.125",
          sessionsStarted: 3,
        });
        expect(fixture.git("show-ref")).toBe(refs);
        execute.push("--resume");
      }
      const result = fixture.invoke(execute);
      expect(result.code, result.stderr).toBe(0);
      expect(result.data).toMatchObject({
        phase: "ready",
        sessionsStarted: prior ? 6 : 5,
        spentUsd: prior ? "2.250" : "1.875",
      });
      expect(fixture.turns().map(({ card }) => card)).toEqual(
        prior ? ["A", "C", "C", "B", "B", null] : ["C", "C", "B", "B", null],
      );
      using db = openStorage(fixture.store, "read-only");
      const priorLinks = db.read((tx) => tx.get("links", ["task", original]));
      if (prior) {
        expect(priorLinks).toMatchObject([{ cardId: "C" }]);
        expect(previous).toBeTruthy();
        expect(checkoutFor(ref)).toMatchObject({
          id: previous!.id,
          ref: previous!.ref,
          path: previous!.path,
          planRef: ref,
        });
      } else expect(priorLinks).toBeNull();
    } finally {
      fixture.dispose();
    }
  },
  150_000,
);

it.skipIf(!image).each(["merge-pinned-main", "none"] as const)(
  "applies the %s policy to observed ordinary commit recovery after main advances",
  (policy) => {
    const fixture = reviewWorkspace("manual");
    try {
      const draft = JSON.parse(fixture.draft);
      draft.profile.sync.policy = policy;
      const ref = approve(fixture, "task", JSON.stringify(draft));
      for (const action of ["assign", "check", "review"]) {
        const result = fixture.invoke(stepArgs(action, ref, "--live"));
        expect(result.code, result.stderr).toBe(0);
      }
      const old = fixture.cli(["status", "task"]).data.head;
      const interrupted = fixture.invoke(
        stepArgs("record", ref),
        "card-ref-observed",
      );
      expect(interrupted.code, interrupted.stderr).toBe(1);
      const commit = fixture.git("rev-parse", "codex/cli-fixture");
      const main = advanceFixtureMain(fixture);
      const status = fixture.cli(["status", "task"]).data;
      const effect = status.effects.find(
        ({ target }: { target: string }) => target === "commit",
      );
      expect(effect).toMatchObject({ state: "observed" });
      const reconcile = [
        "reconcile",
        "task",
        "--ref",
        ref,
        "--effect",
        effect.id,
      ];
      const inspection = fixture.cli([...reconcile, "--inspect"]);
      if (policy === "merge-pinned-main") {
        expect(inspection.code, inspection.stderr).toBe(0);
        const receipt = fixture.cli([
          ...reconcile,
          "--observation",
          inspection.data.observation,
          "--authorize",
        ]);
        expect(receipt.code, receipt.stderr).toBe(0);
        expect(receipt.data).toMatchObject({ kind: "recorded", commit });
      } else {
        expect(inspection.code).toBe(1);
        expect(inspection.stderr).toContain("[git-state]");
      }
      expect(fixture.cli(["status", "task"]).data.head).toBe(
        policy === "none" ? old : commit,
      );
      expect(fixture.git("rev-parse", "codex/cli-fixture")).toBe(commit);
      expect(fixture.git("rev-parse", "main")).toBe(main);
      expect(fixture.turns()).toHaveLength(2);
    } finally {
      fixture.dispose();
    }
  },
  120_000,
);

it.skipIf(!image).each(["missing", "foreign"] as const)(
  "holds a replacement with %s cumulative session ownership",
  async (ownership) => {
    const fixture = reviewWorkspace();
    try {
      const original = approve(fixture, "task", fixture.draft);
      expect(
        fixture.cli(
          stepArgs("replan", original, "--reason", "Update the requirement"),
        ).code,
      ).toBe(0);
      const ref = await approveSuccessor(fixture, original, ["B", "C"]);
      {
        using db = openStorage(fixture.store);
        expect(
          db.write((tx) => {
            const run = currentRun(tx, "task")!;
            tx.put("run", ["task"], { ...run, sessionsStarted: 1 });
            if (ownership === "foreign")
              tx.insert("attempt", ["foreign-role"], {
                type: "role",
                owner: {
                  runId: "task",
                  planRef: ref,
                  repository: fixture.root,
                },
              });
          }),
        ).toBe("recorded");
      }
      const paused = fixture.invoke(stepArgs("execute", ref, "--live"));
      expect(paused.code, paused.stderr).toBe(0);
      expect(paused.data).toMatchObject({
        sessionsStarted: 1,
        delivery: { kind: "wait", reason: "baseline-approval-required" },
      });
      expect(fixture.turns()).toHaveLength(0);
      expect(fixture.git("branch", "--list")).toBe("* main");
    } finally {
      fixture.dispose();
    }
  },
  45_000,
);

it.skipIf(!image).each(["timeout", "reject", "throw"] as const)(
  "persists a stopped question and unknown cost after a pricing %s",
  (pricingFailure) => {
    const fixture = refundWorkspace({
      image: image!,
      docker:
        process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ??
        "/usr/local/bin/docker",
      socket:
        process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock",
      pricingFailure,
    });
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const live = stepArgs("execute", ref, "--live");
      const result = fixture.invoke(live);
      expect(result.code, result.stderr).toBe(0);
      expect(result.data).toMatchObject({
        sessionsStarted: 1,
        spentUsd: null,
        activeSupervisor: false,
        questions: [
          expect.objectContaining({ id: "deduction", generation: 1 }),
        ],
        delivery: { kind: "wait", reason: "budget-unknown" },
      });
      const resume = fixture.invoke([...live, "--resume"]);
      expect(resume.code, resume.stderr).toBe(0);
      expect(fixture.turns()).toHaveLength(1);
      expect(fixture.git("rev-parse", "codex/cli-fixture")).toBe(
        fixture.mainTip,
      );
      if (pricingFailure === "timeout")
        expect(
          readFileSync(join(fixture.root, "pricing-abort.log"), "utf8"),
        ).toBe("aborted\n");
      const spans = readFileSync(
        join(fixture.store, "foreground-task.span.jsonl"),
        "utf8",
      )
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(spans).toContainEqual(
        expect.objectContaining({
          name: "runner.usage-import",
          attributes: expect.objectContaining({
            result: "error",
            attempt: expect.any(String),
          }),
        }),
      );
    } finally {
      fixture.dispose();
    }
  },
  45_000,
);

it.skipIf(!image).each([
  { scenario: "stage", phase: "paused", priority: "should-fix" },
  { scenario: "nice-to-have", phase: "ready", priority: "nice-to-have" },
  { scenario: "should-fix", phase: "ready", priority: null },
] as const)(
  "walks the authenticated owner through $scenario using the current review evidence",
  ({ scenario, phase, priority }) => {
    const fixture = reviewWorkspace(scenario);
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const handoff = fixture.invoke(stepArgs("execute", ref, "--live"));
      expect(handoff.code, handoff.stderr).toBe(0);
      const status = fixture.cli(["status", "task"]).data;
      expect(status.phase).toBe(phase);
      expect(handoff.data.findings).toEqual(status.findings);
      const text = fixture.cli(["status", "task"], undefined, false).stdout;
      if (!priority) {
        expect(status.findings).toEqual([]);
        expect(text).not.toContain("refund.cjs:1");
        using db = openStorage(fixture.store, "read-only");
        const earlier = db.read(
          (tx) =>
            tx.all<{ evidence: { id: string } }>("blocking-review")[0]!.evidence
              .id,
        );
        const historical = fixture.cli(["evidence", "task", earlier]);
        expect(historical.code, historical.stderr).toBe(0);
        expect(historical.stdout).toContain("Checked refund candidate");
      } else {
        expect(status.findings).toEqual([
          expect.objectContaining({
            priority,
            location: "refund.cjs:1",
            impact: "Refund deductions need explicit coverage.",
            evidence: ["Checked refund candidate"],
            resolution: "Record the deduction rule.",
            receiptId: expect.any(String),
          }),
        ]);
        expect(status.remainingRisk).toHaveLength(1);
        for (const value of [
          priority,
          "refund.cjs:1",
          "Refund deductions need explicit coverage.",
          "Checked refund candidate",
          "Record the deduction rule.",
        ])
          expect(text).toContain(value);
        const id = status.findings[0].receiptId as string;
        const receipt = fixture.cli(["evidence", "task", id]);
        expect(receipt.code, receipt.stderr).toBe(0);
        expect(receipt.stdout).toContain("Checked refund candidate");
        expect(
          fixture.cli([
            "start",
            "other",
            "--repo",
            fixture.repository,
            "--authorize",
          ]).code,
        ).toBe(0);
        expect(fixture.cli(["evidence", "other", id]).code).toBe(1);
      }
      const exportFile = join(fixture.root, "redacted-export.json");
      expect(
        fixture.cli(["export", "task", "--to", exportFile, "--authorize"]).code,
      ).toBe(0);
      expect(readFileSync(exportFile, "utf8")).not.toContain(
        "Checked refund candidate",
      );
      if (scenario === "stage") {
        const previous = status.findings[0].receiptId as string;
        const replan = fixture.cli(
          stepArgs(
            "replan",
            ref,
            "--reason",
            "Revise the approved requirement",
          ),
        );
        expect(replan.code, replan.stderr).toBe(0);
        expect(fixture.cli(["status", "task"]).data).toMatchObject({
          phase: "planning",
          findings: [],
        });
        expect(fixture.cli(["evidence", "task", previous]).code).toBe(0);
      }
    } finally {
      fixture.dispose();
    }
  },
  120_000,
);
