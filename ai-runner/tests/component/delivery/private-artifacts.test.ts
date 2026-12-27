import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, it } from "vitest";
import { buildCli } from "../../fixtures/cli/workspace.js";
import { withLocalRun } from "../../../src/infrastructure/processes/local-supervisor.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { approve } from "../../fixtures/delivery/approved.js";
import { refundWorkspace } from "../../fixtures/delivery/refund.js";

const image = process.env.AI_RUNNER_CHECKS_IMAGE;
beforeAll(buildCli, 25_000);

function workspace(scenario: string) {
  return refundWorkspace({
    image: image!,
    docker:
      process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ?? "/usr/local/bin/docker",
    socket:
      process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock",
    scenario,
  });
}

function roleViews(fixture: ReturnType<typeof workspace>) {
  const runtime = join(fixture.store, "runtime-task");
  return existsSync(runtime)
    ? readdirSync(runtime).filter((entry) =>
        /^(projection-|candidate-|conflict-view-)/.test(entry),
      )
    : [];
}

const live = (operation: string, ref: string, ...flags: string[]) => [
  operation,
  "task",
  "--ref",
  ref,
  "--authorize",
  "--live",
  ...flags,
];

function sdkHomes(fixture: ReturnType<typeof workspace>) {
  return readdirSync(join(fixture.root, "sdk"));
}

it.skipIf(!image)(
  "retires the collected worker projection and SDK home before the next manual operation",
  () => {
    // given: a one-card approved run and a local SDK protocol fixture
    const fixture = workspace("baseline-one-card");
    try {
      const ref = approve(fixture, "task", fixture.draft);
      // when: the worker stops and its candidate is recorded
      const result = fixture.invoke(live("assign", ref));
      expect(result.code, result.stderr).toBe(0);
      // then: collection is durable and both private directories are retired
      expect(fixture.turns()).toHaveLength(1);
      expect(sdkHomes(fixture)).toEqual([]);
      expect(roleViews(fixture)).toEqual([]);
    } finally {
      fixture.dispose();
    }
  },
  35_000,
);

it.skipIf(!image)(
  "records a private cleanup hold when owned runtime exit cannot be reverified",
  () => {
    // given: containment confirms stop for the role, while later cleanup lacks independent exit evidence
    const fixture = workspace("baseline-one-card");
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const runtime = join(fixture.root, "runtime.mjs");
      const trusted = readFileSync(runtime, "utf8");
      writeFileSync(
        runtime,
        trusted.replace(
          'async (artifacts) => ({artifacts, exit:"stopped"})',
          "async () => null",
        ),
      );
      // when: the role is durably recorded and the foreground stops
      const result = fixture.invoke(live("assign", ref));
      expect(result.code, result.stderr).toBe(0);
      expect(roleViews(fixture)).toHaveLength(1);
      expect(sdkHomes(fixture)).toHaveLength(1);
      // then: both directories are preserved and the owner sees which attempt needs recovery
      const status = fixture.cli(["status", "task"]).data;
      expect(status.roleArtifactHolds).toEqual([
        {
          attemptId: fixture.turns()[0].task.assignment.attemptId,
          role: "implementer",
          planRef: ref,
          reasons: ["role-artifact-termination-unverified"],
        },
      ]);
      // when: termination is available again under the same approved runtime
      writeFileSync(runtime, trusted);
      const check = fixture.invoke(live("check", ref));
      expect(check.code, check.stderr).toBe(0);
      // then: safe retirement resumes without replacing the worker or its candidate
      expect(fixture.turns()).toHaveLength(1);
      expect(roleViews(fixture)).toEqual([]);
      expect(sdkHomes(fixture)).toEqual([]);
      expect(
        fixture.cli(["status", "task"]).data.roleArtifactHolds,
      ).toBeUndefined();
    } finally {
      fixture.dispose();
    }
  },
  45_000,
);

it.skipIf(!image)(
  "recovers disposed artifacts after a successor approval and retains changed paths or missing proof",
  { timeout: 55_000 },
  async () => {
    const fixture = workspace("baseline-one-card");
    try {
      const first = approve(fixture, "task", fixture.draft);
      const runtime = join(fixture.root, "runtime.mjs");
      const originalRuntime = readFileSync(runtime, "utf8");
      writeFileSync(
        runtime,
        originalRuntime.replace(
          'async (artifacts) => ({artifacts, exit:"stopped"})',
          "async () => null",
        ),
      );
      const assigned = fixture.invoke(live("assign", first));
      expect(assigned.code, assigned.stderr).toBe(0);
      using ledger = openStorage(fixture.store);
      const originalScope = ["task", first];
      const artifacts = ledger.read((tx) =>
        tx.all<{ reservation: { id: string }; directory: string }>(
          "role-artifacts",
          originalScope,
        ),
      );
      expect(artifacts).toHaveLength(1);
      const { reservation, directory } = artifacts[0]!;
      const attemptId = fixture.turns()[0].task.assignment.attemptId as string;
      const snapshot = () =>
        ledger.read((tx) => ({
          effect: tx.get("effect", [reservation.id]),
          stop: tx.get("runtime-stop", [reservation.id]),
          result: tx.get("role-result", ["task", attemptId]),
          events: tx
            .all<{ planRef: string }>("event", ["task"])
            .filter(({ planRef }) => planRef === first),
        }));
      expect(snapshot()).toMatchObject({
        effect: { state: "observed" },
        stop: { observation: { exit: "stopped" } },
        result: { effect: "observed" },
      });

      // The old role is settled, so the owner can invalidate and replace its plan.
      const owner = (operation: string, ref: string, ...args: string[]) => [
        operation,
        "task",
        "--ref",
        ref,
        "--authorize",
        ...args,
      ];
      expect(
        fixture.cli(
          owner("replan", first, "--reason", "Update the requirement"),
        ).code,
      ).toBe(0);
      const draft = JSON.parse(fixture.draft);
      draft.plan.goal = "A replacement approved requirement";
      const saved = fixture.cli(
        owner("save-plan", first),
        JSON.stringify(draft),
      );
      expect(saved.code, saved.stderr).toBe(0);
      const second = saved.data.planRef as string;
      const receipt = "private-artifact-successor-review";
      expect(
        await withLocalRun(fixture.store, "task", (ports) =>
          ports.recordPlanReview({
            id: receipt,
            runId: "task",
            planRef: second,
            author: fixture.operator,
            reviewer: "fixture-successor-reviewer",
            passed: true,
          }),
        ),
      ).toEqual({ kind: "completed", value: "recorded" });
      expect(
        fixture.cli(owner("plan-review", second, "--receipt", receipt)).code,
      ).toBe(0);
      expect(fixture.cli(owner("approve", second)).code).toBe(0);

      const evidence = snapshot();
      const gitRefs = fixture.git("show-ref");
      const resume = (initial = false) => {
        const run = fixture.invoke(
          live("execute", second, ...(initial ? [] : ["--resume"])),
        );
        expect(run.code, run.stderr).toBe(0);
        expect(run.data.delivery).toMatchObject({
          kind: "wait",
          reason: "baseline-approval-required",
        });
        expect(fixture.turns()).toHaveLength(1);
        expect(fixture.git("show-ref")).toBe(gitRefs);
      };
      const holds = () =>
        fixture.cli(["status", "task"]).data.roleArtifactHolds;
      resume(true);
      expect(holds()).toMatchObject([
        {
          attemptId,
          planRef: first,
          reasons: ["role-artifact-termination-unverified"],
        },
      ]);
      expect(roleViews(fixture)).toHaveLength(1);
      expect(sdkHomes(fixture)).toHaveLength(1);

      // Fresh exit proof alone is insufficient without the original bound stop.
      writeFileSync(runtime, originalRuntime);
      expect(
        ledger.write((tx) => tx.delete("runtime-stop", [reservation.id])),
      ).toBe("recorded");
      resume();
      expect(roleViews(fixture)).toHaveLength(1);
      expect(sdkHomes(fixture)).toHaveLength(1);
      expect(
        ledger.write((tx) =>
          tx.insert("runtime-stop", [reservation.id], evidence.stop),
        ),
      ).toBe("recorded");

      // A replacement path survives while the old SDK home can be retired.
      const moved = join(
        fixture.store,
        "runtime-task",
        "owner-held-projection",
      );
      renameSync(directory, moved);
      mkdirSync(directory, { mode: 0o700 });
      const foreign = join(directory, "owner.txt");
      writeFileSync(foreign, "owner content\n");
      resume();
      expect(holds()).toMatchObject([
        {
          attemptId,
          planRef: first,
          reasons: ["role-view-cleanup-unverified"],
        },
      ]);
      expect(readFileSync(foreign, "utf8")).toBe("owner content\n");
      expect(existsSync(join(moved, "projection.json"))).toBe(true);
      expect(sdkHomes(fixture)).toEqual([]);

      const kept = join(fixture.store, "runtime-task", "owner-foreign");
      renameSync(directory, kept);
      renameSync(moved, directory);
      resume();
      expect(holds()).toBeUndefined();
      expect(roleViews(fixture)).toEqual([]);
      expect(readFileSync(join(kept, "owner.txt"), "utf8")).toBe(
        "owner content\n",
      );
      expect(snapshot()).toEqual(evidence);
      expect(
        ledger.read((tx) => tx.all("role-artifacts-retired", originalScope)),
      ).toEqual([
        expect.objectContaining({ reservationId: reservation.id, attemptId }),
      ]);
      resume();
      expect(
        ledger.read((tx) => tx.all("role-artifacts-retired", originalScope)),
      ).toHaveLength(1);
    } finally {
      fixture.dispose();
    }
  },
);

it.skipIf(!image)(
  "preserves a replaced projection after interrupted candidate capture and recovers the original result",
  () => {
    // given: a foreground exits after capturing the candidate and before it records the role result
    const fixture = workspace("baseline-one-card");
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const interrupted = fixture.invoke(
        live("execute", ref),
        "candidate-captured",
      );
      expect(interrupted.signal, interrupted.stderr).toBe("SIGKILL");
      expect(fixture.turns()).toHaveLength(1);
      expect(sdkHomes(fixture)).toHaveLength(1);
      const projection = roleViews(fixture);
      expect(projection).toHaveLength(1);
      const original = join(fixture.store, "runtime-task", projection[0]!);
      const moved = join(fixture.store, "runtime-task", "owner-retained");
      // when: the old path is reused before explicit resume
      renameSync(original, moved);
      mkdirSync(original, { mode: 0o700 });
      writeFileSync(join(original, "foreign.txt"), "owner content\n");
      const resumed = fixture.invoke(live("execute", ref, "--resume"));
      expect(resumed.code, resumed.stderr).toBe(0);
      // then: the preserved candidate receives its independent reviews and the substitute survives
      expect(fixture.turns().map(({ role }) => role)).toEqual([
        "implementer",
        "reviewer",
        "reviewer",
      ]);
      const status = fixture.cli(["status", "task"]).data;
      expect(status.phase).toBe("ready");
      expect(status.roleArtifactHolds).toMatchObject([
        { role: "implementer", reasons: ["role-view-cleanup-unverified"] },
      ]);
      expect(readFileSync(join(original, "foreign.txt"), "utf8")).toBe(
        "owner content\n",
      );
      expect(existsSync(join(moved, "projection.json"))).toBe(true);
      expect(sdkHomes(fixture)).toEqual([]);
      // when: the owner restores the original identity
      renameSync(
        original,
        join(fixture.store, "runtime-task", "owner-foreign"),
      );
      renameSync(moved, original);
      const recovered = fixture.invoke(live("execute", ref, "--resume"));
      expect(recovered.code, recovered.stderr).toBe(0);
      // then: only the registered projection retires, and no new turn starts
      expect(fixture.turns()).toHaveLength(3);
      expect(roleViews(fixture)).toEqual([]);
      expect(
        fixture.cli(["status", "task"]).data.roleArtifactHolds,
      ).toBeUndefined();
      expect(
        readFileSync(
          join(fixture.store, "runtime-task", "owner-foreign", "foreign.txt"),
          "utf8",
        ),
      ).toBe("owner content\n");
    } finally {
      fixture.dispose();
    }
  },
  90_000,
);

it.skipIf(!image)(
  "removes every private view and SDK home after a stopped resolver and both sync reviews",
  () => {
    // given: an approved one-card run whose task and local main change the same line
    const fixture = workspace("sync-resolve");
    try {
      const ref = approve(fixture, "task", fixture.draft);
      for (const action of ["assign", "check", "review", "record"]) {
        const args = live(action, ref).filter(
          (flag) => action !== "record" || flag !== "--live",
        );
        const result = fixture.invoke(args);
        expect(result.code, result.stderr).toBe(0);
      }
      const task = fixture.git("rev-parse", "codex/cli-fixture");
      writeFileSync(
        join(fixture.repository, "refund.cjs"),
        "module.exports = ({originalCents}) => Math.max(0, originalCents);\n",
      );
      fixture.git("add", "refund.cjs");
      fixture.git("commit", "-m", "Keep refund amounts nonnegative");
      const main = fixture.git("rev-parse", "main");
      // when: recovery reads the original stopped resolver before processing its result
      const interrupted = fixture.invoke(
        live("execute", ref, "--resume"),
        "conflict-stop",
      );
      expect(interrupted.signal, interrupted.stderr).toBe("SIGKILL");
      expect(roleViews(fixture)).toEqual([
        expect.stringMatching(/^conflict-view-/),
      ]);
      expect(sdkHomes(fixture)).toHaveLength(1);
      const resumed = fixture.invoke(live("execute", ref, "--resume"));
      expect(resumed.code, resumed.stderr).toBe(0);
      // then: the trusted two-parent result and independent reviews survive exact cleanup
      expect(fixture.turns().map(({ role }) => role)).toEqual([
        "implementer",
        "reviewer",
        "conflict-resolution",
        "reviewer",
        "reviewer",
      ]);
      expect(fixture.cli(["status", "task"]).data.phase).toBe("ready");
      expect(
        fixture.git("show", "-s", "--format=%P", "codex/cli-fixture"),
      ).toBe(`${task} ${main}`);
      expect(fixture.git("rev-parse", "main")).toBe(main);
      expect(roleViews(fixture)).toEqual([]);
      expect(sdkHomes(fixture)).toEqual([]);
      using ledger = openStorage(fixture.store, "read-only");
      expect(
        ledger.read((tx) => tx.all("role-artifacts-retired", ["task", ref])),
      ).toHaveLength(5);
    } finally {
      fixture.dispose();
    }
  },
  125_000,
);

it.skipIf(!image)(
  "retires the exact unlaunched view after a start refusal without making the reservation reusable",
  () => {
    // given: an approved reservation which has no scoped credential
    const fixture = workspace("baseline-one-card");
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const runtime = join(fixture.root, "runtime.mjs");
      const trusted = readFileSync(runtime, "utf8");
      writeFileSync(
        runtime,
        trusted.replace(
          'async () => "synthetic-offline-sdk-key"',
          "async () => null",
        ),
      );
      // when: the adapter refuses before opening a provider process
      const result = fixture.invoke(live("assign", ref));
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("model-start-refused");
      // then: the owned unlaunched view is gone and the original workflow hold remains
      expect(fixture.turns()).toEqual([]);
      expect(roleViews(fixture)).toEqual([]);
      expect(sdkHomes(fixture)).toEqual([]);
      expect(fixture.cli(["status", "task"]).data.effects).toContainEqual(
        expect.objectContaining({ target: "model", state: "executing" }),
      );
      writeFileSync(runtime, trusted);
      const resumed = fixture.invoke(live("execute", ref, "--resume"));
      expect(resumed.code, resumed.stderr).toBe(0);
      expect(fixture.turns()).toEqual([]);
    } finally {
      fixture.dispose();
    }
  },
  40_000,
);
