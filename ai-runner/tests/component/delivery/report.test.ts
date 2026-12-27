import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, it } from "vitest";
import { buildCli, cliWorkspace } from "../../fixtures/cli/workspace.js";
import { approve } from "../../fixtures/delivery/approved.js";
import { refundWorkspace } from "../../fixtures/delivery/refund.js";

beforeAll(buildCli, 25_000);

it.each([
  { coverage: "complete", coordinator: "absent", total: "2" },
  { coverage: "incomplete", coordinator: "unknown", total: null },
] as const)(
  "reports imported planner charges once with $coverage team coverage",
  ({ coordinator, total }) => {
    // given: an approved plan and a private, independently bound synthetic invoice
    const fixture = cliWorkspace();
    try {
      const ref = approve(fixture, "task", fixture.draft());
      const source = { kind: "provider-export", id: "planner-meter" };
      const segment = {
        sessionId: "external-plan",
        segmentId: "external-segment",
        assignmentId: "external-assignment",
        attemptId: "external-attempt",
        start: "2026-01-01T10:00:00Z",
        end: "2026-01-01T10:02:00Z",
        pricingSource: "fixture-invoice",
      };
      const invoice = JSON.stringify({
        version: 1,
        source,
        rows: [
          {
            ...segment,
            runId: "task",
            approvedRef: ref,
            planningRevision: "1",
            chargeUsd: "2",
            observedAt: segment.end,
          },
        ],
        totalUsd: "2",
      });
      const digest = createHash("sha256").update(invoice).digest("hex");
      const file = join(fixture.root, "charges.json");
      const binding = join(fixture.root, "binding.json");
      writeFileSync(file, invoice, { mode: 0o600 });
      writeFileSync(
        binding,
        JSON.stringify({
          version: 1,
          runId: "task",
          planRef: ref,
          source: { ...source, digest },
          roster: {
            planning: "present",
            "plan-review": "absent",
            coordination: coordinator,
            manual: "absent",
            setup: "absent",
          },
          segments: [{ ...segment, category: "planning" }],
        }),
        { mode: 0o600 },
      );
      const command = [
        "import-usage",
        "task",
        "--ref",
        ref,
        "--file",
        file,
        "--binding",
        binding,
        "--source",
        source.id,
        "--digest",
        digest,
        "--authorize",
      ];

      // when: the owner imports the same source twice and opens the planner slice
      expect(fixture.cli(command).data.status).toBe("recorded");
      expect(fixture.cli(command).data.status).toBe("duplicate");
      const planner = fixture.cli(["report", "task", "--role", "planner"]);
      expect(planner.code, planner.stderr).toBe(0);

      // then: the full report and every selector refer to the same charged segment
      const [row] = planner.data.detail.segments;
      expect(planner.data.detail.coverage).toMatchObject({
        expectedSegments: 1,
        observedSegments: 1,
      });
      expect(planner.data.detail.totals).toMatchObject({
        chargeUsd: "2",
        knownChargeUsd: "2",
        input: null,
      });
      expect(row.sessionId).toMatch(/^[a-f0-9]{32}$/);
      for (const selector of [segment.sessionId, row.sessionId]) {
        const session = fixture.cli(["report", "task", "--session", selector]);
        expect(session.code, session.stderr).toBe(0);
        expect(session.data.detail.segments).toEqual([row]);
      }
      const report = fixture.cli(["report", "task"]).data;
      expect(report).toMatchObject({
        planningSpendUsd: "2",
        executionSpendUsd: "0",
        teamTotalUsd: total,
      });
      expect(report.detail.totals.chargeUsd).toBe(total);
      expect(report.detail.totals.knownChargeUsd).toBe("2");
      const path = join(fixture.root, "planner-report.json");
      expect(
        fixture.cli([
          "export",
          "task",
          "--session",
          row.sessionId,
          "--to",
          path,
          "--authorize",
        ]).code,
      ).toBe(0);
      const exported = readFileSync(path, "utf8");
      expect(JSON.parse(exported).segments).toEqual([row]);
      for (const privateValue of [ref, source.id, ...Object.values(segment)])
        expect(exported).not.toContain(privateValue);
    } finally {
      fixture.dispose();
    }
  },
  30_000,
);

const image = process.env.AI_RUNNER_CHECKS_IMAGE;

function reviewedFixture(scenario?: string) {
  return refundWorkspace({
    ...(scenario ? { scenario } : {}),
    chargeUsd: "1",
    image: image!,
    docker:
      process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ?? "/usr/local/bin/docker",
    socket:
      process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock",
  });
}

function execute(fixture: ReturnType<typeof refundWorkspace>, ref: string) {
  return fixture.invoke([
    "execute",
    "task",
    "--ref",
    ref,
    "--authorize",
    "--live",
  ]);
}

function scriptWithToolEvents(script: string) {
  return script.replace(
    '  {type:"turn.started"},\n  {type:"item.completed", item:{type:"agent_message", id:"fixture-result"',
    '  {type:"turn.started"},\n' +
      '  {type:"item.started", item:{type:"command_execution", id:"fixture-tool", command:"private-command", aggregated_output:"", status:"in_progress"}},\n' +
      '  {type:"item.updated", item:{type:"command_execution", id:"fixture-tool", command:"private-command", aggregated_output:"", status:"in_progress"}},\n' +
      '  {type:"item.completed", item:{type:"command_execution", id:"fixture-tool", command:"private-command", aggregated_output:"private-tool-output", status:"completed"}},\n' +
      '  {type:"item.completed", item:{type:"command_execution", id:"fixture-tool", command:"private-command", aggregated_output:"private-tool-output", status:"completed"}},\n' +
      '  {type:"item.completed", item:{type:"agent_message", id:"fixture-result"',
  );
}
it.skipIf(!image)(
  "reports the first blocked review and links the independent correction chain",
  () => {
    // given: a card whose first review requires correction
    const fixture = reviewedFixture("should-fix");
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const provider = join(fixture.root, "fixture-codex");
      const script = readFileSync(provider, "utf8");
      const scripted = scriptWithToolEvents(script);
      expect(scripted).not.toBe(script);
      writeFileSync(provider, scripted);

      // when: the runner completes the checked and independently reviewed correction
      const run = execute(fixture, ref);
      expect(run.code, run.stderr).toBe(0);
      const report = fixture.cli(["report", "task", "--card", "C"]);
      expect(report.code, report.stderr).toBe(0);

      // then: the passing re-review preserves the initial outcome and the attempt lineage
      const { attempts, reviews, segments, outcomes } = report.data.detail;
      expect(outcomes.corrections).toBe(1);
      expect(report.data.detail.totals.runDuration).toBeGreaterThan(0);
      expect(
        reviews.map(({ firstPass }: { firstPass: string }) => firstPass),
      ).toEqual(["blocked", "blocked"]);
      const worker = attempts.find(
        ({ identity }: { identity: { role: string } }) =>
          identity.role === "implementer",
      );
      const correction = attempts.find(
        ({ identity }: { identity: { role: string } }) =>
          identity.role === "correction",
      );
      expect(
        attempts.map(
          ({ followUpTo }: { followUpTo: string | null }) => followUpTo,
        ),
      ).toEqual([
        null,
        worker.identity.attemptId,
        reviews[0].identity.attemptId,
        correction.identity.attemptId,
      ]);
      expect(reviews[0].reviewOutcome).toBe("blocked");
      expect(reviews[1].reviewOutcome).toBe("passed");
      expect(
        attempts.map(({ chargeUsd }: { chargeUsd: string }) => chargeUsd),
      ).toEqual(["1", "1", "1", "1"]);
      expect(reviews[0].confirmed).toHaveLength(1);
      expect(reviews[0].dispositions).toEqual([
        expect.objectContaining({
          finding: reviews[0].confirmed[0],
          decision: "resolved",
        }),
      ]);
      expect(reviews[0].prevented).toEqual([]);
      expect(reviews[1].confirmed).toEqual([]);
      expect(segments).toHaveLength(4);
      expect(
        segments
          .filter(
            ({ identity }: { identity: { role: string } }) =>
              identity.role === "implementer" || identity.role === "correction",
          )
          .map(({ usage }: { usage: { check: number } }) => usage.check),
      ).toEqual([expect.any(Number), expect.any(Number)]);
      expect(report.stdout).not.toContain("private-command");
      expect(report.stdout).not.toContain("private-tool-output");
      for (const { usage } of segments) {
        expect(usage.chargeUsd).toBe("1");
        expect(usage.model).toBeGreaterThanOrEqual(0);
        expect(usage.role).toBeGreaterThanOrEqual(usage.model);
        expect(usage.queue).toBeGreaterThanOrEqual(0);
        expect(usage.execute).toBe(1);
        expect(usage.read).toBe(0);
        expect(usage.operatorEffort).toBeNull();
      }
      expect(
        fixture.cli(["report", "task", "--session", segments[0].sessionId]).data
          .detail.segments,
      ).toEqual([segments[0]]);
    } finally {
      fixture.dispose();
    }
  },
  120_000,
);

it.skipIf(!image)(
  "keeps a stopped worker dispute distinct from a confirmed finding",
  () => {
    // given: a worker that disputes the blocking finding after its independent review
    const fixture = reviewedFixture("should-fix");
    try {
      const provider = join(fixture.root, "fixture-codex");
      const script = readFileSync(provider, "utf8");
      const disputed = script.replace(
        'decision:"fixed"',
        'decision:"disputed"',
      );
      expect(disputed).not.toBe(script);
      writeFileSync(provider, disputed);
      const ref = approve(fixture, "task", fixture.draft);

      // when: the runner records the dispute and pauses for the owner
      execute(fixture, ref);
      expect(fixture.cli(["status", "task"]).data.phase).toBe("paused");
      const report = fixture.cli(["report", "task", "--card", "C"]);

      // then: preserve the independent report and the authenticated unresolved disposition
      expect(report.code, report.stderr).toBe(0);
      expect(report.data.detail.reviews).toMatchObject([
        {
          firstPass: "blocked",
          reviewOutcome: "blocked",
          confirmed: [],
          rejected: [],
          prevented: [],
          dispositions: [
            {
              finding: expect.stringMatching(/^[a-f0-9]{32}$/),
              decision: "disputed",
              evidence: expect.stringMatching(/^[a-f0-9]{32}$/),
            },
          ],
        },
      ]);
      expect(report.data.detail.attempts).toHaveLength(3);
      expect(report.stdout).not.toContain("refund-coverage");
    } finally {
      fixture.dispose();
    }
  },
  120_000,
);

it.skipIf(!image)(
  "links a failed checker observation to the fresh pass on its exact correction",
  () => {
    // given: the initial candidate prints a misleading pass and fails the approved check
    const fixture = reviewedFixture("forged");
    try {
      const ref = approve(fixture, "task", fixture.draft);

      // when: the correction passes the same check and gets an independent review
      const run = execute(fixture, ref);
      expect(run.code, run.stderr).toBe(0);
      const report = fixture.cli(["report", "task", "--card", "C"]);

      // then: retain opaque before and after evidence and its correction attempt
      expect(report.code, report.stderr).toBe(0);
      const { attempts, reviews, checkCorrections } = report.data.detail;
      expect(attempts).toHaveLength(3);
      expect(attempts[1].followUpTo).toBe(attempts[0].identity.attemptId);
      expect(attempts[2].followUpTo).toBe(attempts[1].identity.attemptId);
      expect(checkCorrections).toEqual([
        {
          identity: attempts[1].identity,
          recipe: expect.stringMatching(/^[a-f0-9]{32}$/),
          before: expect.stringMatching(/^[a-f0-9]{32}$/),
          after: expect.stringMatching(/^[a-f0-9]{32}$/),
        },
      ]);
      expect(checkCorrections[0].before).not.toBe(checkCorrections[0].after);
      expect(reviews).toMatchObject([
        { firstPass: "blocked", reviewOutcome: "passed", prevented: [] },
      ]);
      expect(report.stdout).not.toContain("check-C");
    } finally {
      fixture.dispose();
    }
  },
  120_000,
);

it.skipIf(!image)(
  "reports observed human wait after the owner answers the recorded question",
  () => {
    // given: A is stopped on the exact deduction question while C completes
    const fixture = reviewedFixture();
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const blockedRun = execute(fixture, ref);
      expect(blockedRun.code, blockedRun.stderr).toBe(0);
      const reportA = () => fixture.cli(["report", "task", "--card", "A"]);
      expect(reportA().data.detail.segments[0].usage.humanWait).toBeNull();

      // when: the owner answers the same generation through the authenticated CLI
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

      // then: elapsed time comes from asked and answered instants
      const report = reportA();
      expect(report.code, report.stderr).toBe(0);
      expect(report.data.detail.segments).toHaveLength(1);
      expect(report.data.detail.segments[0].usage.humanWait).toBeGreaterThan(0);
      expect(report.data.detail.segments[0].usage.operatorEffort).toBeNull();
      expect(report.stdout).not.toContain("Use the 2500 cent deduction");
    } finally {
      fixture.dispose();
    }
  },
  120_000,
);
